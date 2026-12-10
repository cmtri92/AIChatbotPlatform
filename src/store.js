// Simple durable JSON document store. Swap for Postgres/Mongo in production —
// every access goes through this module, so only this file needs replacing.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'db.json');
const COLLECTIONS = [
  'projects', 'users', 'settings', 'audit',
  'agents', 'flows', 'endpoints', 'knowledgeStores', 'knowledgeSources', 'lexicons',
  'conversations', 'profiles', 'snapshots', 'simulations', 'simulationRuns', 'cannedResponses', 'xappSessions',
];
// What a project "is" (snapshots, export/import, publishing)
const PROJECT_COLLECTIONS = ['agents', 'flows', 'endpoints', 'knowledgeStores', 'knowledgeSources', 'lexicons', 'cannedResponses'];
// Everything that belongs to a project (deleted with it)
const SCOPED_COLLECTIONS = [...PROJECT_COLLECTIONS, 'conversations', 'profiles', 'snapshots', 'simulations', 'simulationRuns', 'xappSessions'];

let db = {};
let timer = null;

const newId = (prefix) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
const now = () => new Date().toISOString();
const clone = (o) => JSON.parse(JSON.stringify(o));

function load() {
  try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { db = {}; }
  for (const c of COLLECTIONS) if (!Array.isArray(db[c])) db[c] = [];
  migrate();
}

// v1/v2 data had no projects: move everything into a "Default project"
function migrate() {
  const orphan = SCOPED_COLLECTIONS.some((c) => db[c].some((r) => !r.projectId));
  if (!orphan) return;
  let p = db.projects[0];
  if (!p) { p = { id: newId('proj'), name: 'Default project', description: 'Migrated data', createdAt: now(), updatedAt: now() }; db.projects.push(p); }
  for (const c of SCOPED_COLLECTIONS) for (const r of db[c]) if (!r.projectId) r.projectId = p.id;
  persist();
}

function flush() {
  clearTimeout(timer); timer = null;
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DATA_FILE);
}
function persist() { if (!timer) timer = setTimeout(flush, 150); }

function list(col, filter) {
  const rows = db[col] || [];
  return filter ? rows.filter(filter) : rows.slice();
}
function get(col, id) { return (db[col] || []).find((r) => r.id === id) || null; }
function insert(col, obj, prefix) {
  const row = { id: obj.id || newId(prefix || col.slice(0, 3)), ...obj, createdAt: now(), updatedAt: now() };
  db[col].push(row); persist(); return row;
}
function update(col, id, patch) {
  const row = get(col, id); if (!row) return null;
  Object.assign(row, patch, { id, updatedAt: now() }); persist(); return row;
}
function touch(row) { row.updatedAt = now(); persist(); return row; }
function remove(col, id) {
  const i = (db[col] || []).findIndex((r) => r.id === id);
  if (i < 0) return false; db[col].splice(i, 1); persist(); return true;
}
function removeWhere(col, filter) {
  const before = db[col].length; db[col] = db[col].filter((r) => !filter(r));
  if (db[col].length !== before) persist(); return before - db[col].length;
}

// ----- project packages (snapshots, export/import) -----
function exportProject(projectId) {
  const out = {};
  for (const c of PROJECT_COLLECTIONS) out[c] = clone(db[c].filter((r) => r.projectId === projectId));
  return out;
}
// Replace a project's resources with `data`. Ids that already exist in OTHER projects are
// re-generated (and every reference to them rewritten) so packages can be copied between projects.
function importProject(projectId, data) {
  const taken = new Set();
  for (const c of PROJECT_COLLECTIONS) for (const r of db[c]) if (r.projectId !== projectId) taken.add(r.id);
  let json = JSON.stringify(Object.fromEntries(PROJECT_COLLECTIONS.map((c) => [c, Array.isArray(data[c]) ? data[c] : []])));
  for (const c of PROJECT_COLLECTIONS) for (const r of (data[c] || [])) {
    if (r && r.id && taken.has(r.id)) {
      const nu = newId(String(r.id).split('_')[0] || c.slice(0, 3));
      json = json.split(JSON.stringify(r.id)).join(JSON.stringify(nu)); // exact string-value matches only
    }
  }
  const clean = JSON.parse(json);
  for (const c of PROJECT_COLLECTIONS) {
    db[c] = db[c].filter((r) => r.projectId !== projectId);
    for (const r of clean[c]) db[c].push({ ...r, projectId });
  }
  persist();
}
function deleteProject(projectId) {
  for (const c of SCOPED_COLLECTIONS) removeWhere(c, (r) => r.projectId === projectId);
  remove('projects', projectId);
}
function isEmpty() { return db.projects.length === 0 && PROJECT_COLLECTIONS.every((c) => db[c].length === 0); }

// key/value settings (e.g. session secret)
function setting(key, init) {
  let s = db.settings.find((x) => x.key === key);
  if (!s && init !== undefined) { s = { id: newId('set'), key, value: typeof init === 'function' ? init() : init }; db.settings.push(s); persist(); }
  return s ? s.value : undefined;
}

load();
process.on('exit', () => { if (timer) flush(); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { if (timer) flush(); process.exit(0); });

module.exports = { list, get, insert, update, touch, remove, removeWhere, newId, now, clone, exportProject, importProject, deleteProject, isEmpty, flush, setting, PROJECT_COLLECTIONS, SCOPED_COLLECTIONS };
