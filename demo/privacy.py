"""Exercise credential rotation and one sensitive marker across live and rejected deliveries."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import secrets
import subprocess
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from smoke import query

project = "privacy-" + secrets.token_hex(6)
marker = secrets.token_hex(24)
trace = secrets.token_hex(16)
span = secrets.token_hex(8)
ts = time.time_ns()
resource = {"attributes": [{"key": "service.name", "value": {"stringValue": project}},
                           {"key": "project", "value": {"stringValue": "forged"}}]}
ids = {"traceId": trace, "spanId": span}
record = {**ids, "timeUnixNano": str(ts), "severityNumber": 17,
          "attributes": [{"key": "private.test", "value": {"stringValue": marker}}]}
logs = {"resourceLogs": [{"resource": resource, "scopeLogs": [{"logRecords": [record]}]}]}
traces = {"resourceSpans": [{"resource": resource, "scopeSpans": [{"spans": [{
    **ids, "name": "privacy check", "startTimeUnixNano": str(ts), "endTimeUnixNano": str(ts+1),
    "status": {"code": 2}}]}]}]}


def docker(*args, **kwargs):
    return subprocess.check_output(["docker", *args], text=True, **kwargs).strip()


@contextmanager
def receiver(key):
    # Use a disposable copy of ingress so the user's project registry stays unchanged.
    registry = json.dumps({hashlib.sha256(key.encode()).hexdigest(): project})
    container = docker("run", "--rm", "-d", "--network", "sentinel_default",
                       "-p", "127.0.0.1::4318", "-e", "PROJECT_KEYS", "-e", "REDACT_KEYS=private.test",
                       "sentinel-ingestion:local", env={**os.environ, "PROJECT_KEYS": registry})
    try:
        base = "http://" + docker("port", container, "4318/tcp")
        for _ in range(50):
            try:
                with urlopen(base + "/healthz", timeout=1):
                    break
            except OSError:
                time.sleep(0.2)
        else:
            raise TimeoutError("Test receiver not ready")
        yield base
        assert marker not in docker("logs", container, stderr=subprocess.STDOUT)
    finally:
        docker("stop", container)


def send(base, key, signal, body):
    req = Request(base + "/v1/" + signal, json.dumps(body).encode(),
                  {"Content-Type": "application/json", "Authorization": "Bearer " + key})
    try:
        with urlopen(req, timeout=12) as reply:
            return reply.status
    except HTTPError as exc:
        return exc.code


def check():
    first, second = secrets.token_hex(32), secrets.token_hex(32)
    with receiver(first) as base:
        assert send(base, first, "logs", logs) == 200
    with receiver(second) as base:
        assert send(base, first, "logs", logs) == 401
        assert send(base, second, "traces", traces) == 200
    for _ in range(20):
        rows = query(f"SELECT project,signal,id,payload FROM telemetry WHERE trace_id='{trace}'")
        if len(rows) == 2:
            break
        time.sleep(1)
    assert len(rows) == 2 and all(row["project"] == project for row in rows)
    log = next(row for row in rows if row["signal"] == "logs")
    assert marker not in json.dumps(rows) and "[REDACTED]" in log["payload"]
    # Supply only the incident window and metric. The trace and log must come from ClickHouse.
    check_report = """
import {investigate} from './lib/evidence.mjs';
import {generateReport} from './lib/report.mjs';
import {db} from './db.mjs';
const project=process.argv[2], end=Number(process.argv[3]);
const analysis=await investigate({project,start_ms:end-10000,last_ms:end},
  [{service:project,evidence:{kind:'errors',score:1,value:1,start:end-10000,end}}],[]);
let prompt;
const report=await generateReport(analysis,(url,options)=>{
  prompt=JSON.parse(options.body);
  return fetch(url,options);
},true);
try {
  const saved=await db.begin(async sql=>{
    const [incident]=await sql`INSERT INTO incidents(project,category,services,severity,start_ms,last_ms,updated_ms)
      VALUES (${project},'Performance',${[project]},'Critical',${end-10000},${end},${end}) RETURNING id`;
    await sql`INSERT INTO ai_reports(project,incident_id,report)
      VALUES (${project},${incident.id},${sql.json(report)})`;
    const [row]=await sql`SELECT report FROM ai_reports WHERE project=${project} AND incident_id=${incident.id}`;
    await sql`DELETE FROM incidents WHERE project=${project} AND id=${incident.id}`;
    return row.report;
  });
  console.log(JSON.stringify({analysis,prompt,report:saved}));
} finally {await db.end()}
"""
    raw = docker("compose", "exec", "-T", "reports", "node", "--input-type=module", "-",
                 project, str(ts//1_000_000), input=check_report)
    assert marker not in raw
    result = json.loads(raw)
    assert any(item.get("log") == log["id"] for item in result["report"]["evidence"])
    assert "L1" in result["prompt"]["format"]["properties"]["citations"]["items"]["enum"]
    assert marker not in docker("compose", "--profile", "ai", "logs", "--since", "5m", stderr=subprocess.STDOUT)
    broker = docker("run", "-d", "--rm", "--network", "none", "nats:2.11.8-alpine", "-js")
    try:
        docker("run", "--rm", "--network", "container:"+broker,
               "-v", str(Path("apps/ingestion").resolve())+":/src:ro",
               "-e", "ISOLATED_NATS=1", "-e", "SENTINEL_TEST_MARKER", "sentinel-tests:local",
               "go", "test", "-count=1", "-run", "^TestDeadLetterRedaction$", "./...",
               env={**os.environ, "SENTINEL_TEST_MARKER": marker})
    finally:
        docker("stop", broker)
    print("Verified rotation, scope, redaction, AI input, worker diagnostics and dead letters.",
          "Report source:", result["report"]["source"])


if __name__ == "__main__":
    check()
