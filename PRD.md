# Sentinel — Product Requirements Document

> AI-powered distributed observability, incident detection and root cause analysis

| Attribute | Value |
|---|---|
| Version | 1.1 |
| Status | Final |
| Audience | Developers, SREs, DevOps engineers, project evaluators |
| Delivery | Self-hosted, local-first, open-source final-year IT project |
| Schedule | 8–10 weeks, solo developer planning assumption |
| Mandatory software/API/cloud budget | ₹0, assuming existing hardware and internet |

## 1. Executive summary

Sentinel collects logs, metrics and distributed traces from instrumented applications, discovers service dependencies, detects abnormal behavior, groups related anomalies into incidents and ranks probable root causes. A local large language model (LLM) turns verified evidence into readable investigation reports and remediation suggestions. The platform remains functional without AI.

Unlike a generic chatbot attached to dashboards, Sentinel uses deterministic detection, graph analysis and evidence retrieval before generating explanations. It is intended as a reproducible engineering project, not a production-certified replacement for enterprise monitoring systems.

## 2. Problem and objectives

Distributed applications produce fragmented telemetry; failures can propagate across dependencies, making manual diagnosis slow and alert-heavy. Sentinel should answer what failed, when, which services were affected, what likely caused the failure, what evidence supports the hypothesis and what a developer should investigate next.

### Goals

- Collect and query standardized telemetry in near real time.
- Automatically discover instrumented services and observed dependencies.
- Detect abnormal latency, error rates and traffic using explainable algorithms.
- Correlate related anomalies into actionable incidents.
- Rank probable causes and expose supporting and contradictory evidence.
- Generate grounded local AI reports and editable postmortems.
- Demonstrate effectiveness through reproducible fault injection and benchmarks.
- Require no paid API, cloud account, subscription, credit card or domain.

### Non-goals

Enterprise billing, production SLAs, universal language/cloud support, autonomous remediation, proprietary model training, custom telemetry protocols, guaranteed causal inference, and full feature parity with commercial observability products.

## 3. Users and journeys

| Persona | Need |
|---|---|
| Backend developer | Find failing requests and slow dependencies |
| SRE / DevOps engineer | Detect degradation and investigate incidents |
| Engineering lead | Review impact, incident history and postmortems |
| Student / researcher | Reproduce failures and compare detection/RCA methods |

Primary journey: create project → obtain ingestion key → instrument application with OpenTelemetry → inspect service graph and RED metrics → receive anomaly/incident → inspect evidence and ranked candidates → generate local AI report → acknowledge and resolve → export postmortem.

## 4. Scope and priorities

- **P0:** MVP release blocker; implement before P1.
- **P1:** Complete v1 enhancements, only after P0 is stable.
- **P2:** Optional stretch work; not required for final-year submission.

## 5. Functional requirements

### 5.1 Onboarding and project management

| ID | Requirement | Priority |
|---|---|---|
| FR-001 | Register/login using local authentication | P0 |
| FR-002 | Create and manage monitoring projects | P0 |
| FR-003 | Issue, revoke and hash project-scoped ingestion keys | P0 |
| FR-004 | Provide copyable OTLP configuration and demo integration | P0 |
| FR-005 | Register discovered services automatically | P0 |
| FR-006 | Separate development, staging and production environments | P1 |
| FR-007 | Role-based project access | P1 |
| FR-008 | Team invitations | P2 |

### 5.2 Telemetry ingestion

| ID | Requirement | Priority |
|---|---|---|
| FR-009 | Accept OTLP/gRPC on port 4317 | P0 |
| FR-010 | Accept OTLP/HTTP on port 4318 | P0 |
| FR-011 | Collect structured logs | P0 |
| FR-012 | Collect metrics (including supported histogram/counter types) | P0 |
| FR-013 | Collect distributed spans | P0 |
| FR-014 | Batch telemetry for efficient storage | P0 |
| FR-015 | Validate and normalize timestamps, identities and attributes | P0 |
| FR-016 | Link logs to trace/span identifiers when present | P0 |
| FR-017 | Configure retention and storage limits | P1 |
| FR-018 | Handle backpressure, retry and durable processing; expose dropped records | P0 |
| FR-019 | Redact configured sensitive attributes before the first durable write and AI submission | P0 |
| FR-020 | Optional eBPF-based instrumentation | P2 |

