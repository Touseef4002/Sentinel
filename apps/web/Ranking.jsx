import { weights } from './lib/ranking.mjs';

const points = (n) => Number((100 * n).toFixed(2));
function measurement(metric, value) {
  if (metric.kind === 'errors') return points(value) + '% errors';
  if (metric.kind === 'latency') return Number(value.toFixed(3)) + ' ms p95';
  return Number(value.toFixed(2)) + ' requests / 10 s';
}

export default function Ranking({ data, f, url, utc }) {
  const { start, end, unavailable, limited, count, candidates } = data.analysis;
  const scope = { project: f.project, minutes: 15, end };
  const tied =
    count > 1 && points(candidates[0].score) === points(candidates[1].score);
  const linked = candidates.some((c) => c.callers.length);
  return (
    <section className="panel ranking">
      <header className="split">
        <h2>Root cause candidates</h2>
        <small>
          {count} {count === 1 ? 'service' : 'services'}
        </small>
      </header>
      <p className="muted">
        {utc(start)} – {utc(end)} UTC
      </p>
      {unavailable && <p role="status">{unavailable}</p>}
      {limited && (
        <p>
          Analysis uses a limited sample. Some signals or services may be
          missing.
        </p>
      )}
      {!count ? (
        <p>Insufficient evidence to rank services.</p>
      ) : (
        <>
          <p>
            {tied
              ? 'Leading scores are tied. The evidence does not distinguish one origin. '
              : !linked
                ? 'No affected caller path was verified. The order relies on individual service signals. '
                : 'A downstream service can explain failures in several callers. '}
            Scores express relative support out of 100. Sampling and clock skew
            can change the order.
          </p>
          {candidates.map((c, index) => (
            <details className="candidate" key={c.service} open={index === 0}>
              <summary>
                <span className="rank-name">{c.service}</span>
                <span className="rank-meter" aria-hidden="true">
                  <i style={{ width: points(c.score) + '%' }} />
                </span>
                <strong>{points(c.score)} / 100</strong>
              </summary>
              <div className="rank-content">
                <dl>
                  {[
                    ['Severity', c.severity, weights.severity],
                    ['Timing', c.timing, weights.timing],
                    ['Caller impact', c.impact, weights.impact],
                    ['Evidence', c.support, weights.support],
                  ].map(([name, value, weight]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>
                        {Number((value * weight).toFixed(2))} / {weight}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p>
                  {c.connection ? (
                    <>
                      {c.connection.caller} could not reach this dependency in
                      all {c.connection.traces} sampled failed traces. Severity
                      and timing come from the caller. Check DNS, connectivity
                      and service availability.
                    </>
                  ) : c.metric ? (
                    <>
                      {c.metric.kind === 'latency' ? '> ' : ''}
                      {measurement(c.metric, c.metric.value)}
                      {c.metric.prior
                        ? ' vs prior ' +
                          measurement(c.metric, c.metric.prior.ewma)
                        : ' · No prior baseline'}
                      {' · First anomaly ' + utc(c.onset) + ' UTC'}
                    </>
                  ) : (
                    'Downstream dependency with no linked metric anomaly.'
                  )}
                </p>
                <p>
                  {c.callers.length
                    ? 'Affected callers in sampled traces include ' +
                      c.callers.join(', ') +
                      '.'
                    : 'No affected callers found in the sample.'}
                </p>
                <div className="rank-links">
                  {c.span ? (
                    <a
                      href={
                        url('traces/' + c.span.trace_id, scope) +
                        '#span-' +
                        c.span.span_id
                      }
                    >
                      {c.connection
                        ? 'Failed client connection'
                        : c.span.status_code === 2
                          ? 'Failed span'
                          : 'Latency span'}{' '}
                      ·{' '}
                      {c.span.http_status >= 100 && c.span.http_status < 600
                        ? 'HTTP ' + c.span.http_status
                        : c.span.span_id}
                    </a>
                  ) : (
                    <span>No qualifying span</span>
                  )}
                  {c.log ? (
                    <a
                      href={
                        url('logs', {
                          ...scope,
                          service: c.service,
                          trace: c.log.trace_id,
                          end: Number(BigInt(c.log.event_ns) / 1000000n),
                        }) +
                        '#record-' +
                        c.log.id
                      }
                    >
                      Error log · {utc(BigInt(c.log.event_ns) / 1000000n)} UTC
                    </a>
                  ) : (
                    <span>No linked error log</span>
                  )}
                </div>
              </div>
            </details>
          ))}
          <p>
            <strong>Failure mechanism</strong> · Undetermined. The ranking
            suggests where to investigate. It cannot establish why the service
            failed.
          </p>
          <details className="health-key">
            <summary>How scores are calculated</summary>
            <p>
              Peak anomaly severity contributes up to 35 points. The earliest
              onset earns 25 points, decreasing to zero over six 10-second
              intervals. The share of other affected services calling this
              service directly or indirectly contributes up to 25. A failed or
              slow span and a linked error log each add 7.5. Missing signals add
              zero.
            </p>
          </details>
        </>
      )}
    </section>
  );
}
