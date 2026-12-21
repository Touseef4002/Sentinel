import { db } from '../db.mjs';
import { viewer } from './session';
import { load } from './telemetry';

export async function workspace({ req, res, params, query }) {
  res.setHeader('Cache-Control', 'private, no-store');
  const user = await viewer(req);
  if (!user) return { redirect: { destination: '/login', permanent: false } };
  const [view = 'dashboard', trace = '', ...extra] = params?.view || [];
  if (
    extra.length ||
    ![
      'dashboard',
      'services',
      'topology',
      'anomalies',
      'logs',
      'traces',
    ].includes(view) ||
    (trace && (view !== 'traces' || !/^[a-f0-9]{32}$/.test(trace)))
  )
    return { notFound: true };
  const projects = (
    await db`SELECT project FROM project_members WHERE user_id=${user.id} ORDER BY project`
  ).map((r) => r.project);
  const project = query.project ?? projects[0] ?? '';
  if (project && !projects.includes(project)) return { notFound: true };
  const now = Date.now();
  const f = {
    project,
    minutes: Number(query.minutes ?? 60),
    end: Number(query.end ?? now),
    page: Number(query.page ?? 0),
    cursor: query.cursor ?? '',
    direction: query.direction ?? 'next',
    service: query.service ?? '',
    q: query.q ?? '',
    severity: Number(query.severity ?? 0),
    trace: query.trace ?? '',
  };
  if (
    ![15, 60, 360, 1440].includes(f.minutes) ||
    !Number.isSafeInteger(f.end) ||
    f.end > now + 5000 ||
    f.end < now - 7 * 86400000 ||
    !Number.isInteger(f.page) ||
    f.page < 0 ||
    f.page > 333 ||
    typeof f.cursor !== 'string' ||
    (f.cursor && !/^\d{1,19}:[a-f0-9]{32,64}$/.test(f.cursor)) ||
    !['next', 'previous'].includes(f.direction) ||
    ![0, 1, 5, 9, 13, 17, 21].includes(f.severity) ||
    typeof f.q !== 'string' ||
    f.q.length > 200 ||
    typeof f.service !== 'string' ||
    f.service.length > 256 ||
    typeof f.trace !== 'string' ||
    (f.trace && !/^[a-f0-9]{32}$/.test(f.trace))
  ) {
    res.statusCode = 400;
    return { props: { error: 'Invalid filter or expired time window.' } };
  }
  let data = { rows: [], services: [] };
  try {
    if (project) data = await load(view, trace, f);
  } catch (error) {
    console.error('Workspace read failed', view, error.message);
    res.statusCode = 503;
    return {
      props: { error: 'Telemetry is temporarily unavailable. Try again.' },
    };
  }
  if (trace && !data.rows.length) return { notFound: true };
  return { props: { view, trace, projects, f, data, email: user.email } };
}
