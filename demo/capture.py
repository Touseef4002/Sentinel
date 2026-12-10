"""Capture matched development runs on the isolated checkout demo; run from repo root."""
import json
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen
from smoke import query

fault = ["docker", "compose", "exec", "-T", "payments"]
flag = "/tmp/sentinel-payment-fault"


def collect(label):
    run = {"label": label, "origin": "payments" if label == "cascade" else None,
           "mechanism": "injected payment rejection" if label == "cascade" else None,
           "request_interval_seconds": 1, "requests": []}
    # The host clock and HTTP responses provide labels independently of stored telemetry.
    run["start_ns"] = str(time.time_ns())
    if label == "cascade":
        subprocess.run(fault + ["mkdir", flag], check=True)
    try:
        for _ in range(3):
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
    assert len(run["spans"]) == 15
    run["metric_points"] = query(f"""SELECT service,event_ns,JSONExtractRaw(payload,'record') AS record
        FROM telemetry WHERE project='demo' AND signal='metrics'
        AND service IN ('gateway','orders','payments') AND event_ns BETWEEN {run['start_ns']} AND {run['end_ns']}
        ORDER BY event_ns,service,id""")
    for point in run["metric_points"]:
        point["record"] = json.loads(point["record"])
    assert {p["service"] for p in run["metric_points"]} == {"gateway", "orders", "payments"}
    return run


if __name__ == "__main__":
    target = Path(sys.argv[1]) if len(sys.argv)>1 else Path("evaluations/week3.json")
    subprocess.run(fault + ["test", "!", "-e", flag], check=True)
    runs = [collect(label) for label in ("control", "cascade")]
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({"project":"demo","use":"development","runs":runs}, separators=(",",":"))+"\n")
    print(f"Captured {target}: 3 healthy and 3 failed checkouts, 30 spans and observed metric points")
