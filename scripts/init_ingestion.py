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
if "PROJECT_KEYS" in settings or "DEMO_INGEST_KEY" in settings:
    raise SystemExit("Ingestion settings already present; existing credentials preserved.")
key = secrets.token_hex(32)
registry = {hashlib.sha256(key.encode()).hexdigest(): "demo"}
with path.open("a") as config:
    config.write(f"\nDEMO_INGEST_KEY={key}\nPROJECT_KEYS='{json.dumps(registry)}'\n")
