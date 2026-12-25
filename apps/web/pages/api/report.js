import { db } from '../../db.mjs';
import { viewer } from '../../lib/session';
import { latestReport } from '../../lib/incidentQueries.mjs';

export default async function report(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).end();
  const user = await viewer(req);
  if (!user) return res.status(401).end();
  const { project, id } = req.query;
  if (
    typeof project !== 'string' ||
    typeof id !== 'string' ||
    !/^[1-9]\d{0,17}$/.test(id)
  )
    return res.status(400).end();
  const [member] =
    await db`SELECT 1 FROM project_members WHERE project=${project} AND user_id=${user.id}`;
  if (!member) return res.status(404).end();
  const result = await latestReport(project, id);
  if (!result) return res.status(404).end();
  res.json(result);
}
