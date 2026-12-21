# Sentinel handoff

## Resume here

Sentinel is a solo final-year IT project for developers and SREs investigating failures in distributed services. Its core demonstration follows a fault from authenticated OpenTelemetry ingestion through anomaly detection, incident correlation and evidence-backed service ranking. A local LLM can explain the findings. Core monitoring and RCA must work with Ollama stopped.

Read [PRD.md](PRD.md) for release scope, requirement IDs, the roadmap and the MVP acceptance checklist. Read [Architecture.md](Architecture.md) for the system diagram, stack, data model, API contracts, accepted decisions and unresolved design choices.

## Current checkpoint

Weeks 1 through 5 are implemented. The [local quickstart](README.md) provisions a project key, builds the Go ingress/worker and optionally starts the three-service checkout demo. See [Architecture.md](Architecture.md#week-2-ingestion-contract) for the acknowledgement boundary, redaction policy, queue limits and record identity. Operator-managed local keys precede the management API.

Verified on the Windows Docker host (about 15.6 GiB RAM, 20 logical processors):

- Go unit tests cover nested configured redaction, project scoping and invalid span identity. A live gRPC test with storage paused rejected a missing key, then inspected the accepted redacted log directly in JetStream.
- `python demo/smoke.py` verified all five linked spans in ClickHouse, correlated logs for each service, and fresh counters and histograms from the authenticated HTTP/protobuf demo.
- `python demo/recovery.py` verified HTTP/JSON key rejection and a broker outage returning 503. An acknowledged batch stayed queued while storage was stopped, survived a forced broker process kill and restart and arrived with the credential-derived project and a redacted attribute. Replaying it produced one logical row.

The local Next.js workspace provides registration, login, project selection, time and service filters, log search and trace waterfalls. Run the credential initializer on existing checkouts. Each new account needs an explicit project membership from the operator.

Verified the production Compose build and the browser flow with two temporary accounts. A project member could find a failed checkout, inspect its five spans and return to its three logs. An unrelated account received 404 both for the original project URL and for the trace ID under its own project. The browser test also verified consecutive log pages, the return to the original page, mobile width and logout. The development capture in evaluations/week3.json contains three healthy HTTP 200s and three HTTP 502 cascades with payments as the independently injected origin, 30 spans and measured metric points.

Performance benchmarks and operating-system crash testing are pending. The PostgreSQL and dashboard reader credentials use Compose secret mounts. Both reported GitGuardian matches contained variable substitutions. The current reader password was absent from reachable Git patches and rendered Compose configuration. ClickHouse accepted the mounted credential and rejected an empty password. The browser smoke test passed against a fresh demo capture, including project isolation. GitGuardian incident status remains unverified.

### Week 4 verification

[Service discovery and RED metrics](Architecture.md#week-4-service-discovery-and-red-metrics) run on demand in the workspace. Overview and Services share the calculations. Service map shows observed calls, health labels and links to the selected service's metrics, traces and logs.

- `node --test apps/web/red.test.mjs` passed six tests covering resets, deltas, pooled histogram ranks, incomplete and stale data, graph layout and the week 3 capture. All six traces showed gateway → orders → payments. The control had zero 5xx responses. During the cascade, payments returned three 503s and each caller returned three 502s. The original 0–5 second bucket leaves control health Unknown.
- Rebuilt the demo and web images and ran `python demo/capture.py evaluations/local-week4.json`. The finer histogram buckets produced Healthy for each control service and Critical for each service during the fault when evaluated in separate labeled windows. Both runs are development evidence. No automated root cause ranking exists yet.
- `node apps/web/smoke.mjs evaluations/local-week4.json` passed against the production Compose build. The map showed six calls on each edge across the two runs. The test exercised dashboard time and service filters, mobile map navigation, service drill-down, project isolation and the existing explorer and session checks. Generate a fresh ignored capture for live tests after retention expires.

### Week 5 verification

The [detector](Architecture.md#week-5-anomaly-detection) runs as a separate Compose service using the web image. Rebuild `web` and start both `web` and `detector` after detector changes. The dashboard, service list and map use recent evaluations for live health. The Anomalies page reads project-scoped PostgreSQL events and links to traces. Incident grouping remains pending.

- `node --test apps/web/*.test.mjs` passed 12 tests. The short week 3 cascade starts an error streak and emits no sustained event. Tests cover cold starts, static and relative thresholds, variable and flat baselines, cooldown, replay, sparse traffic, counter coverage, missing exports and healthy surges.
- `python demo/capture.py evaluations/local-week5.json --sustained` recorded 65 healthy and 65 failed requests. Zero events during control. Exactly one error-rate anomaly each for gateway, orders and payments. The confirming window ended 26.72 seconds after injection. This measures event time and excludes the five-second ingestion grace and processing time.
- After the driver stopped, fresh unchanged exports produced Degraded health and one traffic-drop anomaly per service. Stopping the demo exporters and restarting the detector left all three services Unknown and no duplicate events. These observations used the local development stack.
- The production build and `node apps/web/smoke.mjs evaluations/local-week5.json` passed, including anomaly service filtering, trace drill-down, denial of cross-project access and an empty result for the unrelated project. Docker Desktop was stopped with volumes preserved.
- The detector catches up at most one minute after downtime. Thresholds need evaluation on separate workloads. The live run exercised errors and idle traffic. Latency spikes and healthy surges were checked with synthetic data.

## Constraints and evaluation context

- The planning assumption is 8-10 weeks for one developer. Implement P0 first. P1 follows a stable MVP and P2 is optional for submission.
- Mandatory software and service cost is zero. Initial downloads may use internet. Normal operation should work locally on Linux or WSL2. Workload capacity and model performance remain unmeasured.
- The MVP demonstration requires at least three instrumented services and three reproducible fault scenarios, including a cascade. Keep independently recorded ground truth and healthy controls.
- Reuse the early cascade and control for development. Reserve separate runs for final evaluation.
- Score missed detections and absent target candidates as localization misses. Report top-3 only when more than three candidates compete. Assess failure mechanism separately. Publish actual results even when targets are missed.

## Next work

1. Week 6 groups related anomalies within each project using time, dependency proximity and trace evidence. Use the persisted anomaly key and make correlation safe to replay.
2. Add incident lifecycle, acknowledgement, resolution, reopening and in-app alerts. Show active and resolved incidents in the workspace.
3. Verify one incident for the linked payment cascade. Keep unrelated simultaneous faults separate. Confirm a sustained traffic drop opens one incident while missing observations and healthy surges open none.

## Keeping this handoff current

After a meaningful change, update this checkpoint with what exists, what was verified (including commands and outcomes), current blockers and the next actionable step. Link to the architectural decision when one changes. Keep planned features and unmeasured targets clearly identified so a returning agent can resume from observed project state.

## Git workflow

After each task that changes the repository, verify the work, commit the task's changes and push the commit to the configured upstream. Confirm that the remote branch contains the commit before reporting completion.

## Docker shutdown

At the end of every Sentinel task that uses Docker Desktop, run `docker compose --profile demo down` from the repository root to preserve the project volumes, then run `docker desktop stop`. Verify Docker Desktop has stopped before reporting completion.
