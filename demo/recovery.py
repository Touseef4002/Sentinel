"""Verify local OTLP/HTTP acknowledgement, broker recovery and replay. Run with demo up."""
import json
import subprocess
import time
import uuid
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from smoke import query

compose = ["docker", "compose"]
key = next(line.split("=", 1)[1] for line in Path(".env").read_text().splitlines()
           if line.startswith("DEMO_INGEST_KEY="))
test_id = uuid.uuid4().hex
secret = uuid.uuid4().hex
record = {"timeUnixNano": str(time.time_ns()), "body": {"stringValue": test_id},
          "attributes": [{"key": "Password", "value": {"stringValue": secret}}]}
payload = {"resourceLogs": [{"resource": {"attributes": [
    {"key": "project", "value": {"stringValue": "forged"}}]},
    "scopeLogs": [{"logRecords": [record]}]}]}


def send(token):
    request = Request("http://127.0.0.1:4318/v1/logs", json.dumps(payload).encode(),
                      {"Content-Type": "application/json", "Authorization": "Bearer " + token})
    try:
        with urlopen(request, timeout=15) as response:
            return response.status
    except HTTPError as error:
        return error.code


def stored():
    return query(f"SELECT project,payload,received_ns FROM telemetry WHERE signal='logs' AND position(payload,'{test_id}')>0")


assert send("invalid") == 401
try:
    subprocess.run(compose + ["stop", "storage"], check=True)
    assert send(key) == 200
    assert stored() == []
    subprocess.run(compose + ["kill", "-s", "SIGKILL", "nats"], check=True)
    assert send(key) == 503
finally:
    subprocess.run(compose + ["up", "-d", "--wait", "nats", "ingress", "storage"], check=True)

for _ in range(20):
    result = stored()
    if result:
        break
    time.sleep(1)
assert len(result) == 1 and result[0]["project"] == "demo"
assert secret not in result[0]["payload"] and "[REDACTED]" in result[0]["payload"]
first_receipt = int(result[0]["received_ns"])
assert send(key) == 200
for _ in range(20):
    latest = stored()
    if latest and int(latest[0]["received_ns"]) > first_receipt:
        break
    time.sleep(1)
else:
    raise AssertionError("replay did not reach storage")
assert len(stored()) == 1
assert secret not in latest[0]["payload"] and "[REDACTED]" in latest[0]["payload"]
diagnostics = subprocess.check_output(compose + ["--profile", "ai", "--profile", "demo",
                                      "logs", "--since", "10m"], stderr=subprocess.STDOUT)
assert secret.encode() not in diagnostics
reports = subprocess.check_output(compose + ["exec", "-T", "postgres", "psql", "-XAt",
                                  "-U", "sentinel", "-c", "SELECT report FROM ai_reports"])
assert secret.encode() not in reports
print("Verified authentication, project scope, redaction, durable recovery and one logical row after replay")
