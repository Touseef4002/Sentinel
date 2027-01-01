import { db } from '../db.mjs';
import { investigate } from './evidence.mjs';

export async function latestReport(project, id, sql = db) {
  const [row] = await sql`SELECT id,report FROM ai_reports
    WHERE project=${project} AND incident_id=${id} ORDER BY id DESC LIMIT 1`;
  if (!row) return null;
  return row.report
    ? { ...row.report, reportId: String(row.id) }
    : { source: 'pending' };
}

export async function incidentDetail(project, id) {
  const [incident] =
    await db`SELECT * FROM incidents WHERE project=${project} AND id=${id}`;
  if (!incident) return null;
  const history =
    await db`SELECT e.version,e.action,e.at_ms,e.details,e.alert,u.email
    FROM incident_events e LEFT JOIN web_users u ON e.actor_id=u.id
    WHERE e.project=${project} AND e.incident_id=${id} ORDER BY e.version DESC LIMIT 101`;
  const signals =
    await db`SELECT service,evidence FROM anomalies WHERE project=${project}
    AND incident_id=${id} ORDER BY end_ms DESC,service,kind LIMIT 101`;
  const rows = signals.slice(0, 100);
  const timeline = history.slice(0, 100);
  return {
    incident,
    analysis: await investigate(incident, rows, timeline),
    history: timeline,
    rows,
    truncated: history.length > 100 || signals.length > 100,
  };
}

export async function incidentList(
  view,
  { project, service, minutes, end, page },
) {
  const start = end - minutes * 60000;
  const size = view === 'dashboard' ? 5 : 30;
  const alerts = view === 'alerts';
  const rows =
    await db`SELECT i.*, ${alerts ? db`e.at_ms` : db`i.last_ms`} AS time_ms
    FROM incidents i
    ${alerts ? db`JOIN incident_events e ON e.project=i.project AND e.incident_id=i.id AND e.alert` : db``}
    WHERE i.project=${project} AND (${service}='' OR ${service}=ANY(i.services))
    AND ${
      alerts
        ? db`e.at_ms BETWEEN ${start} AND ${end}`
        : db`i.start_ms<=${end} AND (i.updated_ms>=${start} OR i.status NOT IN ('Closed','Resolved'))`
    }
    ORDER BY ${alerts ? db`e.at_ms DESC` : db`(i.status IN ('Closed','Resolved')),i.updated_ms DESC`},i.id DESC
    LIMIT ${size + 1} OFFSET ${view === 'dashboard' ? 0 : page * size}`;
  return { rows: rows.slice(0, size), more: rows.length > size };
}