| Signal | Example attributes |
|---|---|
| Logs | Timestamp, service, severity, message, trace/span ID |
| Metrics | Request count, error count, latency histogram, CPU, memory |
| Traces | Trace/span/parent IDs, duration, status, service, attributes |
| Events | Deployments, restarts, configuration changes |

Project identity must derive from authenticated ingestion credentials, not untrusted payload fields. Use bounded queues and payload sizes. For every accepted record, sender-visible OTLP success requires a durable handoff that survives process and host restart on the same disk. The ingress must either wait for a JetStream persistence acknowledgement or first persist the redacted record and its authenticated project context in a restart-safe queue that owns retries until JetStream accepts it. When no durable handoff is possible, return a retryable failure. Preserve event identities across retries so replay has the same observable effect as one delivery. Preserve original event timestamps and track ingestion time separately.

### 5.3 Dashboard

| ID | Requirement | Priority |
|---|---|---|
| FR-021 | Display discovered services and health states | P0 |
| FR-022 | Display request rate | P0 |
| FR-023 | Display p50/p95/p99 latency where supported by telemetry | P0 |
| FR-024 | Display error rates | P0 |
| FR-025 | Display active/resolved incidents | P0 |
| FR-026 | Filter by project, service and time range | P0 |
| FR-027 | Live updates using SSE | P1 |
| FR-028 | Custom dashboard panels | P2 |

Use RED (Rate, Errors, Duration) metrics. Derive rates from counter deltas with reset handling; aggregate histogram distributions rather than averaging percentiles. Mark insufficient or stale telemetry as unknown, not healthy.

### 5.4 Log explorer

| ID | Requirement | Priority |
|---|---|---|
| FR-029 | Keyword search | P0 |
| FR-030 | Severity/service filters | P0 |
| FR-031 | Time filters and pagination | P0 |
| FR-032 | Inspect structured attributes | P0 |
| FR-033 | Navigate to associated trace | P0 |
| FR-034 | Live log streaming | P1 |
| FR-035 | Recurring error pattern grouping | P1 |
| FR-036 | Natural language search | P2 |

### 5.5 Trace explorer

| ID | Requirement | Priority |
|---|---|---|
| FR-037 | Search traces | P0 |
| FR-038 | Render waterfall timeline | P0 |
| FR-039 | Reconstruct parent-child spans; tolerate missing parents | P0 |
| FR-040 | Highlight failed/slow spans | P0 |
| FR-041 | Navigate to associated logs | P0 |
| FR-042 | Identify critical paths | P1 |
| FR-043 | Compare healthy/unhealthy traces | P1 |

### 5.6 Service topology

| ID | Requirement | Priority |
|---|---|---|
| FR-044 | Discover service nodes | P0 |
| FR-045 | Infer observed directed dependencies from cross-service spans | P0 |
| FR-046 | Render interactive dependency graph | P0 |
| FR-047 | Show healthy, degraded, critical and unknown states | P0 |
| FR-048 | Display dependency latency/error metrics | P1 |
| FR-049 | Highlight potential failure propagation | P1 |
| FR-050 | Historical graph changes | P2 |

Edges point from caller to callee. Missing or sampled telemetry can hide dependencies; the graph must not be presented as complete ground truth.

### 5.7 Anomaly detection

| ID | Requirement | Priority |
|---|---|---|
| FR-051 | Maintain rolling baselines per project/service/metric | P0 |
| FR-052 | Detect latency spikes | P0 |
| FR-053 | Detect error-rate increases | P0 |
| FR-054 | Detect traffic deviations | P0 |
| FR-055 | Calculate anomaly severity | P0 |
| FR-056 | Deduplicate repeated anomalies | P0 |
| FR-057 | Configurable sensitivity | P1 |
| FR-058 | Detect resource saturation | P1 |
| FR-059 | Adapt baselines to workload shifts | P1 |
| FR-060 | Multivariate Isolation Forest detection | P1 |
| FR-061 | Feedback on false positives | P2 |

P0 algorithms: static thresholds, rolling Z-score and exponentially weighted moving average (EWMA). P1: median absolute deviation and Isolation Forest. P2: seasonal decomposition or temporal models.

```text
z(t) = (x(t) - mean(previous window)) / (stddev(previous window) + epsilon)
anomaly if abs(z(t)) > k, subject to persistence and sample-count guards
initial k = 3 (tunable)
EWMA(t) = alpha * x(t) + (1 - alpha) * EWMA(t-1)
```

