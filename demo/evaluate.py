"""Run a held-out wave on the local demo. The existing detector and ranker stay unchanged."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import time
from urllib.error import HTTPError
from urllib.request import urlopen
from uuid import uuid4

# Freeze labels and matching before traffic. Each arm has its own baseline and names.
ARMS = [
    ("cascade", "payments", "payment rejection", "errors", 502),
    ("latency", "orders", "650 ms orders delay", "latency", 200),
    ("crash", "orders", "orders process killed", "errors", 502),
    ("surge", None, None, None, 200),
]
COMPOSE = ["docker", "compose"]


def now():
    return time.time_ns() // 1_000_000


def traffic(run, phase, seconds):
    count = Counter()
    interval = 0.25 if phase == "test" and run["arm"] == "surge" else 1
    start = time.monotonic()
    result = {"start": now()}
    while time.monotonic() - start < seconds:
        try:
            response = urlopen(f"http://127.0.0.1:{run['port']}/checkout", timeout=8)
        except HTTPError as error:
            response = error
        with response:
            trace = json.load(response)["trace_id"]
            result.setdefault("first_trace", trace)
            count[response.status] += 1
        time.sleep(max(0, start + interval * count.total() - time.monotonic()))
    result.update(end=now(), responses=dict(count))
    run[phase] = result
    assert list(count) == [200 if phase == "control" else run["status"]], result


def events(wave):
    return json.loads(subprocess.check_output(COMPOSE + [
        "exec", "-T", "postgres", "psql", "-XAtq", "-U", "sentinel", "-v", "ON_ERROR_STOP=1",
        "-v", "wave=" + wave], text=True, input="""
        SELECT coalesce(json_agg(a ORDER BY a.end_ms,a.service,a.kind),'[]') FROM
        (SELECT service,kind,end_ms,incident_id FROM anomalies
         WHERE project='demo' AND service LIKE '%-' || :'wave' AND incident_id IS NOT NULL) a;
        """))


def collect(target, only=None):
    wave = uuid4().hex[:10]
    runs, services = [], {}
    for index, (arm, origin, mechanism, kind, status) in enumerate(ARMS):
        if only and only != arm:
            continue
        suffix = f"-{index}-{wave}"
        port = 18080 + index
        runs.append(dict(arm=arm, suffix=suffix, port=port, origin=origin,
                         mechanism=mechanism, kind=kind, status=status))
        for role in ("gateway", "orders", "payments"):
            name = role + suffix
            services[name] = {"extends": {"file": "docker-compose.yml", "service": "orders"},
                              "environment": {"OTEL_SERVICE_NAME": name}}
            if role == "gateway":
                services[name]["ports"] = [f"127.0.0.1:{port}:8080"]

    def compose(*args):
        subprocess.run(COMPOSE + ["-f", "docker-compose.yml", "-f", "-", "--profile", "demo", *args],
                       input=json.dumps({"services": services}), text=True, check=True)

    def exercise(run):
        traffic(run, "control", 70)
        run["injected"] = now()
        if run["arm"] == "crash":
            compose("kill", "-s", "SIGKILL", "orders" + run["suffix"])
        elif run["origin"]:
            flag = "sentinel-delay" if run["arm"] == "latency" else "sentinel-payment-fault"
            compose("exec", "-T", run["origin"] + run["suffix"], "mkdir", "/tmp/" + flag)
        traffic(run, "test", 65)

    data = {"wave": wave, "runs": runs}
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("x") as out:
        json.dump(data, out)
    try:
        compose("up", "-d", "--no-build", "--no-deps", "--wait", *services)
        observed = {}
        with ThreadPoolExecutor(max_workers=len(runs)) as pool:
            tasks = [pool.submit(exercise, run) for run in runs]
            while not all(t.done() for t in tasks):
                for row in events(wave):
                    observed.setdefault(row["incident_id"], now())
                time.sleep(2)
            for task in tasks:
                task.result()
        time.sleep(12)
        rows = events(wave)
        for run in runs:
            run["events"] = [dict(e, seen=observed.get(e["incident_id"], now())) for e in rows
                             if e["service"].endswith(run["suffix"])
                             and run["control"]["start"] < e["end_ms"] <= run["test"]["end"]]
        target.write_text(json.dumps(data, indent=2) + "\n")
        print("Saved independent labels and observed incidents to", target)
    finally:
        compose("rm", "-s", "-f", *services)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path)
    parser.add_argument("--only", choices=[a[0] for a in ARMS], help="Single-chain diagnostic")
    args = parser.parse_args()
    collect(args.target, args.only)
