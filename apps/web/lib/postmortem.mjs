import { metricFact } from './incidents.mjs';

// Keep telemetry and generated prose on one line and escape Markdown delimiters.
const plain = (value) =>
  String(value)
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
    .trim()
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/[\\`*_\[\]!|~#]/g, '\\$&');
const utc = (ms) =>
  new Date(Number(ms)).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

export function postmortem(
  { incident, history, rows, analysis, truncated },
  report,
  review,
) {
  const [lead, second] = analysis.candidates;
  const tied =
    second && (lead.score * 100).toFixed(2) === (second.score * 100).toFixed(2);
  const uncertainty = ['The failure mechanism is unconfirmed.'];
  if (analysis.unavailable) uncertainty.push(analysis.unavailable);
  if (analysis.limited) uncertainty.push('The ranking uses a limited sample.');
  if (truncated)
    uncertainty.push(
      'Only the latest 100 events and 100 signals are available.',
    );

  const cause = [];
  if (!lead) cause.push('Insufficient evidence to rank services.');
  else if (tied)
    cause.push('The leading scores are tied. No single origin stands out.');
  else {
    cause.push('Investigate ' + plain(lead.service) + ' first.');
    if (lead.connection) {
      cause.push(
        plain(lead.connection.caller) +
          ' could not reach this dependency in ' +
          lead.connection.traces +
          ' sampled failed traces.',
      );
      uncertainty.push('DNS, network and service failures can look alike.');
    }
  }
  const evidence = rows.map(
    ({ service, evidence: e }) =>
      plain(service) + ' · ' + metricFact(e) + ' · window ending ' + utc(e.end),
  );
  if (lead?.span && !tied)
    evidence.push(
      'Trace ' +
        plain(lead.span.trace_id) +
        ' · span ' +
        plain(lead.span.span_id) +
        ' on ' +
        plain(lead.span.service) +
        (lead.span.http_status >= 100 && lead.span.http_status < 600
          ? ' · HTTP ' + Number(lead.span.http_status)
          : ''),
    );
  if (lead?.log && !tied)
    evidence.push(
      'Error log ' +
        plain(lead.log.id) +
        ' · trace ' +
        plain(lead.log.trace_id),
    );

  if (report?.source === 'pending')
    uncertainty.push('The investigation report is pending.');
  else if (report) {
    if (review?.action === 'Reject report')
      uncertainty.push(
        'The reviewer rejected the report explanation. It is omitted.',
      );
    else if (
      report.end !== Number(incident.last_ms) ||
      !lead ||
      tied ||
      report.evidence[0]?.service !== lead.service
    )
      uncertainty.push(
        'The report does not match a unique current lead and signal window. Its explanation is omitted.',
      );
    else if (!review && history.length === 100)
      uncertainty.push(
        'Review history may be incomplete. The report explanation is omitted.',
      );
    else {
      const source =
        report.source === 'local' ? 'Local AI' : 'Deterministic fallback';
      cause.push(
        source +
          ' report #' +
          plain(report.reportId) +
          (review ? ' · explanation confirmed' : ' · unreviewed') +
          ' — ' +
          plain(report.explanation),
      );
      for (const item of report.evidence) {
        if (!report.citations.includes(item.id)) continue;
        evidence.push(
          [
            item.id,
            item.service,
            item.fact,
            item.trace && 'trace ' + item.trace,
            item.span && 'span ' + item.span,
            item.log && 'log ' + item.log,
          ]
            .filter(Boolean)
            .map(plain)
            .join(' · '),
        );
      }
    }
  }

  const timeline = [...history]
    .reverse()
    .map(
      ({ at_ms, action, details }) =>
        utc(at_ms) +
        ' · ' +
        plain(action) +
        (details.status ? ' → ' + plain(details.status) : '') +
        (details.reportId ? ' · report #' + plain(details.reportId) : ''),
    );
  const list = (items) =>
    items.length
      ? items.map((s) => '- ' + s).join('\n')
      : 'No records available.';
  const resolved = ['Resolved', 'Closed'].includes(incident.status);
  const resolution =
    resolved && history.find((e) => e.details.status === 'Resolved');
  return (
    [
      '# Incident #' + incident.id + ' · ' + plain(incident.category),
      '## Summary',
      [
        plain(incident.project),
        plain(incident.severity),
        plain(incident.status),
      ].join(' · ') +
        '\n\nFirst signal ' +
        utc(incident.start_ms) +
        ' · Last signal ' +
        utc(incident.last_ms),
      '## Impact',
      'Affected services — ' +
        incident.services.map(plain).join(', ') +
        '\n\nDescribe the customer impact and its duration.',
      '## Timeline',
      list(timeline),
      '## Probable root cause',
      cause.join('\n\n'),
      '## Supporting evidence',
      list(evidence),
      '## Resolution',
      (resolution
        ? 'Marked resolved at ' + utc(resolution.at_ms) + '.'
        : resolved
          ? 'Resolution time unavailable.'
          : 'Resolution is pending.') +
        ' Document the fix and how recovery was verified.',
      '## Preventive actions',
      '- [ ] Add a follow-up action, owner and due date.',
      '## Uncertainties',
      list(uncertainty),
    ].join('\n\n') + '\n'
  );
}
