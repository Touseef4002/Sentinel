"""Exercise checkout and verify the stored trace, linked logs and fresh RED metrics."""
import json
import re
import subprocess
import time
from urllib.request import urlopen


def query(sql):
    raw = subprocess.check_output(
        ["docker", "compose", "exec", "-T", "clickhouse", "sh", "-c",
         'exec clickhouse-client --user sentinel --password "$CLICKHOUSE_PASSWORD" --database sentinel'],
        input=sql + " FORMAT JSONEachRow", text=True, timeout=15)
    return [json.loads(line) for line in raw.splitlines()]


def smoke():
    start = time.time_ns()
    with urlopen("http://127.0.0.1:8080/checkout", timeout=10) as response:
        checkout = json.load(response)
    trace_id = checkout["trace_id"]
    assert checkout["status"] == "ok" and re.fullmatch("[a-f0-9]{32}", trace_id)
    services = {"gateway", "orders", "payments"}
    expected_metrics = {(s, m) for s in services for m in ("http.server.requests", "http.server.duration")}
    for _ in range(20):
        rows = query(f"SELECT service,signal,span_id,payload FROM telemetry WHERE project='demo' AND trace_id='{trace_id}'")
        metrics = query(f"SELECT DISTINCT service, JSONExtractString(payload,'record','name') AS metric FROM telemetry WHERE project='demo' AND signal='metrics' AND event_ns >= {start}")
        spans = [(r["service"], json.loads(r["payload"])["record"]) for r in rows if r["signal"] == "traces"]
        logs = {(r["service"], r["span_id"]) for r in rows if r["signal"] == "logs"}
        if len(spans) == 5 and len(logs) == 3 and expected_metrics <= {(r["service"], r["metric"]) for r in metrics}:
            break
        time.sleep(1)
    else:
        raise AssertionError(f"Missing demo signals for {trace_id}: {len(spans)} spans, {len(logs)} linked logs, metrics {metrics}")
    parent = None
    for service, kind, route in [("gateway", 2, "/checkout"), ("gateway", 3, "/orders"),
                                 ("orders", 2, "/orders"), ("orders", 3, "/payments"), ("payments", 2, "/payments")]:
        matches = [r for s, r in spans if s == service and r.get("parentSpanId") == parent
                   and r["kind"] == kind and r["name"] == route]
        assert len(matches) == 1, (service, kind, route, trace_id)
        parent = matches[0]["spanId"]
        if kind == 2:
            assert (service, parent) in logs
    print(f"Verified {trace_id}: five linked spans, three correlated logs and all six service metrics")


if __name__ == "__main__":
    smoke()
