"""Score fresh demo captures through the authenticated production UI. Run from repo root."""
import argparse
from contextlib import contextmanager
from http.cookiejar import CookieJar
import json
import math
from pathlib import Path
import re
import secrets
import statistics
import subprocess
import sys
import time
from urllib.parse import urlencode
from urllib.request import build_opener, HTTPCookieProcessor, Request

BASE = "http://127.0.0.1:3000"


@contextmanager
def manager():
    email = secrets.token_hex(12) + "@evaluation.test"
    client = build_opener(HTTPCookieProcessor(CookieJar()))

    def request(path, form=None):
        body = urlencode(form).encode() if form else None
        with client.open(Request(BASE + path, body, {"Origin": BASE}), timeout=30) as reply:
            assert reply.status in (200, 202) and "/login" not in reply.url
            return reply.read()

    try:
        request("/api/auth/register", {"email": email, "password": secrets.token_hex(24)})
        subprocess.run([sys.executable, "scripts/grant_project.py", email, "demo",
                        "--manage-incidents"], check=True, stdout=subprocess.DEVNULL)
        yield request
    finally:
        subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-Xq", "-U",
                        "sentinel", "-v", "ON_ERROR_STOP=1", "-v", "email=" + email],
                       input="DELETE FROM web_users WHERE email=:'email';", text=True, check=True)


def page(raw):
    match = re.search(rb'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', raw, re.S)
    return json.loads(match[1])["props"]["pageProps"]["data"]


def investigate(request, incident_id, suffix):
    data = page(request(f"/incidents/{incident_id}?project=demo"))
    candidates = data["analysis"]["candidates"]
    assert all(c["service"].endswith(suffix) for c in candidates)
    severity = {}
    for row in data["rows"]:
        name = row["service"]
        severity[name] = max(severity.get(name, 0), row["evidence"]["score"])
    rankings = {
        "threshold": [s.removesuffix(suffix) for s in sorted(severity, key=lambda s: (-severity[s], s))],
        "graph": [c["service"].removesuffix(suffix) for c in candidates],
        "count": data["analysis"]["count"],
    }
    start = time.monotonic()
    request("/api/incidents", {"project": "demo", "id": incident_id,
            "version": data["incident"]["version"], "action": "Analyze"})
    while True:
        result = json.loads(request(f"/api/report?project=demo&id={incident_id}"))
        elapsed = time.monotonic() - start
        if result["source"] != "pending":
            break
        if elapsed > 80:
            raise TimeoutError("Report worker did not finish")
        time.sleep(0.25)
    refs = {item["id"]: item for item in result["evidence"]}
    valid = []
    for ref in result["citations"]:
        item = refs.get(ref)
        if not item or not candidates or item["service"] != candidates[0]["service"]:
            continue
        candidate = candidates[0]
        metric, span, log = (candidate[k] for k in ("metric", "span", "log"))
        if ((ref == "M1" and metric and item["end"] == metric["end"] and item["kind"] == metric["kind"])
            or (ref == "T1" and span and item["span"] == span["span_id"] and item["trace"] == span["trace_id"])
            or (ref == "L1" and log and item["log"] == log["id"] and item["trace"] == log["trace_id"])):
            valid.append(ref)
    rankings["report"] = dict(source=result["source"], elapsed_ms=round(elapsed * 1000),
                              citations=result["citations"], verified=valid, explanation=result["explanation"],
                              facts={key: value["fact"] for key, value in refs.items()})
    return rankings


def match(run):
    events = run["events"]
    controls = {e["incident_id"] for e in events if e["end_ms"] <= run["injected"]}
    treatment = [e for e in events if run["injected"] < e["end_ms"] <= run["test"]["end"]]
    incidents = {e["incident_id"] for e in treatment}
    hit = next((e for e in treatment if e["kind"] == run["kind"]), None)
    run["false_positives"] = int(bool(controls)) + int(bool(incidents) and not hit)
    run["extra_incidents"] = len(controls) + len(incidents) - run["false_positives"] - int(bool(hit))
    if hit:
        run["detected_ms"] = hit["seen"] - run["injected"]
        run["window_ms"] = hit["end_ms"] - run["injected"]
        return hit["incident_id"]


def summary(runs):
    faults = [r for r in runs if r["origin"]]
    times = [r["detected_ms"] for r in faults if "detected_ms" in r]
    tp = len(times)
    fp = sum(r["false_positives"] for r in runs)
    eligible = [r for r in faults if r["count"] > 3]
    reports = [r["report"] for r in faults if r.get("report", {}).get("source") == "local"]
    return {
        "faults": len(faults), "controls": 2 * len(runs) - len(faults),
        "tp": tp, "fp": fp, "fn": len(faults) - tp,
        "extra_incidents": sum(r["extra_incidents"] for r in runs),
        "precision": tp / (tp + fp) if tp + fp else None, "recall": tp / len(faults),
        "f1": 2 * tp / (len(faults) + tp + fp),
        "median_detection_ms": statistics.median(times) if times else None,
        "top1": {method: sum(r["origin"] in r[method][:1] for r in faults) for method in ("threshold", "graph")},
        "eligible_top3": len(eligible),
        "graph_top3": sum(r["origin"] in r["graph"][:3] for r in eligible) if eligible else None,
        "mechanism_undetermined": sum(r["mechanism_result"] == "undetermined" for r in faults),
        "published_ai": len(reports), "citations": sum(len(r["citations"]) for r in reports),
        "verified": sum(len(r["verified"]) for r in reports),
    }


def p95(values):
    return sorted(values)[math.ceil(len(values) * 0.95) - 1]


def pages(request, end):
    samples = {}
    for view in ("dashboard", "logs"):
        path = f"/{view}?project=demo&minutes=15&end={end}"
        if view == "logs":
            path += "&q=checkout+failed"
        assert page(request(path))["rows"]
        elapsed = []
        for _ in range(30):
            start = time.monotonic()
            raw = request(path)
            elapsed.append(round(1000 * (time.monotonic() - start), 1))
            assert page(raw)["rows"]
        samples[view] = {"ms": elapsed, "p95_ms": p95(elapsed)}
    return samples


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("captures", type=Path, nargs="+")
    args = parser.parse_args()
    runs = [r for path in args.captures for r in json.loads(path.read_text())["runs"]]
    assert len({r["suffix"] for r in runs}) == len(runs)
    with manager() as request:
        for run in runs:
            incident_id = match(run)
            if run["origin"]:
                # The frozen ranker makes no mechanism prediction.
                run["mechanism_result"] = "undetermined"
                run.update(investigate(request, incident_id, run["suffix"]) if incident_id else
                           {"count": 0, "threshold": [], "graph": []})
                print(run["arm"], run["graph"], run.get("report", {}).get("source"), flush=True)
        version = subprocess.check_output(["git", "log", "-1", "--format=%h", "--",
                                           "apps/web/lib", "demo/service.py"], text=True).strip()
        results = {"detector_and_ranker": version, "runs": runs, "summary": summary(runs),
                   "queries": pages(request, max(r["test"]["end"] for r in runs))}
    print(results["summary"])
    replay = Path(__file__).with_name("replay.mjs").read_text()
    results["diagnostic_replay"] = json.loads(subprocess.check_output(
        ["docker", "compose", "exec", "-T", "web", "node", "--input-type=module", "-",
         json.dumps(runs, separators=(",", ":"))], input=replay, text=True))
    args.output.write_text(json.dumps(results, indent=2) + "\n")