Evaluate against the prior baseline before updating it; exclude or limit incident-period contamination. Handle zero variance, sparse traffic, counter resets and missing samples explicitly. Require sustained abnormal readings and a cooldown. For latency and error-rate decisions, require adequate request volume in the evaluated window. For traffic-drop decisions, require adequate historical baseline volume and fresh counter observations spanning the window. A fresh, unchanged counter on a previously busy service indicates zero requests, marks the service degraded and triggers a traffic-drop incident after the persistence threshold. With no fresh observations, mark service health unknown and suppress traffic-drop inference. A traffic surge with normal latency and error rates may produce a traffic anomaly but keeps the service healthy and opens no degradation incident. Initial design: 10-second evaluation windows and three consecutive abnormal windows, configurable and subject to evaluation.

### 5.8 Incident correlation

| ID | Requirement | Priority |
|---|---|---|
| FR-062 | Group temporally related anomalies | P0 |
| FR-063 | Correlate across observed dependencies and trace evidence | P0 |
| FR-064 | Create unified incident records | P0 |
| FR-065 | Assign severity based on impact and persistence | P0 |
| FR-066 | Maintain incident timeline | P0 |
| FR-067 | Update active incidents, timelines and alerts idempotently on replay | P0 |
| FR-068 | Detect recovery and suggest resolution | P1 |
| FR-069 | Correlate deployment events | P1 |

Lifecycle: Detected → Investigating → Identified → Monitoring → Resolved → Closed. Allow reopening when symptoms recur. Users can acknowledge and resolve manually in P0. Correlation must avoid merging unrelated incidents merely because they occur at the same time; use project boundaries, graph proximity and shared evidence.

### 5.9 Root cause analysis (RCA)

| ID | Requirement | Priority |
|---|---|---|
| FR-070 | Retrieve incident-window telemetry | P0 |
| FR-071 | Generate candidate root causes | P0 |
| FR-072 | Rank candidates using graph and temporal evidence | P0 |
| FR-073 | Attach supporting logs, metrics and traces | P0 |
| FR-074 | Produce local LLM incident explanation | P0 |
| FR-075 | Validate evidence references | P0 |
| FR-076 | Suggest non-executing remediation steps | P0 |
| FR-077 | Explicitly report uncertainty or insufficient evidence | P0 |
| FR-078 | Retrieve similar historical incidents | P1 |
| FR-079 | Generate alternative hypotheses | P1 |
| FR-080 | Capture developer confirmation/rejection | P1 |
| FR-081 | Interactive investigation assistant | P2 |

Pipeline:
1. Establish incident time window and affected nodes.
2. Retrieve relevant logs, metric changes, traces and change events.
3. Identify anomalous nodes and downstream dependencies that could explain caller symptoms.
4. Rank candidates using normalized signals.
5. Send bounded, redacted evidence and ranked hypotheses to local LLM.
6. Validate structured report and evidence references before publishing.

Initial heuristic (all features normalized to [0,1]):

```text
R(s) = 0.35*A(s) + 0.25*T(s) + 0.25*D(s) + 0.15*E(s)
A = anomaly severity; T = temporal precedence;
D = dependency impact; E = supporting error/trace evidence.
```

Rank services for localization. Record any proposed failure mechanism separately, with evidence and uncertainty. Scores are heuristic ranks, not calibrated probabilities. Test and tune weights on labeled training scenarios; evaluate separately on held-out runs. Account for clock skew, sampling, missing evidence and simultaneous failures. No candidate should be declared confirmed merely because it ranks first.

### 5.10 Alerts and postmortems

| ID | Requirement | Priority |
|---|---|---|
| FR-082 | Generate alerts for critical incidents | P0 |
| FR-083 | In-app notification center | P0 |
| FR-084 | Optional SMTP email integration (user-supplied server) | P1 |
| FR-085 | Optional Slack/Discord webhooks | P1 |
| FR-086 | Deduplication and cooldown | P0 |
| FR-087 | Configurable notification rules | P1 |
| FR-088 | Escalation policies | P2 |
| FR-089 | Maintenance windows | P2 |
| FR-090 | Editable Markdown postmortem export | P1 |

