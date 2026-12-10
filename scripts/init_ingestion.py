"""Provision the local demo ingestion key once, preserving existing database credentials."""
import hashlib
import json
import secrets
from pathlib import Path

path = Path(".env")
if not path.is_file():
    raise SystemExit("Create .env from .env.example and set database passwords first.")
settings = dict(line.split("=", 1) for line in path.read_text().splitlines()
                if "=" in line and not line.startswith("#"))
if ("PROJECT_KEYS" in settings) != ("DEMO_INGEST_KEY" in settings):
    raise SystemExit("Incomplete ingestion settings; restore the missing value.")
with path.open("a") as config:
    if "PROJECT_KEYS" not in settings:
        key = secrets.token_hex(32)
        registry = {hashlib.sha256(key.encode()).hexdigest(): "demo"}
        config.write(f"\nDEMO_INGEST_KEY={key}\nPROJECT_KEYS='{json.dumps(registry)}'\n")
    if not settings.get("WEB_CLICKHOUSE_PASSWORD"):
        config.write(f"\nWEB_CLICKHOUSE_PASSWORD={secrets.token_hex(32)}\n")
