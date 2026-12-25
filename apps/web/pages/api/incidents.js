import { db } from '../../db.mjs';
import { viewer } from '../../lib/session';
import { transitions } from '../../lib/incidents.mjs';

export const config = { api: { bodyParser: { sizeLimit: '4kb' } } };
export default async function update(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();
  if (req.headers.origin !== 'http://' + req.headers.host)
    return res.status(403).end();
  const user = await viewer(req);
  if (!user) return res.status(401).end();
  const { project, id, version, action } = req.body ?? {};
  if (
    typeof project !== 'string' ||
    typeof id !== 'string' ||
    !/^[1-9]\d{0,17}$/.test(id) ||
    typeof version !== 'string' ||
    !/^\d{1,9}$/.test(version) ||
    typeof action !== 'string'
  )
    return res.status(400).end();
  const result = await db.begin(async (sql) => {
    const [incident] = await sql`SELECT i.status,i.version FROM incidents i
      JOIN project_members m ON m.project=i.project
      WHERE i.project=${project} AND i.id=${id} AND m.user_id=${user.id} AND m.manage_incidents FOR UPDATE OF i FOR SHARE OF m`;
    if (!incident) return 404;
    const options = transitions[incident.status];
    if (String(incident.version) !== version) return 409;
    if (action === 'Analyze') {
      await sql`INSERT INTO ai_reports(project,incident_id)
        SELECT ${project}::text,${id}::bigint WHERE NOT EXISTS (
          SELECT 1 FROM ai_reports WHERE project=${project} AND incident_id=${id} AND report IS NULL)`;
      return 202;
    }
    if (!Object.hasOwn(options, action)) return 409;
    const status = options[action],
      now = Date.now();
    await sql`UPDATE incidents SET status=${status},version=version+1,updated_ms=${now}
      WHERE project=${project} AND id=${id}`;
    await sql`INSERT INTO incident_events(project,incident_id,version,at_ms,action,actor_id,details)
      VALUES (${project},${id},${incident.version + 1},${now},${action},${user.id},${sql.json({ status })})`;
    return 303;
  });
  if (result === 202 || result === 404) return res.status(result).end();
  if (result === 409)
    return res
      .status(409)
      .send(
        'Incident changed or action unavailable. Refresh the incident before trying again.',
      );
  res.redirect(
    303,
    '/incidents/' + id + '?' + new URLSearchParams({ project }),
  );
}
