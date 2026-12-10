import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from '../../../db.mjs';
import { digest } from '../../../lib/session';

export const config = { api: { bodyParser: { sizeLimit: '4kb' } } };
export default async function auth(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();
  if (req.headers.origin !== 'http://' + req.headers.host)
    return res.status(403).end();
  const { action } = req.query;
  const cookie = '; Path=/; HttpOnly; SameSite=Strict';
  if (action === 'logout') {
    if (req.cookies.session)
      await db`DELETE FROM web_sessions WHERE digest=${digest(req.cookies.session)}`;
    res.setHeader('Set-Cookie', 'session=; Max-Age=0' + cookie);
    return res.redirect(303, '/login');
  }
  if (!['login', 'register'].includes(action)) return res.status(404).end();
  const email = String(req.body?.email || '')
      .toLowerCase()
      .trim(),
    password = req.body?.password;
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 254 ||
    typeof password !== 'string' ||
    password.length < 12 ||
    Buffer.byteLength(password) > 72
  )
    return res.redirect(303, '/login?error=format');
  let user;
  if (action === 'register') {
    [user] =
      await db`INSERT INTO web_users(email,password_hash) VALUES(${email},${await bcrypt.hash(password, 12)})
      ON CONFLICT DO NOTHING RETURNING id`;
  } else {
    [user] =
      await db`SELECT id,password_hash FROM web_users WHERE email=${email}`;
    if (!user || !(await bcrypt.compare(password, user.password_hash)))
      user = null;
  }
  if (!user) return res.redirect(303, '/login?error=credentials');
  const token = randomBytes(32).toString('hex');
  await db`INSERT INTO web_sessions(digest,user_id,expires) VALUES(${digest(token)},${user.id},now()+interval '12 hours')`;
  res.setHeader('Set-Cookie', 'session=' + token + '; Max-Age=43200' + cookie);
  res.redirect(303, '/dashboard');
}
