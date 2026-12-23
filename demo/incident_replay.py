"""Replay a stored demo failure after correlation and check both storage boundaries."""
import json
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import Request, urlopen
from smoke import query

run = next(r for r in json.loads(Path(sys.argv[1]).read_text())["runs"] if r["label"] == "cascade")
start, end = (int(run[k]) // 1_000_000 for k in ("start_ns", "end_ns"))
trace = run["requests"][0]["trace_id"]
assert re.fullmatch("[0-9a-f]{32}", trace)


def snapshot():
    result = subprocess.check_output(
        ["docker", "compose", "exec", "-T", "postgres", "psql", "-XAt", "-U", "sentinel", "-d", "sentinel"],
        input=f"""SELECT count(DISTINCT i.id), count(*), count(*) FILTER (WHERE e.alert)
          FROM incidents i JOIN incident_events e ON i.project=e.project AND i.id=e.incident_id
          WHERE i.project='demo' AND i.category='Performance' AND i.id IN (
            SELECT incident_id FROM anomalies WHERE project='demo' AND kind='errors'
            AND end_ms BETWEEN {start} AND {end})""", text=True)
    return result.strip()


def stored():
    return query(f"""SELECT payload,received_ns FROM telemetry WHERE project='demo'
        AND signal='traces' AND trace_id='{trace}' ORDER BY span_id""")


before = snapshot()
assert before == "1|1|1", before
rows = stored()
assert len(rows) == 5
spans = []
for row in rows:
    p = json.loads(row["payload"])
    spans.append({"resource": p["resource"], "schemaUrl": p.get("resourceSchemaUrl") or "",
                  "scopeSpans": [{"scope": p["scope"], "schemaUrl": p.get("scopeSchemaUrl") or "",
                                  "spans": [p["record"]]}]})
key = next(line.split("=", 1)[1] for line in Path(".env").read_text().splitlines()
           if line.startswith("DEMO_INGEST_KEY="))
request = Request("http://127.0.0.1:4318/v1/traces", json.dumps({"resourceSpans": spans}).encode(),
                  {"Content-Type": "application/json", "Authorization": "Bearer " + key})
with urlopen(request, timeout=15) as response:
    assert response.status == 200
for _ in range(15):
    after = stored()
    if len(after) == 5 and all(int(a["received_ns"]) > int(b["received_ns"]) for a, b in zip(after, rows)):
        break
    time.sleep(1)
else:
    raise AssertionError("Expected five replacement spans after replay")
assert [r["payload"] for r in rows] == [r["payload"] for r in after]
assert snapshot() == before
print("Replay preserved five spans, one incident, one timeline entry and one critical alert.")
