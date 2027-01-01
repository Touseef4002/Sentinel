import { transitions } from './lib/incidents.mjs';
import Ranking from './Ranking';
import Report from './Report';

const utc = (ms) =>
  new Date(Number(ms)).toISOString().slice(0, 19).replace('T', ' ');
const names = {
  errors: 'Error rate',
  latency: 'Slow p95',
  drop: 'Traffic drop',
};
export function IncidentList({ data, f, view, url, Grid }) {
  const alerts = view === 'alerts',
    overview = view === 'dashboard';
  return (
    <section className="panel">
      <header className="split">
        <h2>
          {alerts
            ? 'Critical alerts'
            : overview
              ? 'Recent incidents'
              : 'Incident history'}
        </h2>
        {overview && (
          <a
            href={url('incidents', {
              project: f.project,
              service: f.service,
              end: f.end,
              minutes: f.minutes,
            })}
          >
            View all incidents
          </a>
        )}
      </header>
      {alerts ? (
        <p className="muted">
          Critical incidents and recurrences. Status reflects the latest
          investigation update.
        </p>
      ) : (
        <p className="muted">
          Active incidents appear first, followed by those resolved or closed in
          the selected window.
        </p>
      )}
      {data.rows.length ? (
        <Grid
          headers={[
            'Incident',
            alerts ? 'Alert (UTC)' : 'Last signal (UTC)',
            'Services',
            'Severity',
            'Status',
          ]}
        >
          {data.rows.map((i) => (
            <tr key={i.id + '-' + i.time_ms}>
              <td>
                <a href={url('incidents/' + i.id, { project: f.project })}>
                  #{i.id} · {i.category}
                </a>
              </td>
              <td>{utc(i.time_ms)}</td>
              <td>{i.services.join(', ')}</td>
              <td
                className={i.severity === 'Critical' ? 'Critical' : 'Degraded'}
              >
                {i.severity}
              </td>
              <td>{i.status}</td>
            </tr>
          ))}
        </Grid>
      ) : (
        <p>No {alerts ? 'alerts' : 'incidents'} for these filters.</p>
      )}
    </section>
  );
}

export function Investigation({ data, f, url, Grid }) {
  const { incident: i, history, rows } = data;
  return (
    <>
      <section className="panel investigation">
        <header className="split">
          <h2>
            {i.category} · {i.services.join(', ')}
          </h2>
          <strong
            className={i.severity === 'Critical' ? 'Critical' : 'Degraded'}
          >
            {i.severity}
          </strong>
        </header>
        <p className="muted">
          Started {utc(i.start_ms)} UTC · Last signal {utc(i.last_ms)} UTC
        </p>
        <form
          method="post"
          action="/api/incidents"
          className="incident-actions"
        >
          <input type="hidden" name="project" value={f.project} />
          <input type="hidden" name="id" value={i.id} />
          <input type="hidden" name="version" value={i.version} />
          <strong>{i.status}</strong>
          {data.canManage ? (
            Object.keys(transitions[i.status]).map((action, index) => (
              <button
                key={action}
                className={index === 0 ? 'primary' : ''}
                name="action"
                value={action}
              >
                {action}
              </button>
            ))
          ) : (
            <small>Read-only access</small>
          )}
        </form>
      </section>
      {data.truncated && (
        <p>Showing up to 100 recent signals and 100 timeline entries.</p>
      )}
      <Ranking {...{ data, f, url, utc }} />
      <Report key={i.id} project={f.project} {...{ data, url, utc }} />
      <section className="panel">
        <h2>Affected services</h2>
        <Grid
          headers={[
            'Service',
            'Signal',
            'Observed',
            'Window end (UTC)',
            'Evidence',
          ]}
        >
          {rows.map(({ service, evidence: e }) => {
            const scope = {
              project: f.project,
              service,
              minutes: 15,
              end: e.end,
            };
            return (
              <tr key={JSON.stringify([service, e.kind, e.end])}>
                <td>{service}</td>
                <td>{names[e.kind]}</td>
                <td>
                  {e.kind === 'errors'
                    ? Number((e.value * 100).toFixed(2)) + '%'
                    : e.kind === 'latency'
                      ? '> ' + e.value + ' ms'
                      : e.value + ' req / 10 s'}
                </td>
                <td>{utc(e.end)}</td>
                <td>
                  {e.end < data.analysis.expiresBefore ? (
                    'Expired'
                  ) : (
                    <>
                      <a href={url('logs', scope)}>Logs</a> /{' '}
                      <a href={url('traces', scope)}>Traces</a>
                    </>
                  )}
                </td>
              </tr>
            );
          })}
        </Grid>
      </section>
      <section className="panel">
        <h2>Timeline</h2>
        <ol className="timeline">
          {history.map((event) => (
            <li key={event.version}>
              <small>{utc(event.at_ms)} UTC</small>
              <div>
                <strong>{event.action}</strong>
                {event.details.status && ' → ' + event.details.status}
                {event.email && ' by ' + event.email}
                {event.details.reportId && (
                  <>
                    <div>{event.details.note}</div>
                    <details>
                      <summary>
                        Reviewed explanation · #{event.details.reportId}
                      </summary>
                      <p>{event.details.explanation}</p>
                    </details>
                  </>
                )}
                {event.alert && (
                  <span className="Critical"> · Critical alert</span>
                )}
                {event.details.signals?.map((s) => (
                  <div key={JSON.stringify(s)}>
                    {s.service} · {names[s.kind]}
                  </div>
                ))}
                {event.details.edges?.map((edge) => (
                  <div key={edge.trace + edge.source + edge.target}>
                    {event.at_ms < data.analysis.expiresBefore ? (
                      <span>
                        {edge.source} → {edge.target} (trace expired)
                      </span>
                    ) : (
                      <a
                        href={url('traces/' + edge.trace, {
                          project: f.project,
                          minutes: 15,
                          end: event.at_ms,
                        })}
                      >
                        {edge.source} → {edge.target}
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
