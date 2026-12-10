import { createHash } from 'node:crypto';
import { db } from '../db.mjs';

export const digest = (value) =>
  createHash('sha256').update(value).digest('hex');
export async function viewer(req) {
  const token = req.cookies.session;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const [user] =
    await db`SELECT u.id, u.email FROM web_sessions s JOIN web_users u ON u.id=s.user_id
    WHERE s.digest=${digest(token)} AND s.expires > now()`;
  return user;
}
