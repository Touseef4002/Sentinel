# Sentinel handoff

## Resume here

Sentinel is a solo final-year IT project for developers and SREs investigating failures in distributed services. Its core demonstration follows a fault from authenticated OpenTelemetry ingestion through anomaly detection, incident correlation and evidence-backed service ranking. A local LLM can explain the findings. Core monitoring and RCA must work with Ollama stopped.

Read [PRD.md](PRD.md) for release scope, requirement IDs, the roadmap and the MVP acceptance checklist. Read [Architecture.md](Architecture.md) for the system diagram, stack, data model, API contracts, accepted decisions and unresolved design choices.

## Current checkpoint

Weeks 1 through 3 are implemented. The [local quickstart](README.md) provisions a project key, builds the Go ingress/worker and optionally starts the three-service checkout demo. See [Architecture.md](Architecture.md#week-2-ingestion-contract) for the acknowledgement boundary, redaction policy, queue limits and record identity. Operator-managed local keys precede the management API.

Verified on the Windows Docker host (about 15.6 GiB RAM, 20 logical processors):

- Go unit tests cover nested configured redaction, project scoping and invalid span identity. A live gRPC test with storage paused rejected a missing key, then inspected the accepted redacted log directly in JetStream.
- `python demo/smoke.py` verified all five linked spans in ClickHouse, correlated logs for each service, and fresh counters and histograms from the authenticated HTTP/protobuf demo.
- `python demo/recovery.py` verified HTTP/JSON key rejection and a broker outage returning 503. An acknowledged batch stayed queued while storage was stopped, survived a forced broker process kill and restart and arrived with the credential-derived project and a redacted attribute. Replaying it produced one logical row.

The local Next.js workspace provides registration, login, project selection, time and service filters, log search and trace waterfalls. Run the credential initializer on existing checkouts. Each new account needs an explicit project membership from the operator.

Verified the production Compose build and the browser flow with two temporary accounts. A project member could find a failed checkout, inspect its five spans and return to its three logs. An unrelated account received 404 both for the original project URL and for the trace ID under its own project. The browser test also verified consecutive log pages, the return to the original page, mobile width and logout. The development capture in evaluations/week3.json contains three healthy HTTP 200s and three HTTP 502 cascades with payments as the independently injected origin, 30 spans and measured metric points.

Performance benchmarks and operating-system crash testing are pending. The PostgreSQL and dashboard reader credentials use Compose secret mounts. Both reported GitGuardian matches contained variable substitutions. The current reader password was absent from reachable Git patches and rendered Compose configuration. ClickHouse accepted the mounted credential and rejected an empty password. The browser smoke test passed against a fresh demo capture, including project isolation. GitGuardian incident status remains unverified.

## Constraints and evaluation context

- The planning assumption is 8-10 weeks for one developer. Implement P0 first. P1 follows a stable MVP and P2 is optional for submission.
- Mandatory software and service cost is zero. Initial downloads may use internet. Normal operation should work locally on Linux or WSL2. Workload capacity and model performance remain unmeasured.
- The MVP demonstration requires at least three instrumented services and three reproducible fault scenarios, including a cascade. Keep independently recorded ground truth and healthy controls.
- Capture the early cascade and control in week 3 and inspect their traces and RED metrics in week 4. Reuse these for development. Reserve separate runs for final evaluation.
- Score missed detections and absent target candidates as localization misses. Report top-3 only when more than three candidates compete. Assess failure mechanism separately. Publish actual results even when targets are missed.

## Next work

1. Week 4: discover service nodes and directed dependencies and build the topology view.
2. Compute RED metrics from reset-aware counter deltas and merged histogram distributions. Compare the payment fault with its matched healthy run.
3. Verify missing-data health states. Reserve separate runs for held-out evaluation.

## Keeping this handoff current

After a meaningful change, update this checkpoint with what exists, what was verified (including commands and outcomes), current blockers and the next actionable step. Link to the architectural decision when one changes. Keep planned features and unmeasured targets clearly identified so a returning agent can resume from observed project state.

## Git workflow

After each task that changes the repository, verify the work, commit the task's changes and push the commit to the configured upstream. Confirm that the remote branch contains the commit before reporting completion.

## Docker shutdown

At the end of every Sentinel task that uses Docker Desktop, run `docker compose --profile demo down` from the repository root to preserve the project volumes, then run `docker desktop stop`. Verify Docker Desktop has stopped before reporting completion.
