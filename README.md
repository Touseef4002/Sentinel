# Sentinel

Sentinel traces a failed checkout across services, groups related anomalies into incidents and ranks the services worth investigating. Monitoring and ranking run locally. An optional Ollama worker explains the evidence.

[Watch the 41-second walkthrough](evaluations/sentinel.webm) · [Run the fault scenarios](#reproduce-the-fault-scenarios) · [Read the evaluation](Handoff.md#week-10-crash-localization)

## Local quickstart

Use Docker Engine with Linux containers and the Compose plugin. Run commands from the repository root. The first startup downloads the images.

1. On a fresh checkout, copy `.env.example` to `.env` with `cp .env.example .env` (Linux/WSL) or `Copy-Item .env.example .env` (PowerShell).
2. Set each password in `.env` to a different random value. Use the existing file on subsequent starts. PostgreSQL initializes its password on first startup, so keep that value with the volume.
3. Run `python scripts/init_ingestion.py` to provision ingestion and dashboard reader credentials. Run it again when upgrading an existing checkout. It preserves existing keys. Use Python 3 on the host.
4. Validate, build and start the services.

```sh
docker compose config --quiet
docker compose build ingress web
docker compose up -d --wait
docker compose ps
```

Check readiness for both databases, JetStream and ingress, and that the storage, detector and reports workers are running. The detector and reports workers share the web image. The containers communicate on the project network. To open a database shell from the host, use `docker compose exec postgres psql -U sentinel -d sentinel` or `docker compose exec clickhouse clickhouse-client --user sentinel --ask-password --database sentinel`.

Use `docker compose logs --tail=50 SERVICE` to inspect startup errors, substituting the service name. Use `docker compose down` to stop the stack and keep its named volumes.

## Run the checkout demo

With the same local credentials, build the shared image and start the demo profile. The smoke test uses Python 3 on the host (use `python3` on Linux if needed).

```sh
docker compose build gateway
docker compose --profile demo up -d --wait
python demo/smoke.py
```

The test calls `GET http://127.0.0.1:8080/checkout` and checks that its trace contains five linked OpenTelemetry spans across gateway, orders and payments. The test reads ClickHouse, verifies each server span has a linked log, and checks for fresh request counts and latency histograms. The gateway binds to loopback. Orders and payments stay inside the demo network.

Run `python demo/recovery.py` on the local stack to test invalid credentials, forged project attributes, redaction, broker outage, restart and replay. It briefly stops storage and NATS, then restores them.

Finish with `docker compose --profile demo --profile ai down` to stop the stack and retain database volumes. On Docker Desktop, close it with `docker desktop stop`.

## Investigate a checkout

Open [Sentinel on localhost](http://127.0.0.1:3000), create an account, then run `python scripts/grant_project.py your-email@example.org demo` as the local operator. Refresh the workspace. New accounts start with zero project memberships.

With the demo running, `python demo/capture.py evaluations/local-week4.json` records three healthy checkouts followed by three with a payment rejection. It restores normal payments and saves independently timed labels, trace IDs, spans and observed metrics. The committed development sample is [evaluations/week3.json](evaluations/week3.json). Live explorers use ClickHouse's seven-day retention.

In **Overview**, select the 15-minute window and apply the filter. Each checkout contributes three service requests. **Services** shows request rates, 5xx codes, health and latency percentile bounds. Look for 503 responses from payments and 502 responses from orders and gateway. Select **orders** to open **Service map** and follow gateway → orders → payments. The selected service links to its performance, logs and traces.

In **Log explorer**, select Error severity, search for **checkout failed**, and open a trace ID. The waterfall shows the payment failure and both affected callers. **Related logs** opens the records for that trace.

Run `node --test apps/web/red.test.mjs` with Node 22+ to check the recorded cascade and metric calculations offline. To repeat the browser acceptance test, install Edge or Chromium, run `npm ci --prefix apps/web`, then run `node apps/web/smoke.mjs evaluations/local-week4.json` after the capture. Set BROWSER_PATH to a Chromium executable if Edge is unavailable. The test creates two temporary accounts and removes them on exit.

## Verify anomaly detection

With the demo running and no other checkout traffic, allow about three minutes for the sustained test. Use the same Node and browser setup as above.

```sh
node --test apps/web/*.test.mjs
python demo/capture.py evaluations/local-week5.json --sustained
node apps/web/smoke.mjs evaluations/local-week5.json
```

The driver sends 65 healthy checkouts, then 65 with an injected payment rejection. It checks PostgreSQL for a quiet control and one error-rate anomaly per affected service. The short week 3 capture cannot meet the three-window persistence rule.

Open **Anomalies**, select the demo project and refresh. Compare the observed error rate with the prior average and select a service to inspect its traces. Each timestamp is the end of the confirming window. The detector waits five more seconds for telemetry before evaluation. After the test, unchanged counters can generate a separate traffic drop because the request driver stopped. Missing counter exports yield Unknown health. See [detector rules and limitations](Architecture.md#week-5-anomaly-detection).

## Investigate and manage incidents

Rebuild `web` and start `web`, `detector` and `reports` when upgrading. The database initializer preserves existing memberships as read-only. A local operator can grant lifecycle actions and report generation to a registered account with `python scripts/grant_project.py your-email@example.org demo --manage-incidents`. Refresh after the grant.

Open **Incidents** for active and recently resolved investigations, or **Alerts** for critical notifications. Select an incident to review affected services and its timeline. Follow a dependency link to the observed trace, or open the service logs. **Acknowledge** starts an investigation. **Identify** and **Monitor** advance it. You can also resolve an active incident directly, close a resolved one, or reopen it. Refresh to see new alerts.

To verify correlation on the isolated demo, use the sustained capture above. Before changing the demo incident, run `python demo/incident_replay.py evaluations/local-week5.json`. It resends the five spans of a failed checkout and verifies that one incident, one timeline entry and one alert remain. Use a fresh run after a quiet interval of at least five minutes to avoid grouping a recurrence with an earlier incident. The sustained browser test also exercises lifecycle permissions and replay in a temporary project, then removes the test records.

## Inspect root cause candidates

Open a performance incident from **Alerts** or **Incidents**. Expand a service under **Root cause candidates** to see how anomaly severity, timing, caller impact and supporting evidence contributed to its score. Follow a failed span or error log to inspect the highlighted record. The ranking works with Ollama stopped.

In the sustained checkout demo, look for payments ahead of orders and gateway. All three can show the same error rate. A trace through payments shows both affected callers upstream. The score helps prioritize investigation. It does not prove the failure mechanism.

Run `node --test apps/web/ranking.test.mjs` to compare the committed week 3 fault and control offline. The short fault exercises ranking in isolation. Use the sustained capture and browser test above for the full detection and investigation path. See [ranking rules and evidence limits](Architecture.md#week-7-deterministic-root-cause-analysis).

## Generate an investigation report

On an incident, select **Generate report**. The report is queued and saved for project members. With the default stack, the worker returns a deterministic summary and explains why AI was unavailable. To explicitly skip inference, set `SENTINEL_AI=off` in `.env` and run `docker compose up -d reports`. Remove that setting and repeat the command to re-enable inference.

For local AI, start the optional service and download [Qwen2.5 1.5B](https://ollama.com/library/qwen2.5:1.5b) once into the Ollama volume.

```sh
docker compose --profile ai up -d ollama
docker compose exec ollama ollama pull qwen2.5:1.5b
```

Choose **Regenerate report** to use the latest evidence. Check the cited service, metric, span or log before acting on a hypothesis. Suggestions are read-only. Requests time out after 45 seconds of inference and fall back automatically. See [report safeguards](Architecture.md#week-8-investigation-reports).

Run `node --test apps/web/report.test.mjs` offline. For the sustained browser test above, set `EXPECT_REPORT=local` with the model loaded or `EXPECT_REPORT=fallback` with Ollama stopped to assert a specific result. Shut down all profiles with `docker compose --profile demo --profile ai down` to keep data and weights.

## Review an investigation report

Open an incident and compare the explanation with its cited metric, span or log. Incident managers can select **Review explanation**, enter a note and choose **Confirm report** or **Reject report**. Name the specific claims the evidence supports or contradicts. Explain any jump from an observed symptom to a proposed cause. Keep credentials and raw sensitive values out of the note.

Project members can read the review and earlier verdicts in **Timeline**. A new review keeps the previous one in the timeline. Regenerating a report starts a fresh review. If the incident or report changes before you submit, refresh and check the new evidence. Feedback leaves the incident status and ranking unchanged.

For the independent benchmark review, use a copy of the [review worksheet](evaluations/grounding-review.csv). It pairs all ten published local AI explanations from the Week 9 retest and Week 10 with their cited observations. The two deterministic fallbacks are excluded. Each run ID combines the evaluation filename stem and run suffix. Record supported claims, unsupported claims, whether the explanation distinguishes symptoms from causes, a verdict (supported, partially supported or unsupported), reviewer and date. Use “none” for an empty claim list. Leave unreviewed rows blank.

## Export a Markdown postmortem

Open an incident and expand **Edit and export postmortem** under **Investigation report**. Any project member can edit the local draft, even before a report exists or while Ollama is offline. Check the UTC timeline and signal measurements, describe customer impact, record the verified fix and assign preventive actions. Select **Download Markdown** to save `sentinel-incident-<id>.md`.

The draft includes the current ranking and identifies uncertainty. A matching report shows its source and review state. Rejected explanations and explanations from a different signal window or leading service are omitted. The draft excludes reviewer notes, email fields and raw log bodies. Check service names, evidence IDs and your edits before sharing the file.

Edits stay in this tab. Download before navigating away. If a new report arrives during editing, the existing draft stays intact. **Reset draft** replaces edits with the current incident data after confirmation. To pick up incident or review changes made elsewhere, save your draft and refresh the page.

## Send telemetry

Point an OTLP SDK at `http://127.0.0.1:4318` for HTTP/protobuf or `127.0.0.1:4317` for plaintext local gRPC. Set the exporter header `Authorization: Bearer <ingestion key>`. For HTTP JSON or protobuf send POST requests to `/v1/logs`, `/v1/metrics` or `/v1/traces`.

For additional local projects, generate independent random keys of at least 32 bytes and add their lowercase SHA-256 hex digests to the PROJECT_KEYS JSON object in .env, with the project name as the value. Remove a digest to revoke a key. Apply registry or REDACT_KEYS changes with `docker compose up -d --force-recreate ingress`. Keep plaintext keys private. Inspect accepted records through the ClickHouse `sentinel.telemetry` view and filter by project.

## Reproduce the fault scenarios

After the [quickstart](#local-quickstart), use an isolated local checkout with Git, Python 3.10+ and free loopback ports 18080–18083. Rebuild the shared images after changing code. The [local model](#generate-an-investigation-report) is optional. Leave it stopped to demonstrate fallback, or start it and pull the model before scoring to evaluate AI citations.

```sh
docker compose build gateway web
docker compose --profile demo up -d --wait
python demo/smoke.py
python demo/evaluate.py evaluations/local-a.json
python demo/evaluate.py evaluations/local-b.json
python demo/score.py evaluations/local-score.json evaluations/local-a.json evaluations/local-b.json
```

Allow about three minutes per wave plus scoring time. Choose unused capture filenames each time. Each wave creates four temporary checkout chains, records 70 seconds of healthy traffic and runs 65 seconds of treatment. The driver removes its containers on exit. Only the crash chain's temporary orders container is killed. The scoring script creates a temporary manager account, requests reports through the web app, measures page latency and removes the account. Demo telemetry, incidents and reports remain available for inspection.

| Scenario | What to inspect in the demo project |
|---|---|
| Payment rejection | Open the performance incident. Follow the payment HTTP 503 span to see both callers in the waterfall. |
| Orders delay | A 650 ms pause affects orders and gateway. Compare the latency evidence and caller impact. |
| Orders unavailable | Open the gateway error incident. Follow **Failed client connection** to the outgoing gateway span. Orders cannot emit a server span while stopped. Check DNS and the network before concluding the process crashed. |
| Healthy surge | Four times the request rate should leave the chain free of degradation incidents. |

Match each run's `suffix` and `events[].incident_id` in the capture to **Incidents**. For a shorter demonstration, run `python demo/evaluate.py evaluations/local-crash.json --only crash` and open that incident. Use a manager account to generate a report with Ollama stopped. The deterministic fallback links to the same client evidence. Keep single-chain runs separate from the benchmark.

The score file includes labels, detected incidents, additional incidents, candidate counts, rankings and report evidence. A citation match checks identity. A reviewer still needs to compare each claim against its cited facts. See the [evaluation rules](Architecture.md#week-9-evaluation-protocol) and [limits of connection evidence](Architecture.md#week-10-unreachable-dependencies).

Finish with `docker compose --profile demo --profile ai down` to keep the volumes, then `docker desktop stop` on Docker Desktop.

## Reproduce the Week 9 checks

Use only an isolated local demo. Rebuild the shared receiver and worker image with `docker compose build ingress`, then start both with `docker compose up -d --wait ingress storage`. The [evaluation instructions](Handoff.md#week-9-checkpoint-26-december-2026) cover the fault waves, replay and scoring. Keep each capture under a fresh `evaluations/local-*.json` name.

```sh
python demo/delivery.py
docker build --target build -t sentinel-tests:local apps/ingestion
python demo/privacy.py
python demo/test_score.py
```

The delivery check sends up to 1,680 one-record exports to the demo project. The privacy check uses Docker's default Sentinel project network, the running databases, the reports container and disposable receivers on random loopback ports. It tests key replacement without changing `.env`. A temporary JetStream instance isolates the forced rejection test. Synthetic telemetry follows ordinary retention. The offline scoring tests read committed results.

## Project documents

- [PRD.md](PRD.md) defines product scope and acceptance criteria.
- [Architecture.md](Architecture.md) records technical design and decisions.
- [Handoff.md](Handoff.md) tracks the current state, verified commands and next steps.
