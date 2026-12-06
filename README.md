# Sentinel

Sentinel is a local-first observability project. The initial development stack runs PostgreSQL for project state, ClickHouse for telemetry and NATS JetStream for durable messaging.

## Local quickstart

Use Docker Engine with Linux containers and the Compose plugin. Run commands from the repository root. The first startup downloads the images.

1. On a fresh checkout, copy `.env.example` to `.env` with `cp .env.example .env` (Linux/WSL) or `Copy-Item .env.example .env` (PowerShell).
2. Set each password in `.env` to a different random value. Use the existing file on subsequent starts. PostgreSQL initializes its password on first startup, so keep that value with the volume.
3. Validate the configuration and start the services.

```sh
docker compose config --quiet
docker compose up -d --wait
docker compose ps
```

All three services should report healthy. The containers communicate on the project network. To open a database shell from the host, use `docker compose exec postgres psql -U sentinel -d sentinel` or `docker compose exec clickhouse clickhouse-client --user sentinel --ask-password --database sentinel`.

Use `docker compose logs --tail=50 SERVICE` to inspect startup errors, substituting the service name. Use `docker compose down` to stop the stack and keep its named volumes.

## Run the checkout demo

With the same local credentials, build the shared image and start the demo profile. The smoke test uses Python 3 on the host (use `python3` on Linux if needed).

```sh
docker compose build gateway
docker compose --profile demo up -d --wait
python demo/smoke.py
```

The test calls `GET http://127.0.0.1:8080/checkout` and checks that its trace contains five linked OpenTelemetry spans across gateway, orders and payments. The gateway is bound to loopback. Orders and payments are reachable inside the Compose network. To inspect the trace records, run `docker compose logs gateway orders payments`.

Finish with `docker compose --profile demo down` to stop all six services and retain database volumes. On Docker Desktop, close it with `docker desktop stop`.

## Project documents

- [PRD.md](PRD.md) defines product scope and acceptance criteria.
- [Architecture.md](Architecture.md) records technical design and decisions.
- [Handoff.md](Handoff.md) tracks the current state, verified commands and next steps.