Postmortem fields: summary, impact, timeline, probable root cause, supporting evidence, resolution, preventive actions and uncertainties. External notifications must remain optional; in-app alerts must work without internet.

## 6. Architecture

See [System architecture](Architecture.md#system-architecture).

## 7. Technology stack and zero-cost policy

See [Technology stack and operating constraints](Architecture.md#technology-stack-and-operating-constraints).

## 8. Data architecture

See [Data model and retention](Architecture.md#data-model-and-retention).

## 9. API requirements

See [API contract](Architecture.md#api-contract).

## 10. AI engineering and safeguards

See [AI investigation and safeguards](Architecture.md#week-8-investigation-reports).

## 11. Frontend experience

| Page | Route | Content |
|---|---|---|
| Overview | `/dashboard` | RED metrics, service health, active incidents |
| Services | `/services` | Service list and performance |
| Service map | `/topology` | Interactive dependency graph |
| Anomalies | `/anomalies` | Detected changes, prior baseline, severity and trace links |
| Logs | `/logs` | Search, filters, structured detail |
| Traces | `/traces` | Search and waterfall |
| Incidents | `/incidents` | Severity, status, timeline |
| Investigation | `/incidents/{id}` | Candidate rankings, evidence links, AI report, status actions |
| Alerts | `/alerts` | In-app notifications and rules |
| Integrations | `/integrations` | Keys, OTLP configuration and quickstart |
| Settings | `/settings` | Projects, retention, AI settings |

Professional developer-tool design; accessible keyboard interaction, readable charts, light/dark theme, visible time range and project scope, explicit loading/empty/error/unknown states. Distinguish AI-generated hypotheses from verified observations. Provide pagination and bounded query windows.

## 12. Non-functional requirements

Proposed targets, not achieved benchmarks. Record machine specifications, data mix, test duration, concurrency and sampling policy. Calibrate targets for the actual development machine before claiming success.

| Metric | Target |
|---|---|
| Sustained ingestion | 5,000 telemetry records/s (aspirational benchmark) |
| Burst ingestion | 10,000 records/s (stretch) |
| Dashboard query p95 | < 500 ms for defined aggregate workload |
| Log search p95 | < 2 s for defined indexed workload |
| Telemetry freshness | < 5 s at normal load |
| Detection | Within 60 s of sustained anomaly under demo workload |
| Local AI report | Aim for 30 s; hardware-dependent, asynchronous |
| Raw / aggregate retention | 7 / 30 days, configurable |
| Reliability | Durable queued processing, retries and idempotency |
| Deployment | Reproducible Docker Compose startup, no paid dependency |
| Availability | Core monitoring continues without AI |
| Security | Authenticated ingestion, project isolation, resource limits |

## 13. Security and privacy

- Hash passwords with Argon2id or bcrypt; use secure session management.
- Hash and scope ingestion credentials; support revocation and rate limits.
- Enforce project isolation in APIs, workers, queries and AI retrieval.
- TLS for non-local deployment; bind local services to loopback or private container networks.
- Parameterized database queries, least-privilege database accounts, bounded payload/query sizes.
- No secrets committed to Git; use environment configuration and `.env.example`.
- Apply configured redaction at ingress before any Collector disk queue, broker stream, dead-letter store or diagnostic log can persist payload content. Only redacted records may enter downstream storage or AI evidence bundles. Redaction covers configured fields and patterns.
- Keep local model endpoint private. No autonomous remediation or arbitrary tool execution.
- Audit sensitive administrative actions. Test cross-project access and injection attempts.

## 14. Demo and fault injection

Build a small instrumented e-commerce system with API gateway, auth, order and payment services, PostgreSQL and optional Redis. Generate synthetic traffic using k6. Use local-only controllable faults, with ground truth recorded independently of the RCA engine.

| Scenario | Expected result |
|---|---|
| DB connection pool exhaustion | Identify pool saturation and impacted callers |
| Network latency | Detect slow dependency and propagation |
| Service crash | Detect errors/unavailability and affected callers |
| Memory leak | Detect sustained resource growth if metrics exist |
| CPU saturation | Correlate resource pressure with latency |
| Error spike | Group related anomalies |
| Cache unavailable | Identify cache dependency failure |
| Faulty deployment | Correlate change event with anomalies |
| Healthy traffic surge | Avoid incorrectly declaring service degradation |
| Cascading failure | Rank originating component above symptoms |

P0 demonstration: at least three instrumented services, three distinct reproducible fault types, healthy control runs, one cascading failure. Run additional scenarios as P1. Fault injection must be restricted to the isolated demo environment.

## 15. Testing and evaluation

| Type | Tools / scope |
|---|---|
| Unit | Go test, Pytest; algorithms, authorization, normalization |
| Integration | Testcontainers; broker, databases, OTLP |
| E2E | Playwright; onboarding, exploration, incident investigation |
| Performance | k6; throughput, freshness, query latency |
| Fault injection | Toxiproxy, Docker; controlled service degradation |
| Detection | Precision, recall, F1, time to detection |
| RCA | Top-1 originating-service accuracy, eligible top-3 accuracy, and separate failure-mechanism assessment |
| AI | Schema validity, evidence-reference validity, human-reviewed grounding |
| Recovery | Worker termination, retries, duplicate delivery |
| Security | Cross-project reads/writes, invalid keys, prompt injection |

Evaluation targets: anomaly recall ≥90%, precision ≥85%, RCA top-1 ≥80%, top-3 ≥90%, median detection time ≤60 s, 100% valid published AI evidence references. These are aspirational controlled-demo targets, not production guarantees. Before evaluation, define incident matching windows and label each fault run with the originating service and injected mechanism. For a dependency fault, record the affected service used as the localization target. Report top-1 over all labeled fault runs, counting missed incidents and missing target candidates as misses. Report the candidate count per run. Score top-3 only for runs with more than three candidates and report the eligible denominator or “not applicable.” Score mechanism identification separately as correct, incorrect or undetermined against the injected fault. Report counts and denominators; separate tuning runs from held-out evaluation, include healthy controls, compare threshold-only and graph-based baselines, and publish actual results even if targets are missed.

## 16. Repository structure

```text
sentinel/
  apps/
    web/                    # Next.js
    api/                    # Go management API
    ingestion/              # OTLP gateway/publisher
    worker/                 # Go processing workers
  services/
    detection/              # Python statistical/ML detection
    investigation/          # RCA and evidence retrieval
    ai/                     # local LLM integration
  packages/
    proto/
    contracts/
  infrastructure/
    otel-collector/
    clickhouse/
    postgres/
    nats/
    docker/
  demo/
    api-gateway/
    auth-service/
    order-service/
    payment-service/
    fault-injector/
  migrations/
  benchmarks/
  evaluations/
  tests/
  scripts/
  PRD.md
  Architecture.md
  Handoff.md
  docs/
    API.md
    SECURITY.md
  .github/workflows/
  docker-compose.yml
  Makefile
  .env.example
  LICENSE
  README.md
```

This is a logical layout; consolidate services where practical. Use a Docker Compose profile for on-demand local AI and optional monitoring tools. Provide local scripts for setup, demo traffic, fault injection, tests and cleanup.

## 17. Roadmap

| Week | Deliverable |
|---|---|
| 1 | Monorepo, Compose, databases, demo skeleton, local quickstart |
| 2 | Authenticated OTLP ingestion, NATS pipeline, ClickHouse storage |
| 3 | Dashboard, logs and trace explorer; capture a labeled cascading fault and a matched healthy control |
| 4 | Service discovery, topology and RED metrics; verify the week 3 traces and RED series distinguish the originating service from caller symptoms |
| 5 | Statistical anomaly detection, baseline and deduplication against the early fault and control |
| 6 | Incident correlation, lifecycle and in-app alerts |
| 7 | Graph-based RCA and evidence retrieval on the early cascade and control |
| 8 | Local LLM reports, validation and deterministic fallback |
| 9 | Complete the fault suite; run independent held-out faults and controls, security checks and performance benchmarks |
| 10 | Fixes, documentation, reproducible demo, optional P1 features |

Release 1: observability (weeks 1–4). Release 2: intelligence (weeks 5–8). Release 3: validation and optional enhancements (weeks 9–10). Schedule is a planning assumption, not a commitment. Cut P1/P2 first if time or hardware is constrained.

## 18. MVP acceptance checklist

- [x] Create a project and issue/revoke ingestion credentials locally.
- [x] At least three instrumented services send authenticated logs, metrics and traces.
- [x] Dashboard displays RED metrics and supports service/time filters.
- [x] Logs and traces can be searched and correlated.
- [x] Service dependencies are discovered automatically.
- [x] Controlled latency/error spike produces a deduplicated anomaly.
- [x] Fresh zero-volume windows after a busy baseline mark the service degraded and open one traffic-drop incident after sustained deviation. Missing observations yield unknown health and no inferred traffic-drop incident. A healthy surge keeps health healthy and opens no degradation incident.
- [x] Related anomalies form one incident; healthy control runs are evaluated.
- [x] RCA ranks probable causes with inspectable supporting evidence.
- [x] Local AI produces schema-valid reports with verified evidence references or explicit uncertainty.
- [x] Core monitoring and deterministic RCA work when Ollama is stopped.
- [x] Users acknowledge and resolve incidents and view in-app alerts.
- [x] Unauthorized ingestion and cross-project access are rejected.
- [x] A configured sensitive attribute carrying a unique marker is absent from persisted queue payloads, dead letters, diagnostic logs, databases and AI evidence after normal processing and a forced delivery failure.
- [x] After sender-visible success, restart the component holding the durable copy before downstream processing finishes. Verify eventual delivery of every accepted record. When durable handoff is unavailable, verify a retryable failure.
- [x] Replay after incident and alert creation leaves telemetry counts, incident count, timeline entries and notification count unchanged.
- [x] Demo starts through documented Docker Compose commands.
- [x] At least three labeled fault scenarios, including a cascading failure, are reproducible.
- [x] Publish held-out benchmark results with run counts, candidate counts, service localization accuracy and separate mechanism assessments. Exclude early development runs from held-out scores.
- [x] No required paid service, credit card, external AI API or cloud account.

The [Week 9 retest](Handoff.md#week-9-delivery-retest-26-december-2026) localized 4/6 faults. The [Week 10 evaluation](Handoff.md#week-10-crash-localization) localized 6/6 on fresh trials after adding caller-side connection evidence. No trial qualified for top three. Independent human review of report grounding is pending.

## 19. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Excessive scope | P0-first, consolidate workers, defer stretch features |
| High RAM/disk consumption | Small demo, TTL, bounded queues, on-demand AI |
| Slow local inference | Small quantized model, asynchronous jobs, deterministic fallback |
| False positives | Persistence, traffic guards, adaptive baselines, healthy controls |
| Incorrect RCA | Multiple candidates, uncertainty, held-out evaluation |
| Hallucination / prompt injection | Restricted evidence, structured validation, read-only analysis |
| Data duplication/loss | Durable acceptance, idempotency, retries, recovery tests |
| eBPF incompatibility | SDK-based instrumentation is baseline; eBPF optional |
| License or hosted-plan changes | Prefer locally runnable components; review licenses and avoid required hosted services |

## 20. Future enhancements

Optional P2: eBPF/OpenTelemetry OBI zero-code instrumentation; Kubernetes operator and Helm; MCP read-only incident tools; pgvector historical retrieval; SLO/error budgets; continuous profiling; predictive capacity planning; advanced causal inference; human-approved remediation workflows. No stretch feature may introduce a mandatory paid dependency.

## 21. Portfolio deliverables

- Source repository, license, README and architecture diagram.
- PRD, technical design, API documentation and architecture decision records.
- Reproducible local deployment and fault-injection demo.
- Test suite, benchmark scripts, labeled evaluation data and actual results.
- Short demonstration video showing failure propagation, evidence-backed RCA and AI fallback.

Suggested resume description after implementation: Sentinel — an event-driven distributed observability and incident intelligence platform using Go, Python, OpenTelemetry, ClickHouse, NATS JetStream and local LLM inference. Add only verified throughput and accuracy metrics.

## 22. References and next decisions

Official documentation (implementation references; pin compatible versions in the technical design):

- [OpenTelemetry](https://opentelemetry.io/docs/)
- [ClickHouse](https://clickhouse.com/docs)
- [NATS](https://docs.nats.io/)
- [Go](https://go.dev/doc/)
- [Ollama](https://ollama.com/)
- [Docker Engine](https://docs.docker.com/engine/)
- [scikit-learn](https://scikit-learn.org/stable/)

Open decisions: actual development hardware, local model selection/license, exact dependency versions, event schema and deduplication contract, database DDL, benchmark workload and resource limits. Track these decisions and their rationale in [Architecture.md](Architecture.md). The PRD assumes solo development, local deployment and a zero mandatory software/service budget.
