"""Bounded OTLP/HTTP JSON log benchmark on the isolated demo. Run after scoring."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import secrets
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from score import manager, p95, page
from smoke import query

KEY = next(line.split("=", 1)[1] for line in Path(".env").read_text().splitlines()
           if line.startswith("DEMO_INGEST_KEY="))


def send(service, count):
    start = time.time_ns()
    records = [{"timeUnixNano": str(start + i), "body": {"stringValue": "synthetic checkout log " + str(i)}}
               for i in range(count)]
    payload = {"resourceLogs": [{"resource": {"attributes": [
        {"key": "service.name", "value": {"stringValue": service}}]},
        "scopeLogs": [{"logRecords": records}]}]}
    req = Request("http://127.0.0.1:4318/v1/logs", json.dumps(payload).encode(),
                  {"Content-Type": "application/json", "Authorization": "Bearer " + KEY})
    try:
        with urlopen(req, timeout=15) as response:
            return response.status
    except HTTPError as exc:
        return exc.code


def load(service, rate, duration):
    batch = 500
    jobs = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        start = time.monotonic()
        for i in range(duration * rate // batch):
            time.sleep(max(0, start + i * batch / rate - time.monotonic()))
            jobs.append(pool.submit(send, service, batch))
        codes = [job.result() for job in jobs]
    elapsed = max(duration, time.monotonic() - start)
    accepted = codes.count(200) * batch
    for _ in range(60):
        stored = int(query(f"""SELECT count() AS n FROM telemetry WHERE project='demo'
            AND signal='logs' AND service='{service}'""")[0]["n"])
        if stored >= accepted:
            break
        time.sleep(1)
    observed = time.monotonic() - start
    return dict(target_rps=rate, seconds=duration, batch=batch, concurrency_limit=4,
                sent=len(jobs)*batch, accepted=accepted, stored=stored,
                status_counts={str(code):codes.count(code) for code in set(codes)},
                ack_seconds=round(elapsed, 3), ack_rps=round(accepted/elapsed),
                observed_seconds=round(observed, 3), stored_rps=round(stored/observed))


if __name__ == "__main__":
    prefix = "bench-" + secrets.token_hex(6)
    fresh = []
    with manager() as request:
        for i in range(20):
            service = prefix + "-" + str(i)
            start = time.monotonic()
            assert send(service, 1) == 200
            while not page(request("/logs?project=demo&minutes=15&service=" + service))["rows"]:
                if time.monotonic() - start > 15:
                    raise TimeoutError("Log did not become visible")
                time.sleep(0.1)
            fresh.append(round((time.monotonic() - start)*1000))
            time.sleep(max(0, start+1-time.monotonic()))
    result = {"freshness_ms": fresh, "freshness_p95_ms": p95(fresh),
              "sustained": load(prefix+"-steady", 5000, 30),
              "burst": load(prefix+"-burst", 10000, 5)}
    print(json.dumps(result, indent=2))
    assert all(row["stored"] == row["accepted"] for row in (result["sustained"],result["burst"]))
