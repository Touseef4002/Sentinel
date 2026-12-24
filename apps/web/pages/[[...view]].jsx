import { useState } from 'react';
import ServiceMap from '../ServiceMap';
import { IncidentList, Investigation } from '../Incidents';
import { workspace } from '../lib/workspace';
export const getServerSideProps = workspace;

const titles = {
  dashboard: 'Overview',
  services: 'Services',
  topology: 'Service map',
  anomalies: 'Anomalies',
  incidents: 'Incidents',
  alerts: 'Alerts',
  logs: 'Log explorer',
  traces: 'Trace explorer',
};
const ranges = {
  15: '15 minutes',
  60: '1 hour',
  360: '6 hours',
  1440: '24 hours',
};
const levels = {
  0: 'All severities',
  1: 'Trace',
  5: 'Debug',
  9: 'Info',
  13: 'Warn',
  17: 'Error',
  21: 'Fatal',
};
const fmt = (n) =>
  Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const time = (n) =>
  new Date(Number(BigInt(n) / 1000000n)).toISOString().slice(11, 23);
function url(path, params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== '' && value != null) search.set(key, value);
  return '/' + path + '?' + search;
}
function Grid({ headers, children }) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
function rate(value) {
  if (value === null) return '—';
  if (value > 0 && value < 0.001) return '<0.001';
  return value.toLocaleString('en-US', { maximumFractionDigits: 3 });
}
function errorRate(errors, count) {
  return errors === null || !count ? '—' : fmt((errors * 100) / count) + '%';
}
function latencyLabel(bucket) {
  if (!bucket) return '—';
  return (
    (bucket.high === null ? '> ' + bucket.low : '≤ ' + bucket.high) + ' ms'
  );
}
function Anomalies({ data, f }) {
  const labels = {
    errors: 'Error rate',
    latency: 'Slow p95',
    drop: 'Traffic drop',
    surge: 'Traffic surge',
  };
  return (
    <section className="panel">
      <h2>Detected changes</h2>
      <p className="muted">
        Each row marks three consecutive abnormal 10-second windows. Select a
        service to inspect traces leading up to detection.
      </p>
      {data.rows.length ? (
        <Grid
          headers={[
            'Window end (UTC)',
            'Service',
            'Signal',
            'Observed',
            'Prior EWMA',
            'Severity',
            'Incident',
          ]}
        >
          {data.rows.map(({ service, evidence: e, incident_id }) => {
            const unit = (n) =>
              e.kind === 'errors'
                ? fmt(n * 100) + '%'
                : e.kind === 'latency'
                  ? fmt(n) + ' ms'
                  : fmt(n) + ' req / 10 s';
            return (
              <tr key={JSON.stringify([service, e.kind, e.end])}>
                <td>
                  {new Date(e.end).toISOString().slice(0, 19).replace('T', ' ')}
                </td>
                <td>
                  <a
                    href={url('traces', {
                      project: f.project,
                      service,
                      end: e.end,
                      minutes: 15,
                    })}
                  >
                    {service}
                  </a>
                </td>
                <td>{labels[e.kind]}</td>
                <td>
                  {e.kind === 'latency' ? '> ' : ''}
                  {unit(e.value)}
                </td>
                <td>{e.prior ? unit(e.prior.ewma) : '—'}</td>
                <td>{fmt(e.score * 100)} / 100</td>
                <td>
                  {incident_id ? (
                    <a
                      href={url('incidents/' + incident_id, {
                        project: f.project,
                      })}
                    >
                      #{incident_id}
                    </a>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            );
          })}
        </Grid>
      ) : (
        <p>No anomalies recorded for these filters.</p>
      )}
      <details className="health-key">
        <summary>How to read these values</summary>
        <p>
          EWMA is the exponentially weighted average before the change. A dash
          means the baseline was empty. Latency compares the current bucket’s
          lower limit with prior upper limits. Severity measures the size of the
          deviation. A surge alone leaves service health unchanged.
        </p>
      </details>
    </section>
  );
}
function Performance({ data, f }) {
  if (!data.rows.length) return <p>No named services in this window.</p>;
  return (
    <section className="panel">
      <h2>Service performance</h2>
      <p className="muted">
        Window totals from HTTP counters. Latencies show histogram bucket
        limits.{' '}
        {data.live && 'Health uses the latest available 10-second evaluation.'}
      </p>
      <Grid
        headers={[
          'Service',
          'Health',
          'Requests',
          'Req/s',
          'Error rate',
          '5xx responses',
          'p50',
          'p95',
          'p99',
        ]}
      >
        {data.rows.map((r) => (
          <tr className="performance" key={r.service}>
            <td>
              <a
                href={url('topology', {
                  project: f.project,
                  minutes: f.minutes,
                  end: f.end,
                  service: r.service,
                })}
              >
                {r.service}
              </a>
            </td>
            <td className={r.status}>{r.status}</td>
            <td>{r.requests ?? '—'}</td>
            <td>{rate(r.rate)}</td>
            <td>{errorRate(r.errors, r.requests)}</td>
            <td>
              {r.errors === null
                ? '—'
                : Object.entries(r.codes).map(([code, n]) => (
                    <div key={code}>
                      {code} × {n}
                    </div>
                  ))}
              {r.errors === 0 ? '0' : ''}
            </td>
            {r.latency.map((v, i) => (
              <td key={i}>{latencyLabel(v)}</td>
            ))}
          </tr>
        ))}
      </Grid>
      <details className="health-key">
        <summary>How health is calculated</summary>
        <p>
          The detector flags traffic drops against a busy baseline, including
          fresh zero counts. Missing counts yield Unknown. Historical views
          without a matching evaluation use window totals. At least three
          requests and a counter update within 60 seconds of the window end are
          required. Critical starts at 20% errors or p95 over 1 second. Degraded
          starts at 5% or p95 over 500 ms. Missing or inconclusive measurements
          show Unknown.
        </p>
      </details>
    </section>
  );
}
function Overview({ data, f }) {
  const observed = data.rows.filter((r) => r.requests !== null);
  const total = observed.reduce((sum, r) => sum + r.requests, 0);
  const errors = observed.some((r) => r.errors === null)
    ? null
    : observed.reduce((sum, r) => sum + r.errors, 0);
  const heights = Array(24).fill(0);
  for (const row of observed) row.activity.forEach((n, i) => (heights[i] += n));
  const max = Math.max(1, ...heights);
  return (
    <>
      <div className="metrics">
        {[
          ['Service requests', observed.length ? fmt(total) : '—'],
          [
            'Requests / second',
            observed.length ? rate(total / (60 * f.minutes)) : '—',
          ],
          ['Error rate', errorRate(errors, total)],
        ].map(([k, v]) => (
          <section key={k}>
            <small>{k}</small>
            <strong>{v}</strong>
          </section>
        ))}
      </div>
      <section className="panel">
        <h2>Request activity</h2>
        {observed.length ? (
          <>
            <p className="muted">
              Counter increases per {fmt((f.minutes * 60) / 24)} seconds across
              reporting services
            </p>
            <div
              className="bars"
              role="img"
              aria-label={'Request counts by interval: ' + heights.join(', ')}
            >
              {heights.map((v, i) => (
                <div
                  key={i}
                  style={{
                    height: v ? Math.max(2, (100 * v) / max) + '%' : '1px',
                  }}
                  title={v + ' requests'}
                />
              ))}
            </div>
            <div className="axis">
              <span>
                {new Date(f.end - f.minutes * 60000)
                  .toISOString()
                  .slice(11, 16)}{' '}
                UTC
              </span>
              <span>{new Date(f.end).toISOString().slice(11, 16)} UTC</span>
            </div>
          </>
        ) : (
          <p>No usable request counters in this window.</p>
        )}
      </section>
      <Performance data={data} f={f} />
    </>
  );
}
function Logs({ data, f }) {
  return (
    <section className="panel">
      <h2>Log records</h2>
      {!data.rows.length ? (
        <p>No matching records.</p>
      ) : (
        <Grid
          headers={['Time (UTC)', 'Service', 'Severity', 'Message', 'Trace']}
        >
          {data.rows.map((r, i) => {
            const payload = JSON.parse(r.payload),
              rec = payload.record,
              sev = Number(r.severity);
            const msg = rec.body?.stringValue ?? JSON.stringify(rec.body ?? {});
            return (
              <tr key={r.id} id={'record-' + r.id} data-record={r.id}>
                <td className="mono">{time(r.event_ns)}</td>
                <td>{r.service}</td>
                <td className={sev >= 17 ? 'bad' : ''}>
                  {rec.severityText ||
                    (sev
                      ? levels[1 + 4 * Math.floor((sev - 1) / 4)]
                      : 'Unspecified')}
                </td>
                <td>
                  <details>
                    <summary>{msg}</summary>
                    <pre>{JSON.stringify(payload, null, 2)}</pre>
                  </details>
                </td>
                <td>
                  {r.trace_id ? (
                    <a
                      href={url('traces/' + r.trace_id, {
                        project: f.project,
                        minutes: f.minutes,
                        end: f.end,
                      })}
                    >
                      {r.trace_id.slice(0, 8)}
                    </a>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            );
          })}
        </Grid>
      )}
    </section>
  );
}
function Traces({ data, f }) {
  return (
    <section className="panel">
      <h2>Traces</h2>
      {!data.rows.length ? (
        <p>No matching traces.</p>
      ) : (
        <Grid
          headers={[
            'Trace ID',
            'Start (UTC)',
            'Operation',
            'Spans',
            'Duration',
            'Errors',
          ]}
        >
          {data.rows.map((r) => (
            <tr key={r.trace_id}>
              <td className="mono">
                <a
                  href={url('traces/' + r.trace_id, {
                    project: f.project,
                    minutes: f.minutes,
                    end: f.end,
                  })}
                >
                  {r.trace_id.slice(0, 12)}
                </a>
              </td>
              <td>{time(r.first_ns)}</td>
              <td>{r.operation}</td>
              <td>{r.spans}</td>
              <td>{fmt(r.ms)} ms</td>
              <td className={Number(r.errors) ? 'bad' : ''}>{r.errors}</td>
            </tr>
          ))}
        </Grid>
      )}
    </section>
  );
}
function Waterfall({ data, f, trace }) {
  const spans = data.rows.map((r) => ({
    ...r,
    rec: JSON.parse(r.payload).record,
  }));
  const first = BigInt(spans[0].event_ns),
    children = new Map(),
    ids = new Set(spans.map((s) => s.span_id));
  const elapsed = (s) => Number(BigInt(s.event_ns) - first) / 1e6;
  const length = Math.max(
    0.001,
    ...spans.map((s) => elapsed(s) + Number(s.ms)),
  );
  for (const s of spans) {
    const parent = s.rec.parentSpanId;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(s);
  }
  const ordered = [],
    seen = new Set();
  function visit(s, depth) {
    if (seen.has(s.span_id)) return;
    seen.add(s.span_id);
    ordered.push([s, depth]);
    for (const child of children.get(s.span_id) || []) visit(child, depth + 1);
  }
  for (const s of spans) if (!ids.has(s.rec.parentSpanId)) visit(s, 0);
  for (const s of spans) visit(s, 0);
  return (
    <section className="panel">
      <header className="split">
        <div>
          <h2>Span waterfall</h2>
          <code>{trace}</code>
        </div>
        <a
          href={url('logs', {
            project: f.project,
            minutes: f.minutes,
            end: f.end,
            trace,
          })}
        >
          Related logs
        </a>
      </header>
      <p className="muted">
        {spans.length} spans across {fmt(length)} ms. Slow spans exceed 500 ms.
      </p>
      {data.truncated && <p>Showing the first 1,000 spans in this window.</p>}
      {ordered.map(([s, d]) => (
        <div className="span" id={'span-' + s.span_id} key={s.span_id}>
          <div style={{ paddingLeft: Math.min(d, 8) * 10 }}>
            <b>{s.service}</b> {s.rec.name}
            <small>
              {s.rec.parentSpanId && !ids.has(s.rec.parentSpanId)
                ? 'Parent outside view · '
                : ''}
              {s.failed ? 'Failed' : s.ms > 500 ? 'Slow' : 'Completed'}
            </small>
          </div>
          <div className="track">
            <i
              className={s.failed ? 'failed' : s.ms > 500 ? 'slow' : ''}
              style={{
                left: Math.min(99.5, (elapsed(s) / length) * 100) + '%',
                width:
                  Math.min(
                    100 - (elapsed(s) / length) * 100,
                    Math.max(0.5, (s.ms / length) * 100),
                  ) + '%',
              }}
            />
          </div>
          <code>{fmt(s.ms)} ms</code>
        </div>
      ))}
    </section>
  );
}
export default function Workspace({
  view,
  projects,
  data,
  f,
  trace,
  email,
  error,
}) {
  const [selected, select] = useState(f?.service ?? '');
  if (error)
    return (
      <main className="entry">
        <div className="login">
          <h1>Workspace unavailable</h1>
          <p>{error}</p>
          <a href="/dashboard">Return to overview</a>
        </div>
      </main>
    );
  const scope = { project: f.project, minutes: f.minutes, end: f.end };
  const explorer = view === 'logs' || view === 'traces';
  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to workspace
      </a>
      <aside>
        <div className="brand">
          <i aria-hidden="true" />
          Sentinel
        </div>
        <nav>
          {Object.entries(titles).map(([k, v]) => (
            <a
              key={k}
              aria-current={view === k ? 'page' : undefined}
              href={url(k, scope)}
            >
              {v}
            </a>
          ))}
        </nav>
        <footer>
          <small>{email}</small>
          <form method="post" action="/api/auth/logout">
            <button>Sign out</button>
          </form>
        </footer>
      </aside>
      <main id="main">
        <header className="top">
          <span>Workspace / {f.project || 'Projects'}</span>
          <a
            href={url(
              data.incident
                ? 'incidents/' + data.incident.id
                : trace
                  ? 'traces/' + trace
                  : view,
              {
                ...f,
                end: '',
                cursor: '',
                direction: 'next',
                page: 0,
              },
            )}
          >
            Refresh
          </a>
        </header>
        <h1>
          {data.incident
            ? 'Incident #' + data.incident.id
            : trace
              ? 'Trace detail'
              : titles[view]}
        </h1>
        {!projects.length ? (
          <section className="panel">
            <h2>Project access required</h2>
            <p>
              Ask your local operator to grant this account access to a project.
            </p>
          </section>
        ) : (
          <>
            {!trace && !data.incident && (
              <form className="filters" method="get">
                <input type="hidden" name="end" value={f.end} />
                <label>
                  Project
                  <select name="project" defaultValue={f.project}>
                    {projects.map((k) => (
                      <option key={k}>{k}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Time window
                  <select name="minutes" defaultValue={f.minutes}>
                    {Object.entries(ranges).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Service
                  <select
                    name="service"
                    value={selected}
                    onChange={(event) => select(event.target.value)}
                  >
                    <option value="">All services</option>
                    {[
                      ...new Set(
                        [
                          ...data.services.map((r) => r.service),
                          f.service,
                        ].filter(Boolean),
                      ),
                    ].map((k) => (
                      <option key={k}>{k}</option>
                    ))}
                  </select>
                </label>
                {explorer && (
                  <label>
                    Search
                    <input
                      name="q"
                      maxLength="200"
                      defaultValue={f.q}
                      placeholder={
                        view === 'logs'
                          ? 'Message or attribute'
                          : 'Trace ID or operation'
                      }
                    />
                  </label>
                )}
                {view === 'logs' && (
                  <label>
                    Severity
                    <select name="severity" defaultValue={f.severity}>
                      {Object.entries(levels).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {f.trace && (
                  <input type="hidden" name="trace" value={f.trace} />
                )}
                <button className="primary">Apply</button>
              </form>
            )}
            {data.limited && (
              <p role="status">
                Results limited to 500 services and 2,000 dependencies. Narrow
                the time window.
              </p>
            )}
            {data.incident ? (
              <Investigation {...{ data, f, url, Grid }} />
            ) : view === 'incidents' || view === 'alerts' ? (
              <IncidentList {...{ data, f, view, url, Grid }} />
            ) : trace ? (
              <Waterfall {...{ data, f, trace }} />
            ) : view === 'dashboard' ? (
              <>
                <Overview {...{ data, f }} />
                <IncidentList
                  data={data.incidents}
                  {...{ f, view, url, Grid }}
                />
              </>
            ) : view === 'services' ? (
              <Performance data={data} f={f} />
            ) : view === 'anomalies' ? (
              <Anomalies data={data} f={f} />
            ) : view === 'topology' ? (
              <ServiceMap
                data={data}
                f={f}
                url={url}
                selected={selected}
                select={select}
              />
            ) : view === 'logs' ? (
              <Logs {...{ data, f }} />
            ) : (
              <Traces {...{ data, f }} />
            )}
            {!trace &&
              !data.incident &&
              (explorer ||
                ['anomalies', 'incidents', 'alerts'].includes(view)) && (
                <div className="paging">
                  {f.page > 0 && (
                    <a
                      href={url(view, {
                        ...f,
                        cursor: data.first,
                        direction: 'previous',
                        page: f.page - 1,
                      })}
                    >
                      Previous
                    </a>
                  )}
                  <span>Page {f.page + 1}</span>
                  {data.more && f.page < 333 && (
                    <a
                      href={url(view, {
                        ...f,
                        cursor: data.last,
                        direction: 'next',
                        page: f.page + 1,
                      })}
                    >
                      Next
                    </a>
                  )}
                </div>
              )}
          </>
        )}
      </main>
    </div>
  );
}
