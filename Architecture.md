# Sentinel architecture

This is the canonical technical design and architectural decision record for the final [product requirements](PRD.md). It describes the intended system. Implementation progress and verification evidence belong in [Handoff.md](Handoff.md).

## Architectural decisions

| Decision | Reason and consequence |
|---|---|
| Derive project identity at authenticated OTLP ingress and preserve it through queues, storage, queries and evidence retrieval. | Payload attributes are supplied by applications. Every subsequent operation needs a trusted project scope. |
| Apply configured redaction before any durable write or diagnostic output containing telemetry. | Collector queues, JetStream, retry and dead-letter paths, databases and AI bundles can all retain sensitive fields. |
| Return OTLP success only after a restart-safe handoff on the same disk. | The receiver waits for every JetStream file publish acknowledgement with sync_interval set to always. Queue exhaustion or broker failure returns a retryable error. |
| Deliver at least once and preserve stable identities across retries. | The telemetry view deduplicates by project, signal and record identity. Each anomaly links to one incident. A versioned timeline entry also serves as the critical alert so the two commit together. |
| Separate analytical telemetry in ClickHouse from transactional project and incident state in PostgreSQL. | Search and aggregation use time-oriented tables. Project authorization and incident lifecycle require consistent state across related records. |
| Model observed dependencies as caller to callee. | RCA can follow caller symptoms toward an affected dependency. Sampled or missing spans make the observed graph incomplete. |
| Keep detection, incident correlation and candidate ranking deterministic. Run local inference asynchronously against bounded evidence. | Evidence and candidate rankings remain available when the model is disabled, times out or produces invalid output. |
| Use Docker Compose locally and consolidate logical components where practical. | The MVP must fit a solo development schedule and operate offline after initial downloads, with zero mandatory service spend. |

## Local development stack

The first implemented component is [docker-compose.yml](docker-compose.yml). It pins the three infrastructure images, enables JetStream file storage, and keeps each service's data in its own named volume. Database credentials come from a Git-ignored local environment file. Compose mounts the PostgreSQL password as a service-scoped secret. The PostgreSQL image reads its file through POSTGRES_PASSWORD_FILE. All three infrastructure services stay on the Compose network with no published host ports. This keeps an unauthenticated NATS listener private to the development stack. Readiness checks cover PostgreSQL connections, a ClickHouse query and JetStream availability.

## Instrumented checkout demo

The optional Compose demo profile runs three processes from one Python image. Gateway calls orders, which calls payments. Each process sets its own OpenTelemetry service name. The gateway exposes checkout on loopback port 8080. Each inbound checkout hop creates a server span and each outbound call creates a client span. W3C trace context travels in HTTP headers. Health probes use a separate route.

The demo SDK batches traces and correlated logs over OTLP/HTTP and exports a request counter and latency histogram per service. Its key is mounted as a Compose secret. The demo network reaches the receiver and has no direct route to JetStream or either database.

## Week 2 ingestion contract

