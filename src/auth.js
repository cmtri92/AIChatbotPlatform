// Users, password hashing, signed session tokens and role-based access control.
const crypto = require('crypto');
const store = require('./store');

const ROLES = ['admin', 'builder', 'agent', 'viewer'];
const ROLE_INFO = {
  admin: 'Everything, including users and projects',
  builder: 'Build & deploy: agents, flows, NLU, knowledge, endpoints, snapshots, simulator; plus inbox',
  agent: 'Live agent: inbox, conversations and contact profiles; read-only elsewhere',
  viewer: 'Read-only access to everything except users',
};
const SESSION_HOURS = Number(process.env.SESSION_HOURS || 12);

// ----- passwords (scrypt) -----
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`;
}
function verifyPassword(pw, hash) {
  const [alg, salt, h] = String(hash || '').split('$');
  if (alg !== 'scrypt' || !salt || !h) return false;
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(String(pw), salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ----- stateless signed tokens: base64url(payload).hmac -----
const secret = () => process.env.SESSION_SECRET || store.setting('sessionSecret', () => crypto.randomBytes(32).toString('hex'));
const b64 = (s) => Buffer.from(s).toString('base64url');
function sign(payload) {
  const body = b64(JSON.stringify(payload));
  return `${body}.${crypto.createHmac('sha256', secret()).update(body).digest('base64url')}`;
}
function verify(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const expect = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString()); return p.exp > Date.now() ? p : null; } catch { return null; }
}

function publicUser(u) { const { passwordHash, ...rest } = u; return rest; }

function login(email, password) {
  const u = store.list('users', (x) => x.email.toLowerCase() === String(email || '').trim().toLowerCase())[0];
  if (!u || u.disabled || !verifyPassword(password, u.passwordHash)) return null;
  u.lastLogin = store.now(); store.touch(u);
  // tokenVersion lets admins revoke all sessions of a user (password change, disable)
  return { token: sign({ uid: u.id, v: u.tokenVersion || 0, exp: Date.now() + SESSION_HOURS * 3600e3 }), user: publicUser(u) };
}

// Resolve a request's bearer token to a user. ADMIN_TOKEN works as an API key with admin role.
function authenticate(token) {
  if (!token) return null;
  const apiKey = process.env.ADMIN_TOKEN || 'admin';
  if (token.length === apiKey.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(apiKey))) {
    return { id: 'api', name: 'API token', email: 'api', role: 'admin', api: true };
  }
  const p = verify(token); if (!p) return null;
  const u = store.get('users', p.uid);
  if (!u || u.disabled || (u.tokenVersion || 0) !== p.v) return null;
  return publicUser(u);
}

// ----- permissions -----
// path is relative to /api, e.g. "/flows/flow_1"
function can(role, method, path) {
  if (role === 'admin') return true;
  const read = method === 'GET';
  if (path.startsWith('/users') || path.startsWith('/audit')) return false;
  if (path.startsWith('/projects')) return read; // only admins create/rename/delete projects
  if (role === 'builder') return true;
  if (role === 'agent') {
    if (read) return !path.startsWith('/export');
    return /^\/conversations\/[^/]+\/(reply|takeover|release|close|assign|note|copilot\/(suggest|summary))$/.test(path) || /^\/profiles\/[^/]+$/.test(path) && method === 'PUT';
  }
  if (role === 'viewer') return read && !path.startsWith('/export');
  return false;
}

// First start: create the initial admin user
function ensureAdmin() {
  if (store.list('users').length) return;
  const email = process.env.ADMIN_EMAIL || 'admin@mychatbot.local';
  const password = process.env.ADMIN_PASSWORD || process.env.ADMIN_TOKEN || 'admin';
  store.insert('users', { email, name: 'Administrator', role: 'admin', passwordHash: hashPassword(password), tokenVersion: 0 }, 'user');
  console.log(`Created admin user ${email} (password from ADMIN_PASSWORD / ADMIN_TOKEN, default "admin")`);
}

module.exports = { secret, ROLES, ROLE_INFO, hashPassword, verifyPassword, login, authenticate, can, ensureAdmin, publicUser };
