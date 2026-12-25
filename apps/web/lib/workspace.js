import { db } from '../db.mjs';
import { viewer } from './session';
import { load } from './telemetry';
import {
  incidentDetail,
  incidentList,
  latestReport,
} from './incidentQueries.mjs';

export async function workspace({ req, res, params, query }) {
  res.setHeader('Cache-Control', 'private, no-store');
  const user = await viewer(req);
  if (!user) return { redirect: { destination: '/login', permanent: false } };
  const [view = 'dashboard', detail = '', ...extra] = params?.view || [];
  const trace = view === 'traces' ? detail : '';
  const incidentId = view === 'incidents' ? detail : '';
  if (
    extra.length ||
    ![
      'dashboard',
      'services',
      'topology',
      'anomalies',
      'incidents',
      'alerts',
      'logs',
      'traces',
    ].includes(view) ||
    (detail && !trace && !incidentId) ||
    (trace && !/^[a-f0-9]{32}$/.test(trace)) ||
    (incidentId && !/^[1-9]\d{0,17}$/.test(incidentId))
  )
    return { notFound: true };
  const memberships =
    await db`SELECT project,manage_incidents FROM project_members WHERE user_id=${user.id} ORDER BY project`;
  const projects = memberships.map((r) => r.project);
  const project = query.project ?? projects[0] ?? '';
  if (!projects.includes(project) && (project || projects.length || detail))
    return { notFound: true };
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
    if (incidentId) {
      data = await incidentDetail(project, incidentId);
      if (!data) return { notFound: true };
      data.report = await latestReport(project, incidentId);
      data.canManage = memberships.find(
        (m) => m.project === project,
      ).manage_incidents;
    } else if (project && ['incidents', 'alerts'].includes(view)) {
      data = await incidentList(view, f);
      data.services =
        await db`SELECT DISTINCT unnest(services) AS service FROM incidents
        WHERE project=${project} ORDER BY service LIMIT 500`;
    } else if (project) {
      data = await load(view, trace, f);
      if (view === 'dashboard') data.incidents = await incidentList(view, f);
    }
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