- One Go binary supplies the OTLP receiver and a separately restartable storage worker. The receiver uses the Collector pdata codecs directly for HTTP JSON/protobuf and gRPC. Keeping authentication, redaction and publish acknowledgement in one process avoids an additional Collector queue. Local endpoints bind to loopback.
- The local operator maps SHA-256 digests of high-entropy bearer keys to projects. Only the receiver gets the digest registry. Each queued row carries its authenticated project. Redaction replaces configured attribute values recursively in resources, scopes, records, nested key-value bodies and exemplars before queueing. Free-text bodies are outside the attribute matcher.
- Each request is limited to 4 MiB of decoded transport data, 10,000 records and 16 MiB of normalized payload. Up to eight exports enter processing concurrently. The [Week 9 admission rules](#week-9-delivery-changes-and-retest) bound the wait for a slot. The receiver validates and divides rows into batches of at most 768 KiB. Both streams use disk storage and reject new writes at 256 MiB. A retry following partial publication may redeliver earlier batches.
- The durable CLICKHOUSE consumer acknowledges each batch after ClickHouse accepts its insert with part and directory fsync enabled. Temporary storage failures are retried. After five deliveries with HTTP 400, the worker copies the redacted batch to the DEAD stream and waits for its publish acknowledgement before acknowledging the original. Broker monitoring on the internal network exposes pending stream messages.
- The physical table is telemetry_raw. Query the telemetry view, which uses FINAL to apply replacement immediately. Columns expose project, signal, service, trace/span IDs, event and receipt nanoseconds. Payload retains OTLP resource, scope and record metadata. Each metric point retains its histogram or counter and aggregation temporality. Raw records have a seven-day event-time TTL.
- Span identity uses trace and span IDs. Logs and metric points use a SHA-256 digest of their serialized redacted content, including resource and scope, independent of request batching. Identical same-time logs with identical metadata collapse. Changing attribute order or the redaction policy can change a content-derived ID. The sender must preserve timestamps across retries.

## Week 3 investigation workspace

Compose mounts the existing reader credential at `/run/secrets/web_reader_password` in the web and ClickHouse containers. Server-side requests read the file directly. At startup, ClickHouse derives the SHA-256 digest used by its reader account so the plaintext value stays out of the Compose service environment.

Next.js serves the local browser workspace on loopback port 3000. Its server-rendered pages share one project authorization and query path. The initial UI uses React, JavaScript and CSS. The web process handles the first read interface. The separate management API remains planned.

Registration stores bcrypt password hashes in PostgreSQL. Sign-in issues a random 12-hour token. PostgreSQL stores its digest and the browser receives an HTTP-only, same-site cookie. Local POST forms require a matching origin. Logout deletes the session. Project read membership requires a separate operator grant to a registered user. Ingestion keys authorize writes only.

Every explorer request checks the session and current membership before querying ClickHouse. Queries use the deduplicated telemetry view, an authorized project parameter, typed filters and a bounded event-time range. The reader has select grants on the view and its underlying table. Its read-only profile caps execution time and result size. Pagination seeks forward or backward from the boundary timestamp and record ID in pages of 30 rows and carries the window end time across pages. Direct trace links require membership and a matching trace in that project and time window.

Waterfalls use parent IDs, retain orphan spans, highlight OTLP errors and flag spans exceeding 500 ms. The local demo fault uses a temporary marker inside the payments container. A host-side driver records the fault window and pairs it with an equal-traffic healthy control.

## Week 4 service discovery and RED metrics

The Next.js server queries ClickHouse on demand for the authorized project and selected time window. This keeps discovery consistent with the explorers without a second service registry or background worker. The dashboard and service list share one calculation. The map retains all nodes when a service is selected so callers and dependencies remain visible.

- Discover named services from all three signals, excluding the ingestion placeholder `unknown`. Join a parent span ID to its child in the same trace and count cross-service matches from caller to callee. Missing parents, sampling and window boundaries can hide edges. The UI displays up to 500 services and 2,000 edges and warns at the limit. Native buttons and SVG support keyboard selection and navigation through cycles and isolated nodes.
- Use monotonic `http.server.requests` sums. Group by service, resource, scope, instrument, attributes and temporality. A 60-second lookback supplies cumulative baselines. Keep changes and the last observation of each cumulative series to bound idle exports. Subtract consecutive counts per series, restarting on a decrease or a new start time. Skip pre-existing totals with no baseline. Add delta samples directly when their interval falls inside the window.
- Divide observed increases by window seconds. Each server hop counts as a request. The activity chart assigns increases to the export timestamp. HTTP 5xx responses contribute errors, grouped by status code. Missing status labels on traffic make the error rate unknown.
- For explicit `http.server.duration` and `http.server.request.duration` histograms, normalize s, ms, us and ns to milliseconds and difference cumulative bucket counts. Pool distributions using shared boundaries, then report the bucket limits containing p50, p95 and p99. The demo uses subsecond boundaries. Original week 3 observations cannot resolve durations within the 0–5 second bucket.
- Initial display thresholds require at least three requests and counter data within 60 seconds of the window end. Critical means at least 20% errors or a p95 demonstrably above 1 second. Degraded starts at 5% or above 500 ms. Latency decisions require at least three samples and a fresh histogram. Healthy requires low errors and a p95 upper bound at or below 500 ms. Insufficient or ambiguous evidence yields Unknown. These rules describe the selected window. Baseline-driven traffic drops and incident persistence belong to detection.

## Week 5 anomaly detection

The Compose `detector` process runs independently of browser traffic. It shares the web image, read-only ClickHouse client and RED calculation so the dashboard and detector use the same OTLP series identities, reset handling, HTTP status codes and histogram bounds. This replaces the proposed separate Python implementation for the statistical detector and avoids another set of telemetry decoders. Both processes run the PostgreSQL schema initializer under an advisory lock.

The worker discovers projects with recent RED points and reads each project separately. It evaluates consecutive UTC-aligned 10-second event-time windows, excluding the start and including the end. It waits five seconds for ingestion and reads the preceding window for counter baselines. Unchanged exports are necessary evidence of zero traffic. A project with saved state can catch up at most six windows per poll. Late points after a committed window do not revise it. The reader's result cap still applies to each query.

For each project, service and metric, compute the prior mean, population standard deviation and EWMA (α = 0.2) over up to 30 accepted values. Compute z using the prior deviation plus 0.000001. Exclude abnormal observations from that metric's baseline. Relative checks need five prior observations. Gaps break persistence and more than 60 seconds without a usable observation expires that metric's baseline.

| Signal | Initial rule | Severity before capping at 1 |
|---|---|---|
| Error rate | At least three requests and 5% errors, or with the same volume a rise of at least two percentage points over EWMA and z > 3 | Error fraction divided by 0.2 |
| p95 latency | At least three requests and three duration samples. Lower bucket boundary at least 500 ms, or z > 3 and at least twice the EWMA and 50 ms above it | Lower boundary in ms divided by 1,000 |
| Traffic drop | Zero requests, or at most half the EWMA and z < −3 | Fraction of expected requests lost |
| Traffic surge | At least twice the EWMA and z > 3 | Relative increase divided by two |

Learn latency from upper bucket bounds up to 500 ms. For traffic, both prior mean and EWMA must be at least five requests per window. Require counter intervals spanning at least eight seconds from at or before the window start, with no reset, discontinuity or individual interval over eleven seconds. Missing traffic evidence cannot establish a drop. A qualifying drop degrades health immediately. A surge alone leaves health unchanged.

Three consecutive abnormal windows of the same kind emit one event. Continued deviation keeps the episode active. A new episode must also clear a 60-second cooldown per metric. A project advisory lock and a single PostgreSQL transaction commit the service checkpoints and anomaly evidence together. Replaying an evaluated window has no effect. Evidence stores onset, confirming window end, signal, observed value, prior statistics, z-score and severity. The score measures magnitude and is not a probability.

The project-scoped `/anomalies` view pages through these events and links each to the preceding 15 minutes of traces. Live dashboard, services and topology views use the latest detector health, with Unknown for missing evaluations. Historical queries use the week 4 window summary. PostgreSQL retains the latest state per service and anomaly history. Automatic anomaly expiry remains open.

## Week 6 incident correlation and alerts

The detector processes up to 30 pending project windows per poll, oldest first, within the seven-day telemetry horizon. An unassigned anomaly is the durable work item. The worker can recover after detection commits or after an interrupted correlation attempt. Surge anomalies stay visible in the explorer and never enter correlation.

- Within one project and confirmation window, connect anomalous services through observed parent and child spans in the same trace. For errors and latency require a failed or slower-than-50-ms child in the last 40 seconds. For drops, use the previous two minutes of observed links because no new calls may exist. Keep drops separate from performance failures. A query returns up to 2,000 directed edges. The incident timeline links to an example trace for each matched edge.
- Each connected group becomes an incident or updates a recent incident in its category. Prefer overlap on a service within five minutes, then a direct qualifying dependency within one minute. Otherwise keep simultaneous groups separate. These windows are initial heuristics. Sampling can split a cascade and overlapping faults on the same service can be grouped.
- Critical severity requires multiple affected services, an anomaly score of at least 0.8, or at least one minute from onset through additional evidence. A continuing single-service warning also escalates on six consecutive abnormal windows for its original detector episode. Severity retains the highest observed impact.
- Under the project advisory lock, recheck pending anomaly keys, lock candidate incidents and commit each window's incident changes, anomaly links and versioned timeline entries together. A replay finds no unassigned keys. A conditional update and timeline insert atomically promote a sustained warning once. Critical detections, escalations and automatic recurrences flag a timeline entry as an in-app alert, with a 60-second cooldown per incident. The notification center reads these flags directly. It needs no external delivery service.
- Project read grants remain read-only by default. The operator can add `manage_incidents` through the grant script. Same-origin POST requests to `/api/incidents` require a session, current management permission, incident ID, expected version and an allowed action. A row lock and version check protect against stale or repeated submissions. Record the actor and resulting state in the same transaction.
- Acknowledgement moves Detected to Investigating. Identify and Monitor advance the investigation. Managers can resolve any active incident, close a resolved one or reopen a resolved or closed one for investigation. New matching symptoms after resolution or closure return the incident to Detected. The workspace shows five recent incidents on Overview, 30 per list page and up to 100 recent signals and timeline entries per detail page. Status reflects the latest update. Raw trace and log links depend on ClickHouse retention.

## Week 7 deterministic root cause analysis

The incident detail request computes a ranking on the server after checking project membership. The PostgreSQL incident supplies the project, onset, last signal, linked anomalies and example traces. The browser cannot supply an alternative evidence window or trace set. The ranking is a read-only calculation with no model, queue or separate database snapshot. Late telemetry or retention can change it on refresh.

Use the last 15 minutes at most, ending at the last incident signal and starting no earlier than onset. Read up to 100 linked anomalies and 100 timeline entries. ClickHouse queries independently constrain project and event time. Choose at most 24 traces touching anomalous services, prioritizing timeline references, then errors. Retrieve up to 800 spans and 200 error logs from those traces. Return only the fields needed for scoring and navigation. Log text and arbitrary attributes stay out of the ranking. The normal explorers enforce membership again when a user follows an evidence link.

Start with services that have linked anomalies. Walk each qualifying span's parent IDs within its own trace. A downstream service can join the ranking without a metric anomaly if an affected service appears in its ancestry. Ignore unrelated branches and stop at a repeated or missing parent. A qualifying observation is a failed span, a span over 50 ms during a latency incident, or a span carrying a matching error log. Match logs by service, trace ID and span ID. Count each distinct affected caller once across the sample. For traffic drops, use the metric evidence alone because the earlier calls used for correlation may be healthy.

| Component | Maximum points | Calculation |
|---|---:|---|
| Anomaly severity | 35 | Highest linked detector score multiplied by 35 |
| Temporal precedence | 25 | Earliest onset earns 25. Subtract one sixth for each full 10 seconds of delay, down to zero. This tolerates small timing differences. |
| Dependency impact | 25 | Fraction of other affected services found among direct and indirect callers, multiplied by 25 |
| Supporting evidence | 15 | 7.5 for a failed or qualifying latency span and 7.5 for a linked error log |

Missing features contribute zero. Order by total, then service name for stability. Display up to 20 candidates, identify ties and warn about sampling, missing paths and unavailable evidence. When ClickHouse is unavailable or raw data has expired, the operator can still review stored metrics and update the incident. A score measures relative evidence, not probability. The mechanism remains undetermined. Deployment events have no ingestion source yet.

## Week 8 investigation reports

Incident managers can queue a report using the same origin, membership and version checks as lifecycle updates. This action leaves the incident version, timeline and alerts untouched. Project members can read the latest result. A composite foreign key and a partial unique index allow at most one pending job per incident. A null report marks pending work. Regeneration appends a row and preserves prior snapshots.

One Compose `reports` worker uses the existing Node.js image and ranking code so inference cannot stall detection. It locks one pending job with `FOR UPDATE SKIP LOCKED`, reads current evidence and saves the result in the same transaction. A crash releases the job for another attempt. The worker holds only the report row during inference. The UI polls while pending and flags a different last signal time. Snapshot links expire with raw retention. Automatic report pruning is pending.

- The server selects the first ranked service and up to one metric, span and linked log. Local snapshots map short IDs to the service and observations. Only fixed labels, short IDs and measurements reach Ollama. We omit rank scores because a development run misread them as error rates. Raw names, identifiers, free text, attributes, user input and credentials stay out of prompts.
- The optional `ai` profile runs Ollama without published ports. Cloud features are disabled. The worker sends a fixed model and [JSON schema](https://docs.ollama.com/capabilities/structured-outputs) to the internal chat endpoint with redirects disabled, no tools, a 2,048-token context, 256 output tokens and a 45-second timeout. Concurrency is one call per worker.
- Validate the explanation, unique citations, numeric claims against cited observations and the follow-up choice before saving. Require a citation for the leading candidate. The UI renders plain text and builds links from the server snapshot. The follow-up is selected from fixed investigation steps. A valid reference does not prove a claim. The UI labels generated explanations as hypotheses and the failure mechanism as unconfirmed.
- Tied leading scores, disabled or unavailable inference, timeouts, invalid responses and insufficient evidence produce deterministic reports with explicit reasons. The ranking is always independent of the model. No external inference or automatic remediation is implemented.

### Developer feedback on report explanations

FR-080 uses the existing versioned incident timeline. Every completed report returned by the incident page or polling API includes a decimal string `reportId` from its saved row. Regeneration creates another row without incrementing the incident version. A review therefore checks **both** the incident version and latest report ID under the same incident lock as report requests. A pending or superseded report cannot receive a review.

Managers submit a verdict and a required plain-text note of up to 500 characters. The server adds the exact saved explanation, report ID, authenticated reviewer and timestamp to the timeline. Each review increments the version while preserving status, alert state and the update time used to detect recurrence. Corrections append another event. The report panel shows the latest matching review among the 100 most recent events. Older records remain in PostgreSQL. Project members can read the notes, which stay out of model prompts and scoring.

### Editable Markdown postmortems

FR-090 builds the eight [required sections](PRD.md#510-alerts-and-postmortems) from the incident page's authorized data. All members who can read the incident can download a local copy. The browser creates a UTF-8 Markdown file using a Blob. Export adds no endpoint, database write or model call. Edits live in component state, scoped to the open incident. The browser warns about unsaved edits on unload where supported. An arriving report updates an untouched draft. A draft with edits keeps its original contents until the user resets it.

The [formatter](apps/web/lib/postmortem.mjs) lists the timeline in incident version order, records timestamps in UTC and uses the same metric descriptions as the model evidence. It preserves sampling, retention and truncation warnings. A tie produces no preferred service. Connection evidence identifies the caller that emitted the span. Customer impact, the verified fix and action ownership require operator input.

Only a completed explanation matching the last signal time and unique leading service can appear. Omit rejected explanations and omit the explanation when a full 100-event timeline may hide the verdict. Include only cited report facts. Keep reviewer notes, actor emails and raw telemetry payloads out of the template. Normalize imported text to one line and escape Markdown delimiters and HTML tags. The editor treats user edits as plain text and downloads them as written.

## Week 9 evaluation protocol

Freeze detection, correlation, ranking and reporting at `51fc448`. Run two fresh waves. Each has four isolated checkout chains with distinct service names, 70 seconds of healthy traffic at one checkout per second and 65 seconds of treatment. Inject payment rejection, a 650 ms orders delay or an orders process kill. The fourth chain receives a healthy fourfold surge. The host records labels, timing and HTTP results independently. Abort a wave on setup or response mismatch. Exclude development data and incomplete waves.

Score one binary degradation prediction per control or treatment window. A control incident is a false positive. Match the first incident with the expected confirming signal (errors, latency or errors respectively) on any service in the same chain after injection through the end of treatment. A wrong-kind incident alone counts as a false positive and a missed fault. Report extra incidents separately. Time to detection runs from injection command to first observed correlated incident, including polling delay. Also record confirming window ends. Report median over matches only.

Compare severity-only ranking (maximum linked anomaly score per service, then lexical service name) with the production graph ranker. Count absent candidates and missed incidents as misses. Top three requires more than three candidates. The target is the service where the fault was injected. Assess mechanism separately against the label. An unconfirmed symptom without a mechanism is undetermined. Check published model citations against independently retrieved observations. Human review remains separate.

The first two waves missed all six faults during observed export rejection and queue buildup. The diagnostic replay applies the frozen 10-second evaluation logic to already stored points and groups matching signals by the known chain. This bypasses online delivery and incident correlation. Keep replay and the subsequent single-chain check separate from the primary score. The [checkpoint](Handoff.md#week-9-checkpoint-26-december-2026) records the measured limits. No tuning was applied.

### Week 9 delivery changes and retest

The frozen detector evaluates each window once, five seconds after it closes. A record can be durable in JetStream and still arrive too late for that evaluation. The [small-export probe](demo/delivery.py) separates two failure modes. It sends one JSON log per HTTP request for 30 seconds per workload. Every two seconds it polls ClickHouse for first visibility using the receiver and database clocks on the same Docker VM. The reported p95 includes polling delay. The largest observed difference between accepted and visible counts is an estimate because HTTP completions and query results are sampled at different instants.

| Workload | [Before](evaluations/week9-before.json) | [After](evaluations/week9-after.json) |
|---|---|---|
| Eight requests every 250 ms | 960/960 accepted, 15,507 ms p95, peak gap 299 | 960/960 accepted, 2,080 ms p95, peak gap 24 |
| 24 synchronized requests per second | 233/720 accepted, 5,557 ms p95 | 704/720 accepted, 2,630 ms p95 |

- Keep eight active exports. Up to 32 additional authenticated HTTP or gRPC calls can wait 500 ms for a slot. HTTP bodies are read after admission. Excess calls receive HTTP 429 or gRPC Unavailable. Senders still need retries.
- Pull up to 16 JetStream messages with a 150 ms wait and combine their newline-delimited rows into one ClickHouse insert. The existing per-message limit bounds a combined insert to 12 MiB. This shares the cost of durable writes across small exports. Each original message still requires its own acknowledgement after success.
- Retry a combined HTTP 400 one message at a time to isolate invalid data. A healthy neighbor can be stored even if another message reaches the dead-letter threshold. Temporary failures retain the entire unacknowledged set for retry. Replays use the existing stable row identities.
- Repeat the original parallel protocol with new service names and the same detection, correlation, ranking, report and scoring rules. Keep the initial runs and the post-change retest separate. The detector still processes each window once. Late records can still be missed if the queue falls behind.

## Week 10 unreachable dependencies

The Week 9 crashes exposed a gap in [trace ancestry](#week-7-deterministic-root-cause-analysis). A stopped process cannot export a server span. The checkout client now records the destination in `peer.service`, HTTP error responses in `http.response.status_code` and transport errors in `error.type`. Neither the fault controls nor the evaluation labels enter the investigation.

1. Consider failed client spans with no HTTP response and a name resolution failure (`gaierror`) or refused connection (`ConnectionRefusedError`). Verify the caller and peer against a non-error client-to-server parent link in the same project during the two minutes before the analysis window. The extra lookup only runs for these attempts and returns up to 2,000 pairs.
2. Require a caller with a leading error-rate anomaly and at least two distinct failed traces. Every sampled failed server span from that caller must directly parent a qualifying attempt to the same verified peer in its own trace. Exclude attempts with a child span. Conflicting verified destinations or incomplete coverage prevent attribution. Preserve direct evidence when the peer already has its own observations.
3. Apply the existing weights. For an inferred peer, borrow severity and onset from the strongest qualifying caller, count distinct affected callers and credit one client span. Leave the peer metric and error log empty. The incident UI identifies the caller, sample size and borrowed signals. Reports cite the caller's trace and span, and only a fixed connection-failure description reaches the model.

This ranks an endpoint for investigation. A caller DNS problem, network failure and an unavailable service can produce the same observation. The mechanism stays undetermined. Missing peer attributes, different error encodings, a cold start or expired history can leave only the caller ranked. The rule changes neither detector thresholds nor incident grouping. Traffic drops may still open separate incidents.

## System architecture

```mermaid
flowchart TD
    A[Instrumented demo and user services] --> C[Authenticated Go OTLP receiver and publisher]
    C --> D[NATS JetStream]
    D --> E[Storage worker]
    H --> F[Project-scoped topology and RED queries]
    H --> G[Node.js detection worker]
    E --> H[(ClickHouse telemetry)]
    F --> N[Next.js dashboard]
    I[(PostgreSQL state)] --> N
    G --> I
    I --> G
    I --> J[Server-side candidate ranking]
    H --> J
    J --> N
    N -->|Queue report| I
    I --> K[Node.js report worker]
    J --> K
    K --> L[Optional local Ollama]
    L --> K
    K --> I
    H --> M[Go management API]
    I --> M
    M --> N
```

Logical components need not be separately deployed. For MVP, consolidate Go ingestion, storage, topology and API into a small number of processes. A future external Collector must propagate the sender credential to the authenticated receiver and preserve the documented acknowledgement boundary. Persist incident state and job outcomes; use durable consumers and bounded retry with dead-letter handling. AI investigation is asynchronous, with timeout and deterministic fallback.

## Technology stack and operating constraints

| Layer | Selected technology |
|---|---|
| UI | Next.js, React, JavaScript and CSS |
| Charts / topology | CSS bars, SVG connectors and native buttons |
| API / workers | Go ingestion and storage, Node.js detection, planned Go management API |
| Telemetry | OpenTelemetry SDKs and Collector, OTLP |
| Persistent messaging | NATS JetStream |
| Analytical storage | ClickHouse, self-hosted |
| Transactional storage | PostgreSQL |
| Analytics / RCA | Shared Node.js detection and ranking modules |
| AI service | Node.js report worker, optional private Ollama service |
| Internal RPC | gRPC/Protobuf where justified; HTTP acceptable for MVP |
| Live UI | SSE |
| Deployment | Docker Engine, Docker Compose, Linux or WSL2 |
| Testing | Go test, Pytest, Testcontainers, Playwright, k6, Toxiproxy |
| Optional | Prometheus, Grafana OSS, pgvector, Kubernetes (kind), eBPF/OBI, MCP |

**Mandatory cost: ₹0.** No paid API keys, hosted database, cloud server, subscription, credit card or purchased domain required. Use Docker Engine/Compose on Linux or WSL2 rather than depending on commercial desktop tooling. Default AI provider is local Ollama; the worker uses Qwen2.5 1.5B to limit CPU and memory demand. Model weights have their own licenses; do not assume all are OSI-open-source. Do not require external AI providers. Use local Git and local CI/test commands; public GitHub hosting and free CI allowances are optional. Initial downloads require internet; normal operation should be offline-capable after dependencies and weights are available.

Existing hardware, electricity and internet are not included in the ₹0 software/service budget. Suggested development machine: 16 GB RAM, 4–8 CPU cores and 30–60 GB free storage; 8 GB may work with reduced retention, fewer services and on-demand AI. GPU is optional. These are planning estimates, not verified requirements.

## Data model and retention

### PostgreSQL logical entities

| Entity | Key fields |
|---|---|
| users | id, email, password_hash, created_at |
| projects | id, owner_id, name, environment |
| project_members | project, user_id, manage_incidents |
| api_keys | id, project_id, key_hash, expires_at, revoked_at |
| services | id, project_id, name, last_seen |
| service_dependencies | project_id, source_id, target_id, last_seen |
| detector_state | project, service, end_ms, state (JSONB) |
| anomalies | project, end_ms, service, kind (composite key), evidence (JSONB), incident_id |
| incidents | project, id, category, services, severity, status, version, start_ms, last_ms, updated_ms, alert_ms |
| incident_events | project, incident_id, version, at_ms, action, actor_id, details, alert |
| root_cause_candidates (planned snapshots) | incident_id, service_id, score, features |
| ai_reports | id, project, incident_id, requested_at, report (JSONB with model, prompt version and evidence snapshot) |
| incident_evidence | incident_id, signal_type, reference_id |
| alert_rules (planned) | project_id, condition |
| audit_logs | project_id, user_id, action, timestamp |

Enforce project-scoped foreign keys or equivalent authorization invariants; unique identities for services and deduplicated events. Preserve report evidence snapshots with redaction or mark expired raw references clearly after retention.

### ClickHouse logical tables

- `otel_logs`: structured logs.
- `otel_traces`: distributed spans.
- `otel_metrics_*`: metric-type-specific samples/histograms.
- `service_metrics_1m`: aggregated service RED metrics.
- `dependency_metrics_1m`: observed dependency performance.
- `deployment_events`: application changes.

Include project identity, event time, ingestion time and stable signal identifiers. Use time partitions, query-oriented sorting keys and TTL. Default raw retention seven days; aggregates 30 days. For low-memory machines reduce retention to hours or days. Week 2 stores all three signals in the shared telemetry view described above. The signal-specific tables and aggregate tables here describe the target schema.

## API contract

The planned management API uses `/api/v1/projects/{projectId}` as its project base. The implemented Next.js routes starting with `/api/` below use absolute paths. Authenticate and authorize each project-scoped request and use bounded pagination, validated filters and consistent errors.

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/v1/auth/register` | Register |
| POST | `/api/v1/auth/login` | Login |
| GET/POST | `/api/v1/projects` | List/create projects |
| POST | `/api-keys` | Issue ingestion key |
| DELETE | `/api-keys/{id}` | Revoke key |
| GET | `/services` | Discovered services |
| GET | `/services/{id}/metrics` | Service metrics |
| GET | `/topology` | Service graph |
| GET | `/logs` | Log search |
| GET | `/traces` | Trace search |
| GET | `/traces/{id}` | Trace detail |
| GET | `/anomalies` | Anomaly list |
| GET | `/incidents` | Incident list |
| GET/PATCH | `/incidents/{id}` | Detail/update status |
| POST | `/api/incidents` | Analyze action with project, id and version queues a report (202 Accepted) |
| GET | `/incidents/{id}/evidence` | Evidence |
| GET | `/api/report?project=…&id=…` | Latest report or pending status for project members |
| POST | `/api/incidents` | Confirm report or Reject report action with project, id, version, reportId and note. Redirects to the reviewed incident on success. Stale submissions return 409. |
| GET | `/events/stream` | SSE updates (P1) |

OTLP/HTTP endpoints: `POST /v1/logs`, `/v1/metrics`, `/v1/traces`; standard OTLP/gRPC on 4317. HTTP on 4318. These are separate from management API routes.

## Open design decisions

- Record the actual development machine and set workload, concurrency, queue, payload and storage limits. Benchmark against that profile.
- Define migrations for project management and telemetry aggregates.
- Set anomaly retention alongside incident evidence retention. Benchmark the raw 10-second reads before introducing pre-aggregation.
- Pin compatible dependency versions and select a local model after checking license, memory use and inference latency on the target machine.

When a design choice is settled, record the decision, its rationale and consequences here, update the affected design section, and remove the resolved question. When replacing a decision, retain its rationale and identify its successor.
