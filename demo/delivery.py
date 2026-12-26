"""Compare synchronized small exports with the detector's five-second grace period."""
from concurrent.futures import ThreadPoolExecutor
from collections import Counter
import json
import secrets
import time

from benchmark import send
from score import p95
from smoke import query


def probe(burst, interval):
    service = "delivery-" + secrets.token_hex(6)
    seen = {}
    samples = []
    jobs = []

    def export():
        with ThreadPoolExecutor(max_workers=burst) as pool:
            for i in range(int(30 / interval)):
                time.sleep(max(0, start + i * interval - time.monotonic()))
                jobs.extend(pool.submit(send, service, 1) for _ in range(burst))

    with ThreadPoolExecutor(max_workers=1) as producer:
        start = time.monotonic()
        future = producer.submit(export)
        for second in range(0, 180, 2):
            time.sleep(max(0, start + second - time.monotonic()))
            rows = query(f"""SELECT id,
                (toInt64(toUnixTimestamp64Nano(now64(9)))-toInt64(received_ns))/1e6 AS lag
                FROM telemetry WHERE project='demo' AND signal='logs' AND service='{service}'""")
            for row in rows:
                seen.setdefault(row["id"], round(row["lag"]))
            accepted = sum(job.done() and job.result() == 200 for job in jobs)
            samples.append([second, accepted, len(seen)])
            if future.done() and len(seen) == accepted:
                break
        future.result()
    codes = Counter(job.result() for job in jobs)
    assert seen and len(seen) == codes[200]
    return {"burst": burst, "interval_s": interval, "http": dict(codes), "visible": len(seen),
            "first_seen_p95_ms": p95(list(seen.values())),
            "max_pending": max(acked-visible for _, acked, visible in samples),
            "seconds_accepted_visible": samples}


if __name__ == "__main__":
    print(json.dumps([probe(8, 0.25), probe(24, 1)], indent=2))
