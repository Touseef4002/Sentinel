# Sentinel handoff

## Resume here

Sentinel is a solo final-year IT project for developers and SREs investigating failures in distributed services. Its core demonstration follows a fault from authenticated OpenTelemetry ingestion through anomaly detection, incident correlation and evidence-backed service ranking. A local LLM can explain the findings. Core monitoring and RCA must work with Ollama stopped.

Read [PRD.md](PRD.md) for release scope, requirement IDs, the roadmap and the MVP acceptance checklist. Read [Architecture.md](Architecture.md) for the system diagram, stack, data model, API contracts, accepted decisions and unresolved design choices.

## Current checkpoint

Week 1 is complete. Week 2 starts with authenticated ingestion. PRD v1.1 is final. Its review established pre-persistence redaction, durable OTLP acknowledgement, replay-safe P0 incident updates, distinct handling of zero traffic and missing observations, and separate evaluation of service rank and failure mechanism. The roadmap now includes an early cascading fault paired with a healthy control.

The repository now has a [local quickstart](README.md), Compose services for PostgreSQL, ClickHouse and NATS JetStream, readiness checks, persistent volumes and a Git-ignored credential file. The Compose stack can be started on demand for integration work. The optional demo profile adds gateway, orders and payments. The management API and ingestion pipeline are pending.

The Windows development host reports about 15.6 GiB RAM and 20 logical processors. Container resource limits and workload capacity still need measurement. Verified that `docker compose config --quiet` succeeds with local credentials and that `git check-ignore .env` excludes the credential file. On this host, `docker compose up -d --wait` brought all three services to healthy. The stack was then stopped with `docker compose down`, preserving its volumes.

The GitGuardian-reported PostgreSQL assignment in the initial commit contained a Compose substitution and error message. PostgreSQL now reads a Compose-mounted secret from the same local credential source. Verified all three readiness checks and a password-authenticated TCP query against the existing PostgreSQL volume. GitGuardian dashboard status requires a separate check.

Verified the demo on this host with `docker compose build gateway`, `docker compose --profile demo up -d --wait` and `python demo/smoke.py`. All six services were healthy. One checkout produced five linked spans. Stopping payments produced HTTP 502 at the gateway. Restarting payments restored successful checkout and the smoke test passed again. Spans currently go to container output.

## Constraints and evaluation context

- The planning assumption is 8-10 weeks for one developer. Implement P0 first. P1 follows a stable MVP and P2 is optional for submission.
- Mandatory software and service cost is zero. Initial downloads may use internet. Normal operation should work locally on Linux or WSL2. Workload capacity and model performance remain unmeasured.
- The MVP demonstration requires at least three instrumented services and three reproducible fault scenarios, including a cascade. Keep independently recorded ground truth and healthy controls.
- Capture the early cascade and control in week 3 and inspect their traces and RED metrics in week 4. Reuse these for development. Reserve separate runs for final evaluation.
- Score missed detections and absent target candidates as localization misses. Report top-3 only when more than three candidates compete. Assess failure mechanism separately. Publish actual results even when targets are missed.

## Next work

1. Settle the first ingestion design decisions in Architecture.md, particularly the acknowledgement boundary, trusted project context and stable identities.
2. Connect the demo exporter to authenticated OTLP ingress and verify project identity survives batching.
3. Build authenticated ingestion and storage in week 2. Verify that restart after acknowledgement preserves accepted records and that the sensitive-field marker stays out of all durable paths.

## Keeping this handoff current

After a meaningful change, update this checkpoint with what exists, what was verified (including commands and outcomes), current blockers and the next actionable step. Link to the architectural decision when one changes. Keep planned features and unmeasured targets clearly identified so a returning agent can resume from observed project state.

## Git workflow

After each task that changes the repository, verify the work, commit the task's changes and push the commit to the configured upstream. Confirm that the remote branch contains the commit before reporting completion.

## Docker shutdown

At the end of every Sentinel task that uses Docker Desktop, run `docker compose --profile demo down` from the repository root to preserve the project volumes, then run `docker desktop stop`. Verify Docker Desktop has stopped before reporting completion.
