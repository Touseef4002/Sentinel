# Sentinel handoff

## Resume here

Sentinel is a solo final-year IT project for developers and SREs investigating failures in distributed services. Its core demonstration follows a fault from authenticated OpenTelemetry ingestion through anomaly detection, incident correlation and evidence-backed service ranking. A local LLM can explain the findings. Core monitoring and RCA must work with Ollama stopped.

Read [PRD.md](PRD.md) for release scope, requirement IDs, the roadmap and the MVP acceptance checklist. Read [Architecture.md](Architecture.md) for the system diagram, stack, data model, API contracts, accepted decisions and unresolved design choices.

## Current checkpoint

[FR-090 Markdown export](Architecture.md#editable-markdown-postmortems) is available to project members in the investigation report panel. Rebuild and restart the web service to pick up the editor. Follow the [export walkthrough](README.md#export-a-markdown-postmortem). Drafts are local to the page and have no server-side history. Save edits before leaving. No data migration is needed.

The production build, 32 web tests and six scoring tests passed. Ran `node apps/web/smoke.mjs evaluations/local-review.json` against the earlier sustained capture with both local AI and fallback. Verified project boundaries, reader access, payment HTTP 503 evidence, verdict handling, draft preservation during regeneration, reset, mobile width and a byte-for-byte UTF-8 download check. Use a fresh sustained capture after retention expires. The [offline tests](apps/web/postmortem.test.mjs) also cover ties, expired evidence, pending reports and untrusted Markdown input.

[FR-080 report review](Architecture.md#developer-feedback-on-report-explanations) lets incident managers confirm or reject the latest saved explanation. Rebuild the web image, then start the web and report services. Existing report rows work without a migration. The verdict and note belong to the reviewed snapshot and remain in the incident timeline after regeneration. Reviews do not train the model or change the incident's status.

The production build, 28 web tests and six scoring tests passed. A fresh sustained capture (`python demo/capture.py evaluations/local-review.json --sustained`) produced no control anomalies and one error anomaly per service. Ran `node apps/web/smoke.mjs evaluations/local-review.json` with both `EXPECT_REPORT=local` and `EXPECT_REPORT=fallback` after stopping Ollama for the second run. Both passes verified confirmation, rejection, plain-text rendering, read-only permissions, invalid notes, stale versions, regeneration, preserved alert count and lifecycle actions in a disposable project. All Sentinel containers were removed. An unrelated Syncspace database was still running on Docker Desktop.

Start with the [Week 10 results](#week-10-crash-localization), [recorded walkthrough](evaluations/sentinel.webm) and [reproduction steps](README.md#reproduce-the-fault-scenarios). Week 9 retains the initial evaluation and the separate delivery retest. The [quickstart](README.md#local-quickstart) provisions a local project key. See [Architecture.md](Architecture.md#week-2-ingestion-contract) for the acknowledgement boundary, redaction policy, queue limits and record identity. Project keys are operator-managed.

Verified on the Windows Docker host (about 15.6 GiB RAM, 20 logical processors):

- Go unit tests cover nested configured redaction, project scoping and invalid span identity. A live gRPC test with storage paused rejected a missing key, then inspected the accepted redacted log directly in JetStream.
- `python demo/smoke.py` verified all five linked spans in ClickHouse, correlated logs for each service, and fresh counters and histograms from the authenticated HTTP/protobuf demo.
- `python demo/recovery.py` verified HTTP/JSON key rejection and a broker outage returning 503. An acknowledged batch stayed queued while storage was stopped, survived a forced broker process kill and restart and arrived with the credential-derived project and a redacted attribute. Replaying it produced one logical row.

The local Next.js workspace provides registration, login, project selection, time and service filters, log search and trace waterfalls. Run the credential initializer on existing checkouts. Each new account needs an explicit project membership from the operator.

Verified the production Compose build and the browser flow with two temporary accounts. A project member could find a failed checkout, inspect its five spans and return to its three logs. An unrelated account received 404 both for the original project URL and for the trace ID under its own project. The browser test also verified consecutive log pages, the return to the original page, mobile width and logout. The development capture in evaluations/week3.json contains three healthy HTTP 200s and three HTTP 502 cascades with payments as the independently injected origin, 30 spans and measured metric points.

The Week 9 benchmarks cover short local workloads. Operating-system crash testing is pending. The PostgreSQL and dashboard reader credentials use Compose secret mounts. Both reported GitGuardian matches contained variable substitutions. The current reader password was absent from reachable Git patches and rendered Compose configuration. ClickHouse accepted the mounted credential and rejected an empty password. The browser smoke test passed against a fresh demo capture, including project isolation. GitGuardian incident status remains unverified.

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

### Week 10 crash localization

[Unreachable dependency ranking](Architecture.md#week-10-unreachable-dependencies) checks repeated connection failures against an earlier observed dependency. Rebuild both the demo and web images. A separate development crash showed 13 failed gateway traces pointing to orders. The [walkthrough](evaluations/sentinel.webm) shows a development payment cascade and this crash, including the fallback generated with Ollama stopped. Neither development incident contributed to the score.

The [Week 10 evaluation](evaluations/week10.json) used commit `68722aa` and [two fresh waves](README.md#reproduce-the-fault-scenarios) with the Week 9 matching rules. The fault families were already known during development. This is a small regression benchmark on new trials. It cannot establish production accuracy.

| Measure | Observed result |
|---|---|
| Detection | 6/6 faults, 0/10 healthy windows with incidents. Window precision, recall and F1 were 1.0. |
| Additional incidents | Three traffic drops during the crashes, two on payments and one on gateway. These are separate from healthy-window false positives. |
| Time to detection | Median 39.735 s, range 37.392–80.209 s. The first crash was first seen at the final poll after traffic stopped. Its confirming window ended 63.004 s after injection. |
| Top-ranked service | Graph 6/6, severity alone 0/6. Both cascades had three candidates. Both delays and both crashes had two each. No trial qualified for top three. |
| Crash evidence | Orders ranked above gateway in both trials. The caller had 13 and 12 qualifying failed traces respectively. The mechanism remained undetermined in all six trials. |
| Reports | Four local AI reports with 10/10 matched citations. Both crash responses failed the reference or measurement check and produced deterministic fallbacks with one verified caller span each. Human grounding review remains open. |
| Local latency | First report 13.765 s. The other five took 4.469–7.180 s including both fallbacks. The dashboard and log search took 303.2 ms and 141.8 ms at p95 across 30 timed requests each. |

The host also ran browser checks and another project's database during portions of the evaluation. Do not treat page latencies as a controlled before-and-after comparison. The production build, healthy checkout smoke test, 28 web tests, offline scoring tests and browser regression with local AI passed. Browser checks covered permissions, saved evidence, incident lifecycle, the cascade waterfall and navigation from the inferred dependency to the caller span.

### Week 9 delivery retest, 26 December 2026

[Delivery changes](Architecture.md#week-9-delivery-changes-and-retest) address two different bottlenecks. The original receiver rejected most synchronized exports immediately, and single-message inserts fell behind smaller staggered requests. The same two probes now show 2.080 s and 2.630 s first-visibility p95 with a two-second sampling interval. All 1,664 accepted records arrived. The synchronized case returned 16 HTTP 429s out of 720 requests. Keep retries enabled. For new deployments rebuild ingress and restart both ingress and storage.

- [Retest](evaluations/week9-retest.json) uses new chains and labels and the original matching rules. Six of six injected faults produced a matching incident. No incidents in ten healthy windows. Window precision, recall and F1 were 1.0. The two orders crashes also caused two additional payments traffic-drop incidents, reported separately under the predefined scoring rule. Median detection was 38.302 s, range 36.146–50.749 s. All times use host injection to first poll observation. During one wave Docker time ran about 5.6–6.1 s ahead of the host. Avoid mixing container window ends with host timestamps for latency.
- The graph ranked the injected origin first on 4/6 faults (66.7%, below the 80% goal). Severity alone scored 0/6. Each payment cascade had three candidates, each latency case had two, and each crash had only gateway. No case qualified for top three. Mechanism remained undetermined on all six. The stopped orders process emitted no failed server span.
- All six local reports published. The first took 15.656 s and the remaining five took 5.014–6.656 s including queuing and polling. All 16 references matched the independently retrieved observations. Automated matching cannot establish semantic support. Each report's explanation, cited IDs and facts are in the retest JSON for human review. Dashboard p95 was 181.0 ms and log search p95 was 73.3 ms on the same query protocol as before.
- The privacy test replaced the digest registry on disposable receivers, rejected the revoked key and accepted its replacement. A unique marker was redacted from the stored log, scoped evidence, outgoing Ollama request, saved report and diagnostics. The isolated rejection test used the same marker, examined both JetStream streams and worker logs, and verified that a neighboring healthy message survived. No permanent project key was added.
- Regression checks passed after the delivery changes. These included the Go ingestion tests, 26 web tests, four scoring tests, live gRPC inspection with storage paused, broker recovery, incident replay and the browser smoke test with local reports.
- Keep the original failed waves below. The six-fault retest used the same fault families after diagnosing the initial failures. It cannot establish production accuracy or generalization.

### Week 9 checkpoint, 26 December 2026

See the [frozen evaluation protocol](Architecture.md#week-9-evaluation-protocol). No production detector, correlation, ranking or model changes were made. Windows i7-12700H, 20 logical processors, about 15.6 GiB host RAM and 7.57 GiB Docker RAM. The demo uses unsampled traces and periodic cumulative RED metrics.

- [Two parallel waves](evaluations/week9.json) missed all six faults. No false positives across ten controls. Recall and F1 were zero. Precision, median detection time and AI validity were unavailable because there were no predictions. Each fault had zero live candidates. Top one was 0/6 for both methods, top three had no eligible cases, and all six mechanisms were undetermined. Each wave ran four three-service chains. The surge arm completed 260 healthy requests. Crash arms completed 28 and 27 requests due to blocking calls.
- HTTP 429 export errors and hundreds of outstanding JetStream messages were observed. After drainage, the read-only replay found matching signals on all six fault chains. With known chain grouping, graph localization succeeded on 4/6 and severity alone on 0/6. Both crashes left only gateway in the candidate set. Replay is diagnostic and does not replace the online results. The host and container clocks differed by seconds. The event field seen records first observation of the incident, shared by later events.
- [Separate single-chain check](evaluations/week9-serial.json) after drainage detected a payment cascade in 28.064 s by host polling. Payments ranked first of three, ahead of orders and gateway. Severity alone ranked gateway first. Mechanism undetermined. The queued report took 28.903 s cold and 6.249 s on a separate warm repeat. All three references matched the metric, HTTP 503 span and log on each call. The repeat is excluded from the primary counts.
- Authenticated 15-minute pages before bulk ingestion, 30 serial samples per page after one warmup, nearest-rank p95 including local HTTP and server rendering. Dashboard 270.1 ms, log search for checkout failed 64.7 ms. [OTLP/HTTP JSON logs](evaluations/week9-ingestion.json) used 500 records per batch and up to four concurrent requests. Accepted 150,000 in 30 s and 50,000 in 5 s. All records were observed by 30.547 s and 5.646 s respectively. Freshness p95 was 239 ms for 20 single-log probes at one per second. This workload does not establish mixed-signal capacity.
- Passed 26 web tests, three offline scoring tests, Go unit tests, live gRPC queue inspection, demo smoke, broker recovery, incident replay and the Week 7 browser regression with local AI and project isolation. A disposable JetStream test verified redaction in both streams and worker diagnostics after five simulated HTTP 400 inserts. Recovery checked stored payloads, logs and existing report snapshots. The later delivery retest extends this coverage with one shared marker.

To reproduce from the repository root, build the demo image and start the demo and ai profiles per README. Run the following with Python 3.10+ on an isolated local stack. Use new ignored capture names each time. The driver creates temporary chains on loopback ports 18080–18083 and removes them afterward. It deliberately kills only its own orders container. The benchmark adds 200,020 synthetic log rows to demo. Wait for the queue to drain before a single-chain check.

```sh
python demo/delivery.py
python demo/evaluate.py evaluations/local-a.json
python demo/evaluate.py evaluations/local-b.json
python demo/score.py evaluations/local-score.json evaluations/local-a.json evaluations/local-b.json
python demo/evaluate.py evaluations/local-single.json --only cascade
python demo/score.py evaluations/local-single-score.json evaluations/local-single.json
python demo/benchmark.py
python demo/test_score.py
```

See the [privacy test commands](README.md#reproduce-the-week-9-checks). The test starts a disposable JetStream server without external networking and checks the retry path using simulated ClickHouse rejections. It requires an empty broker.

## Constraints and evaluation context

- The planning assumption is 8-10 weeks for one developer. Implement P0 first. P1 follows a stable MVP and P2 is optional for submission.
- Mandatory software and service cost is zero. Initial downloads may use internet. The measured workloads ran on Windows Docker Desktop with Linux containers. No sustained capacity or cross-host results are available.
- The MVP demonstration requires at least three instrumented services and three reproducible fault scenarios, including a cascade. Keep independently recorded ground truth and healthy controls.
- Reuse the early cascade and control for development. Reserve separate runs for final evaluation.
- Score missed detections and absent target candidates as localization misses. Report top-3 only when more than three candidates compete. Assess failure mechanism separately. Publish actual results even when targets are missed.

## Next work

1. Independent human review is outstanding. The [worksheet](evaluations/grounding-review.csv) contains all six Week 9 retest and four Week 10 local AI reports, with the exact cited facts and blank reviewer fields. Follow the [review instructions](README.md#review-an-investigation-report). Synthetic browser checks are excluded. Reference matching alone cannot establish semantic support.
2. Before generalizing, test caller DNS failures, network isolation, intermittent retries, simultaneous faults and missing history on new runs. Keep previous captures and results unchanged. The current connection rule cannot identify the failed component of a network path with certainty.
3. The demo uses local operator-managed credentials. Self-service project and key management, a host power-loss test and long-duration capacity measurements remain outside this verification. The project owner still needs to choose a distribution license before public reuse.

## Keeping this handoff current

After a meaningful change, update this checkpoint with what exists, what was verified (including commands and outcomes), current blockers and the next actionable step. Link to the architectural decision when one changes. Keep planned features and unmeasured targets clearly identified so a returning agent can resume from observed project state.

## Git workflow

After each task that changes the repository, verify the work, commit the task's changes and push the commit to the configured upstream. Confirm that the remote branch contains the commit before reporting completion.

## Docker shutdown

At the end of every Sentinel task that uses Docker Desktop, run `docker compose --profile demo --profile ai down` from the repository root to preserve the project volumes, then run `docker desktop stop`. Verify Docker Desktop has stopped before reporting completion.
