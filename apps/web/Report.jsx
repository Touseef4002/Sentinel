import { useEffect, useState } from 'react';
import { postmortem } from './lib/postmortem.mjs';

function Postmortem({ data, report, review }) {
  const [draft, setDraft] = useState(null);
  const text = draft?.text ?? postmortem(data, report, review);
  const changed = draft && draft.reportId !== report?.reportId;
  useEffect(() => {
    if (!draft?.dirty) return;
    function warn(event) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [draft?.dirty]);

  function download() {
    const file = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = 'sentinel-incident-' + data.incident.id + '.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    if (draft) setDraft({ ...draft, dirty: false });
  }

  return (
    <details className="postmortem">
      <summary>Edit and export postmortem</summary>
      <p id="draft-help">
        Review the evidence and fill in the missing details. Edits stay on this
        page. Download a copy before leaving.
      </p>
      {changed && (
        <p role="status">
          The report changed. Your draft still uses the earlier version.
        </p>
      )}
      <label htmlFor="postmortem">Markdown draft</label>
      <textarea
        id="postmortem"
        rows={16}
        value={text}
        aria-describedby="draft-help"
        onChange={(e) =>
          setDraft({
            text: e.target.value,
            dirty: true,
            reportId: draft ? draft.reportId : report?.reportId,
          })
        }
      />
      <div className="review-buttons">
        <button className="primary" disabled={!text.trim()} onClick={download}>
          Download Markdown
        </button>
        {draft && (
          <button
            onClick={() => {
              if (
                window.confirm(
                  'Replace your edits with the current incident draft?',
                )
              )
                setDraft(null);
            }}
          >
            Reset draft
          </button>
        )}
      </div>
    </details>
  );
}

function Reference({ item, analysis, project, url, utc, report }) {
  const label = item.id + ' · ' + item.service + ' · ' + item.fact;
  if (item.kind)
    return (
      <>
        {label} · {utc(item.end)} UTC
      </>
    );
  if (item.at < analysis.expiresBefore) return <>{label} (expired)</>;
  const scope = { project, minutes: 15, end: report.end };
  const href = item.log
    ? url('logs', {
        ...scope,
        service: item.service,
        trace: item.trace,
        end: item.at,
      }) +
      '#record-' +
      item.log
    : url('traces/' + item.trace, scope) + '#span-' + item.span;
  return <a href={href}>{label}</a>;
}

export default function Report({ data, project, url, utc }) {
  const { id, version, last_ms } = data.incident;
  const [report, setReport] = useState(data.report);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const pending = report?.source === 'pending';
  const review =
    report?.reportId &&
    data.history.find((event) => event.details.reportId === report.reportId);
  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    let timer;
    async function poll() {
      try {
        const response = await fetch(
          '/api/report?' + new URLSearchParams({ project, id }),
          { signal: controller.signal },
        );
        if (!response.ok) throw Error();
        const next = await response.json();
        if (next.source === 'pending') timer = setTimeout(poll, 1500);
        else setReport(next);
      } catch {
        if (!controller.signal.aborted)
          setError('Could not read the report. Refresh to check its status.');
      }
    }
    timer = setTimeout(poll, 1000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [pending, id, project]);

  async function analyze() {
    setError('');
    setSubmitting(true);
    try {
      const response = await fetch('/api/incidents', {
        method: 'POST',
        body: new URLSearchParams({ id, project, version, action: 'Analyze' }),
      });
      if (response.status !== 202) throw Error();
      setReport({ source: 'pending' });
    } catch {
      setError(
        'Could not queue the report. Refresh the incident and try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="panel report">
      <header className="split">
        <h2>Investigation report</h2>
        {data.canManage && !pending && (
          <button disabled={submitting} onClick={analyze}>
            {report ? 'Regenerate report' : 'Generate report'}
          </button>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {pending ? (
        <p role="status">
          Preparing the report. You can leave and return to this incident.
        </p>
      ) : !report ? (
        <p className="muted">
          {data.canManage
            ? 'Uses local AI when available. Suggestions require human review.'
            : 'No report has been requested.'}
        </p>
      ) : (
        <>
          <p className="muted">
            {report.source === 'local' ? 'Local AI' : 'Deterministic fallback'}{' '}
            · {report.model} · Prompt v{report.promptVersion} ·{' '}
            {utc(report.created)} UTC
          </p>
          {report.end !== Number(last_ms) && (
            <p role="status">
              This report and the displayed incident cover different signal
              windows.
            </p>
          )}
          {report.reason && <p>{report.reason}</p>}
          <p>
            <strong>
              {report.source === 'local' ? 'Hypothesis' : 'Observations'}
            </strong>{' '}
            · {report.explanation}
          </p>
          <ul>
            {report.evidence
              .filter((item) => report.citations.includes(item.id))
              .map((item) => (
                <li key={item.id}>
                  <Reference
                    {...{
                      item,
                      analysis: data.analysis,
                      project,
                      url,
                      utc,
                      report,
                    }}
                  />
                </li>
              ))}
          </ul>
          <p>
            <strong>Suggested check</strong> · {report.action}
          </p>
          <small>{report.uncertainty} No changes were made.</small>
          <div id="report-review">
            {review && (
              <p>
                <strong>
                  {review.action === 'Confirm report'
                    ? 'Confirmed'
                    : 'Rejected'}
                </strong>
                {review.email && ' by ' + review.email} · {utc(review.at_ms)}{' '}
                UTC
                <br />
                {review.details.note}
              </p>
            )}
            {data.canManage && (
              <details>
                <summary>
                  {review ? 'Add another review' : 'Review explanation'}
                </summary>
                <form method="post" action="/api/incidents">
                  <input type="hidden" name="project" value={project} />
                  <input type="hidden" name="id" value={id} />
                  <input type="hidden" name="version" value={version} />
                  <input
                    type="hidden"
                    name="reportId"
                    value={report.reportId}
                  />
                  <label htmlFor="review-note">
                    Which claims do the cited facts support or contradict?
                  </label>
                  <textarea
                    id="review-note"
                    name="note"
                    required
                    maxLength={500}
                    rows={3}
                    aria-describedby="review-help"
                    onInput={({ currentTarget: field }) =>
                      field.setCustomValidity(
                        field.value.trim() ? '' : 'Enter a review note.',
                      )
                    }
                  />
                  <small id="review-help">
                    Up to 500 characters. Project members can read this note.
                    Leave out secrets. Reviewing the explanation keeps the
                    incident status unchanged.
                  </small>
                  <div className="review-buttons">
                    <button type="submit" name="action" value="Confirm report">
                      Confirm report
                    </button>
                    <button type="submit" name="action" value="Reject report">
                      Reject report
                    </button>
                  </div>
                </form>
              </details>
            )}
          </div>
        </>
      )}
      <Postmortem data={data} report={report} review={review} />
    </section>
  );
}
