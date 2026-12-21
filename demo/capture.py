"""Capture matched development runs on the isolated checkout demo; run from repo root."""
import argparse
import json
import subprocess
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen
from smoke import query

fault = ["docker", "compose", "exec", "-T", "payments"]
flag = "/tmp/sentinel-payment-fault"


def collect(label, count=3):
    run = {"label": label, "origin": "payments" if label == "cascade" else None,
           "mechanism": "injected payment rejection" if label == "cascade" else None,
           "request_interval_seconds": 1, "requests": []}
    # The host clock and HTTP responses provide labels independently of stored telemetry.
    run["start_ns"] = str(time.time_ns())
    if label == "cascade":
        subprocess.run(fault + ["mkdir", flag], check=True)
    try:
        for _ in range(count):
            try:
                reply = urlopen("http://127.0.0.1:8080/checkout", timeout=8)
            except HTTPError as exc:
                reply = exc
            with reply:
                trace = json.load(reply)["trace_id"]
                run["requests"].append({"trace_id": trace, "status": reply.status})
                assert reply.status == (502 if label == "cascade" else 200)
            time.sleep(1)
        # Include an export period before ending each observation window.
        time.sleep(6)
    finally:
        if label == "cascade":
            subprocess.run(fault + ["rmdir", flag], check=True)
        run["end_ns"] = str(time.time_ns())
    ids = ",".join("'" + r["trace_id"] + "'" for r in run["requests"])
    run["spans"] = query(f"""SELECT trace_id, service, span_id, event_ns,
        JSONExtractString(payload,'record','parentSpanId') AS parent,
        JSONExtractString(payload,'record','endTimeUnixNano') AS end_ns,
        JSONExtractInt(payload,'record','status','code') AS status_code
        FROM telemetry WHERE project='demo' AND signal='traces' AND trace_id IN ({ids})
        ORDER BY trace_id,event_ns""")
    assert len(run["spans"]) == 5 * count
    run["metric_points"] = query(f"""SELECT service,event_ns,JSONExtractRaw(payload,'record') AS record
        FROM telemetry WHERE project='demo' AND signal='metrics'
        AND service IN ('gateway','orders','payments') AND event_ns BETWEEN {run['start_ns']} AND {run['end_ns']}
        ORDER BY event_ns,service,id""")
    for point in run["metric_points"]:
        point["record"] = json.loads(point["record"])
    assert {p["service"] for p in run["metric_points"]} == {"gateway", "orders", "payments"}
    return run


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", nargs="?", type=Path)
    parser.add_argument("--sustained", action="store_true", help="Run 65 requests per phase and check anomalies")
    args = parser.parse_args()
    sustained = args.sustained
    target = args.target or Path("evaluations/local-week5.json" if sustained else "evaluations/local-week4.json")
    subprocess.run(fault + ["test", "!", "-e", flag], check=True)
    count = 65 if sustained else 3
    runs = [collect(label, count) for label in ("control", "cascade")]
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({"project":"demo","use":"development","runs":runs}, separators=(",",":"))+"\n")
    print(f"Captured {target}: {count} healthy and {count} failed checkouts with spans and metrics")
    if sustained:
        # Allow the final closed detector window to commit before querying its evidence.
        time.sleep(16)
        start, fault_start = [int(r["start_ns"]) // 1_000_000 for r in runs]
        end = int(runs[1]["end_ns"]) // 1_000_000
        result = subprocess.check_output(
            ["docker", "compose", "exec", "-T", "postgres", "psql", "-XAt", "-v",
             "ON_ERROR_STOP=1", "-U", "sentinel", "-d", "sentinel"],
            input=f"""SELECT service, kind, end_ms FROM anomalies WHERE project='demo'
                AND service IN ('gateway','orders','payments')
                AND end_ms BETWEEN {start} AND {end} ORDER BY service, end_ms""", text=True)
        events = [line.split("|") for line in result.splitlines()]
        assert [row[:2] for row in events] == [[s, "errors"] for s in ("gateway", "orders", "payments")], events
        assert all(fault_start < int(t) <= fault_start + 60_000 for _, _, t in events), events
        print("No control anomalies. One error anomaly per service. Detection windows closed after",
              [(service, (int(t) - fault_start) / 1000) for service, _, t in events], "seconds")
