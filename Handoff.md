# Sentinel handoff

## Resume here

Sentinel is a solo final-year IT project for developers and SREs investigating failures in distributed services. Its core demonstration follows a fault from authenticated OpenTelemetry ingestion through anomaly detection, incident correlation and evidence-backed service ranking. A local LLM can explain the findings. Core monitoring and RCA must work with Ollama stopped.

Read [PRD.md](PRD.md) for release scope, requirement IDs, the roadmap and the MVP acceptance checklist. Read [Architecture.md](Architecture.md) for the system diagram, stack, data model, API contracts, accepted decisions and unresolved design choices.

## Current checkpoint

Weeks 1 through 8 are implemented. Week 9 is paused after the first held-out evaluation. Resume with the findings below. The [local quickstart](README.md) provisions a project key, builds the Go ingress/worker and optionally starts the three-service checkout demo. See [Architecture.md](Architecture.md#week-2-ingestion-contract) for the acknowledgement boundary, redaction policy, queue limits and record identity. Operator-managed local keys precede the management API.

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
- Rebuilt the demo and web images and ran `python demo/capture.py evaluations/local-week4.json`. The finer histogram buckets produced Healthy for each control service and Critical for each service during the fault when evaluated in separate labeled windows. Both runs are development evidence.
- `node apps/web/smoke.mjs evaluations/local-week4.json` passed against the production Compose build. The map showed six calls on each edge across the two runs. The test exercised dashboard time and service filters, mobile map navigation, service drill-down, project isolation and the existing explorer and session checks. Generate a fresh ignored capture for live tests after retention expires.

### Week 5 verification

The [detector](Architecture.md#week-5-anomaly-detection) runs as a separate Compose service using the web image. Rebuild `web` and start both `web` and `detector` after detector changes. The dashboard, service list and map use recent evaluations for live health. The Anomalies page reads project-scoped PostgreSQL events and links to traces and incidents.

- `node --test apps/web/*.test.mjs` passed 12 tests. The short week 3 cascade starts an error streak and emits no sustained event. Tests cover cold starts, static and relative thresholds, variable and flat baselines, cooldown, replay, sparse traffic, counter coverage, missing exports and healthy surges.
- `python demo/capture.py evaluations/local-week5.json --sustained` recorded 65 healthy and 65 failed requests. Zero events during control. Exactly one error-rate anomaly each for gateway, orders and payments. The confirming window ended 26.72 seconds after injection. This measures event time and excludes the five-second ingestion grace and processing time.
- After the driver stopped, fresh unchanged exports produced Degraded health and one traffic-drop anomaly per service. Stopping the demo exporters and restarting the detector left all three services Unknown and no duplicate events. These observations used the local development stack.
- The production build and `node apps/web/smoke.mjs evaluations/local-week5.json` passed, including anomaly service filtering, trace drill-down, denial of cross-project access and an empty result for the unrelated project. Docker Desktop was stopped with volumes preserved.
- The detector catches up at most one minute after downtime. Thresholds need evaluation on separate workloads. The live run exercised errors and idle traffic. Latency spikes and healthy surges were checked with synthetic data.

### Week 6 verification

The [incident worker and lifecycle](Architecture.md#week-6-incident-correlation-and-alerts) use the existing detector process, PostgreSQL and ClickHouse. Rebuild the shared web image for both processes. Registration and existing grants retain read-only access. Use `python scripts/grant_project.py your-email@example.org demo --manage-incidents` to enable lifecycle actions. The worker also picked up the previously stored week 5 anomalies within retention.

- `python demo/capture.py evaluations/local-week6.json --sustained` gave zero anomalies for 65 healthy requests. The subsequent 65 failed checkouts produced one error anomaly per service, with confirming windows ending 25.75 seconds after injection. All three joined a single critical incident with two observed edges and one alert. Fresh zero counts after the driver stopped produced a separate three-service traffic-drop incident.
- `python demo/incident_replay.py evaluations/local-week6.json` resubmitted a failed checkout over OTLP and verified five replacement spans with unchanged content, one incident, one timeline entry and one critical alert.
- `node --test apps/web/*.test.mjs` passed 16 tests. The production Compose build and `node apps/web/smoke.mjs evaluations/local-week6.json` passed. The browser followed an observed dependency into its trace. A temporary project checked separate simultaneous faults, surge exclusion, replay, one-time warning escalation, permission checks, stale submissions, mobile width and the full lifecycle including reopening. Temporary records were removed.
- Thresholds and time windows are development choices. Data gaps can split related signals. Unrelated signals on one service can still overlap. The tests above are development evidence, separate from held-out evaluation.

### Week 7 verification

The [deterministic ranking](Architecture.md#week-7-deterministic-root-cause-analysis) is computed when an authorized user opens an incident. See `apps/web/lib/evidence.mjs` for bounded project reads and `apps/web/lib/ranking.mjs` for scoring. No separate model or ranking worker is required. Rankings can change with late or expired telemetry. Mechanism assessment remains undetermined.

- `node --test apps/web/*.test.mjs` passed 22 tests. The original week 3 fault was shorter than the detector persistence threshold, so its offline test evaluates localization separately. Severity alone tied all three services. Adding trace ancestry placed payments first, then orders and gateway. The matched control produced no candidates. This is a development replay. A missed detection would still count as a miss in the end-to-end evaluation.
- The first sustained run during a concurrent Docker image build lost one payment span and a log batch to HTTP 429 backpressure. The capture correctly failed its five-spans-per-checkout assertion. Build before running the demo and keep this loss visible in the week 9 load evaluation.
- The isolated repeat of `python demo/capture.py evaluations/local-week7.json --sustained` captured 65 healthy and 65 failed checkouts. Zero control anomalies. Three error anomalies formed one incident, with confirming windows ending 37.674 seconds after injection. The sampled ranking was payments 100, orders 87.5, gateway 75. The first-ranked service matched the injected origin in this one development run. Top-3 is inapplicable with three candidates. No held-out accuracy is claimed.
- The production build and `node apps/web/smoke.mjs evaluations/local-week7.json` passed with Ollama stopped. The incident view showed HTTP 503 on payments and HTTP 502 on the callers. Browser checks covered mobile width, the highlighted payment span and log, authorization and the existing incident lifecycle. With ClickHouse stopped, the same investigation returned three tied scores of 60 from PostgreSQL with an explicit availability warning and no raw evidence links in the ranking.

### Week 8 verification

[Investigation reports](Architecture.md#week-8-investigation-reports) use the shared web image. Rebuild `web` and start `web`, `detector` and `reports` together. The optional [local model setup](README.md#generate-an-investigation-report) uses a separate `ai` profile. Existing incident managers can queue and regenerate reports. Members can read the latest saved report.

- `node --test apps/web/*.test.mjs` passed 26 tests. Cases include untrusted service and log text, missing evidence, tied rankings, disabled inference, unreachable and timed-out requests, malformed output, invented measurements and invalid references.
- The production build and `node apps/web/smoke.mjs evaluations/local-week7.json` passed with fallback and with real local Qwen2.5 1.5B inference. The browser test uses a temporary project to check report generation, persistence, mobile width, stale version rejection, read-only access and cross-project denial. The final run used the optional Compose Ollama service with the model in its named volume.
- On the Week 7 development cascade, an early prompt confused rank points with error percentages. Scores and other services were removed from the prompt. The revised worker cited payments' 100% error rate, HTTP 503 span and linked log (M1, T1, L1). This is a development check. Citation validation cannot establish causation. An initial Windows cold start exceeded 30 seconds. A single cold model request from the final Compose worker took 7.6 seconds excluding queue and evidence retrieval. The end-to-end target still needs benchmarking.

### Week 9 checkpoint, 26 December 2026

See the [frozen evaluation protocol](Architecture.md#week-9-evaluation-protocol). No production detector, correlation, ranking or model changes were made. Windows i7-12700H, 20 logical processors, about 15.6 GiB host RAM and 7.57 GiB Docker RAM. The demo uses unsampled traces and periodic cumulative RED metrics.

- [Two parallel waves](evaluations/week9.json) missed all six faults. No false positives across ten controls. Recall and F1 were zero. Precision, median detection time and AI validity were unavailable because there were no predictions. Each fault had zero live candidates. Top one was 0/6 for both methods, top three had no eligible cases, and all six mechanisms were undetermined. Each wave ran four three-service chains. The surge arm completed 260 healthy requests. Crash arms completed 28 and 27 requests due to blocking calls.
- HTTP 429 export errors and hundreds of outstanding JetStream messages were observed. After drainage, the read-only replay found matching signals on all six fault chains. With known chain grouping, graph localization succeeded on 4/6 and severity alone on 0/6. Both crashes left only gateway in the candidate set. Replay is diagnostic and does not replace the online results. The host and container clocks differed by seconds. The event field seen records first observation of the incident, shared by later events.
- [Separate single-chain check](evaluations/week9-serial.json) after drainage detected a payment cascade in 28.064 s by host polling. Payments ranked first of three, ahead of orders and gateway. Severity alone ranked gateway first. Mechanism undetermined. The queued report took 28.903 s cold and 6.249 s on a separate warm repeat. All three references matched the metric, HTTP 503 span and log on each call. The repeat is excluded from the primary counts.
- Authenticated 15-minute pages before bulk ingestion, 30 serial samples per page after one warmup, nearest-rank p95 including local HTTP and server rendering. Dashboard 270.1 ms, log search for checkout failed 64.7 ms. [OTLP/HTTP JSON logs](evaluations/week9-ingestion.json) used 500 records per batch and up to four concurrent requests. Accepted 150,000 in 30 s and 50,000 in 5 s. All records were observed by 30.547 s and 5.646 s respectively. Freshness p95 was 239 ms for 20 single-log probes at one per second. This workload does not establish mixed-signal capacity.
- Passed 26 web tests, three offline scoring tests, Go unit tests, live gRPC queue inspection, demo smoke, broker recovery, incident replay and the Week 7 browser regression with local AI and project isolation. A disposable JetStream test verified redaction in both streams and worker diagnostics after five simulated HTTP 400 inserts. Recovery checked stored payloads, logs and existing report snapshots. A single unique marker traced through every boundary including AI still needs verification.

To reproduce from the repository root, build the demo image and start the demo and ai profiles per README. Run the following with Python 3.10+ on an isolated local stack. Use new ignored capture names each time. The driver creates temporary chains on loopback ports 18080–18083 and removes them afterward. It deliberately kills only its own orders container. The benchmark adds 200,020 synthetic log rows to demo. Wait for the queue to drain before a single-chain check.

```sh
python demo/evaluate.py evaluations/local-a.json
python demo/evaluate.py evaluations/local-b.json
python demo/score.py evaluations/local-score.json evaluations/local-a.json evaluations/local-b.json
python demo/evaluate.py evaluations/local-single.json --only cascade
python demo/score.py evaluations/local-single-score.json evaluations/local-single.json
python demo/benchmark.py
python demo/test_score.py
```

For the dead-letter test use a disposable, empty NATS JetStream server with no external network. Run the Go build stage with the same network namespace and ISOLATED_NATS=1. The test uses localhost and rejects a nonempty server.

## Constraints and evaluation context

- The planning assumption is 8-10 weeks for one developer. Implement P0 first. P1 follows a stable MVP and P2 is optional for submission.
- Mandatory software and service cost is zero. Initial downloads may use internet. Normal operation should work locally on Linux or WSL2. Only the scoped Week 9 workloads above have been measured.
- The MVP demonstration requires at least three instrumented services and three reproducible fault scenarios, including a cascade. Keep independently recorded ground truth and healthy controls.
- Reuse the early cascade and control for development. Reserve separate runs for final evaluation.
- Score missed detections and absent target candidates as localization misses. Report top-3 only when more than three candidates compete. Assess failure mechanism separately. Publish actual results even when targets are missed.

## Next work

1. Resume Week 9 by investigating backlog, metric export rejection, clock skew and the five-second detection grace period. Measure delivery lag before choosing a fix. Preserve the original results and use new labels for any retest.
2. Review the security checklist, including end-to-end marker coverage and key revocation. Complete independent human grounding review and document remaining limitations.
3. Reconcile the PRD checklist with evidence before Week 10. The user requested a graceful stop at this checkpoint.

## Keeping this handoff current

After a meaningful change, update this checkpoint with what exists, what was verified (including commands and outcomes), current blockers and the next actionable step. Link to the architectural decision when one changes. Keep planned features and unmeasured targets clearly identified so a returning agent can resume from observed project state.

## Git workflow

After each task that changes the repository, verify the work, commit the task's changes and push the commit to the configured upstream. Confirm that the remote branch contains the commit before reporting completion.

## Docker shutdown

At the end of every Sentinel task that uses Docker Desktop, run `docker compose --profile demo --profile ai down` from the repository root to preserve the project volumes, then run `docker desktop stop`. Verify Docker Desktop has stopped before reporting completion.
