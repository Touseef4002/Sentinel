"""Run from the repository root with the Compose demo profile running."""
import json
import subprocess
from urllib.request import urlopen

with urlopen("http://127.0.0.1:8080/checkout", timeout=10) as response:
    checkout = json.load(response)
assert checkout["status"] == "ok", checkout
trace_id = "0x" + checkout["trace_id"]
logs = subprocess.check_output(
    ["docker", "compose", "logs", "--since", "1m", "--no-log-prefix",
     "gateway", "orders", "payments"], text=True
)
spans = {}
for line in logs.splitlines():
    if line.startswith("{") and trace_id in line:
        span = json.loads(line)
        if span["context"]["trace_id"] == trace_id:
            spans[span["context"]["span_id"]] = span

expected = [
    ("gateway", "SpanKind.SERVER", "/checkout"),
    ("gateway", "SpanKind.CLIENT", "/orders"),
    ("orders", "SpanKind.SERVER", "/orders"),
    ("orders", "SpanKind.CLIENT", "/payments"),
    ("payments", "SpanKind.SERVER", "/payments"),
]
assert len(spans) == len(expected), f"Expected five spans for {trace_id}, got {len(spans)}"
parent = None
for service, kind, route in expected:
    matches = [s for s in spans.values() if s["parent_id"] == parent
               and s["resource"]["attributes"]["service.name"] == service
               and s["kind"] == kind and s["name"] == route]
    assert len(matches) == 1, f"Missing or duplicate {service} {kind} under {parent}"
    parent = matches[0]["context"]["span_id"]
print(f"Verified checkout {trace_id}: gateway -> orders -> payments (5 linked spans)")
