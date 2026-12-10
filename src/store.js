// Document store: an in-memory working set with write-through persistence.
//   backend = JSON file (default, single instance)  |  PostgreSQL (DATABASE_URL set)
// The API stays synchronous for the engine (list/get/insert/update/touch/remove); writes are
// batched and flushed asynchronously. Changed rows are tracked explicitly (insert/update/touch/remove)
// and, for PostgreSQL, a periodic full diff catches any in-place mutation that was not touched.
const crypto = require('crypto');

// PostgreSQL when DATABASE_URL (a URL) or PGHOST (separate PG* variables — safe for any password) is set
const usePostgres = !!(process.env.DATABASE_URL || process.env.PGHOST);
const backend = usePostgres ? require('./persistence/postgres') : require('./persistence/json');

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
for (const c of COLLECTIONS) db[c] = [];
let ready = false;
let timer = null;
let flushing = Promise.resolve();
const dirty = new Map();    // "col\0id" -> col
const deleted = new Map();  // "col\0id" -> col
const hashes = new Map();   // "col\0id" -> hash of last saved JSON (postgres only)
const listeners = { saved: [] };
const rowCol = new WeakMap(); // row object -> collection (fast touch())

const newId = (prefix) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
const now = () => new Date().toISOString();
const clone = (o) => JSON.parse(JSON.stringify(o));
const key = (col, id) => `${col}\u0000${id}`;
const hashOf = (row) => crypto.createHash('sha1').update(JSON.stringify(row)).digest('base64');

function markDirty(col, row) { if (!row) return; const k = key(col, row.id); deleted.delete(k); dirty.set(k, col); persist(); }
function markDeleted(col, id) { const k = key(col, id); dirty.delete(k); deleted.set(k, col); hashes.delete(k); persist(); }
function persist() { if (ready && !timer) timer = setTimeout(() => { timer = null; flush().catch(() => {}); }, Number(process.env.FLUSH_MS || 150)); }

async function init() {
  if (ready) return;
  await backend.init();
  const loaded = await backend.load(COLLECTIONS);
  for (const c of COLLECTIONS) { db[c] = Array.isArray(loaded[c]) ? loaded[c] : []; for (const r of db[c]) rowCol.set(r, c); }
  if (backend.kind === 'postgres') for (const c of COLLECTIONS) for (const r of db[c]) hashes.set(key(c, r.id), hashOf(r));
  ready = true;
  migrate();
  if (backend.kind === 'postgres') {
    const iv = setInterval(() => { fullDiff(); }, Number(process.env.FULL_SYNC_MS || 30000));
    iv.unref();
  }
}

// v1/v2 data had no projects: move everything into a "Default project"
function migrate() {
  const orphan = SCOPED_COLLECTIONS.some((c) => db[c].some((r) => !r.projectId));
  if (!orphan) return;
  let p = db.projects[0];
  if (!p) { p = { id: newId('proj'), name: 'Default project', description: 'Migrated data', createdAt: now(), updatedAt: now() }; db.projects.push(p); rowCol.set(p, 'projects'); markDirty('projects', p); }
  for (const c of SCOPED_COLLECTIONS) for (const r of db[c]) if (!r.projectId) { r.projectId = p.id; markDirty(c, r); }
}

// Catch rows that were mutated in place without touch()
function fullDiff() {
  if (backend.kind !== 'postgres') return 0;
  let n = 0;
  for (const c of COLLECTIONS) for (const r of db[c]) {
    const k = key(c, r.id);
    if (dirty.has(k)) continue;
    if (hashes.get(k) !== hashOf(r)) { dirty.set(k, c); n++; }
  }
  if (n) persist();
  return n;
}

// Persist pending changes. Serialized; on failure the changes are re-queued.
function flush() {
  flushing = flushing.then(async () => {
    if (!dirty.size && !deleted.size) return;
    const ups = [...dirty.entries()]; const dels = [...deleted.entries()];
    dirty.clear(); deleted.clear();
    const upserts = [];
    const index = new Map();
    for (const [k, col] of ups) {
      if (!index.has(col)) index.set(col, new Map(db[col].map((r) => [r.id, r])));
      const row = index.get(col).get(k.split('\u0000')[1]);
      if (row) upserts.push({ col, row });
    }
    const deletes = dels.map(([k, col]) => ({ col, id: k.split('\u0000')[1] }));
    try {
      await backend.save({ upserts, deletes, db });
      if (backend.kind === 'postgres') for (const u of upserts) hashes.set(key(u.col, u.row.id), hashOf(u.row));
      for (const f of listeners.saved) { try { f({ upserts: upserts.map((u) => ({ col: u.col, id: u.row.id })), deletes }); } catch { /* ignore */ } }
    } catch (e) {
      console.error('[store] save failed, will retry:', e.message);
      for (const [k, col] of ups) if (!deleted.has(k)) dirty.set(k, col);
      for (const [k, col] of dels) if (!dirty.has(k)) deleted.set(k, col);
      setTimeout(() => flush().catch(() => {}), 2000).unref();
    }
  });
  return flushing;
}

function list(col, filter) {
  const rows = db[col] || [];
  return filter ? rows.filter(filter) : rows.slice();
}
function get(col, id) { return (db[col] || []).find((r) => r.id === id) || null; }
function insert(col, obj, prefix) {
  const row = { id: obj.id || newId(prefix || col.slice(0, 3)), ...obj, createdAt: now(), updatedAt: now() };
  db[col].push(row); rowCol.set(row, col); markDirty(col, row); return row;
}
function update(col, id, patch) {
  const row = get(col, id); if (!row) return null;
  Object.assign(row, patch, { id, updatedAt: now() }); markDirty(col, row); return row;
}
// Mark a row (mutated in place) as changed. Works for any collection.
function touch(row) {
  row.updatedAt = now();
  let c = rowCol.get(row);
  if (!c) { c = COLLECTIONS.find((x) => db[x].includes(row)); if (c) rowCol.set(row, c); }
  if (c) markDirty(c, row);
  return row;
}
function remove(col, id) {
  const i = (db[col] || []).findIndex((r) => r.id === id);
  if (i < 0) return false; db[col].splice(i, 1); markDeleted(col, id); return true;
}
function removeWhere(col, filter) {
  const gone = db[col].filter(filter);
  if (!gone.length) return 0;
  db[col] = db[col].filter((r) => !filter(r));
  for (const r of gone) markDeleted(col, r.id);
  return gone.length;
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
    removeWhere(c, (r) => r.projectId === projectId);
    for (const r of clean[c]) { const row = { ...r, projectId }; db[c].push(row); rowCol.set(row, c); markDirty(c, row); }
  }
}
function deleteProject(projectId) {
  for (const c of SCOPED_COLLECTIONS) removeWhere(c, (r) => r.projectId === projectId);
  remove('projects', projectId);
}
function isEmpty() { return db.projects.length === 0 && PROJECT_COLLECTIONS.every((c) => db[c].length === 0); }

// key/value settings (e.g. session secret)
function setting(k, init) {
  let s = db.settings.find((x) => x.key === k);
  if (!s && init !== undefined) { s = { id: newId('set'), key: k, value: typeof init === 'function' ? init() : init }; db.settings.push(s); rowCol.set(s, 'settings'); markDirty('settings', s); }
  return s ? s.value : undefined;
}

// ----- multi-instance support (used by ./cluster.js) -----
// Apply a row changed by another instance (row = null → deleted). Keeps object identity.
function applyRemote(col, id, row) {
  if (!db[col]) return;
  const k = key(col, id);
  if (dirty.has(k)) return; // we have newer local changes queued
  const i = db[col].findIndex((r) => r.id === id);
  if (!row) { if (i >= 0) db[col].splice(i, 1); hashes.delete(k); return; }
  if (i >= 0) { const cur = db[col][i]; for (const p of Object.keys(cur)) if (!(p in row)) delete cur[p]; Object.assign(cur, row); }
  else { db[col].push(row); rowCol.set(row, col); }
  hashes.set(k, hashOf(row));
}
async function refreshRows(items) {
  const rows = await backend.loadRows(items);
  const found = new Set(rows.map((r) => key(r.col, r.id)));
  for (const r of rows) applyRemote(r.col, r.id, r.row);
  for (const it of items) if (!found.has(key(it.col, it.id))) applyRemote(it.col, it.id, null);
}
// Read the freshest copy of a row matching `match` straight from the database and merge it in memory.
async function refreshOne(col, match) {
  const row = await backend.findOne(col, match);
  if (row) applyRemote(col, row.id, row);
  return row ? get(col, row.id) : null;
}
const onSaved = (f) => listeners.saved.push(f);

// Re-read everything from the backend (startup only, e.g. after waiting for another instance to bootstrap)
async function reload() {
  const loaded = await backend.load(COLLECTIONS);
  hashes.clear();
  for (const c of COLLECTIONS) {
    db[c] = Array.isArray(loaded[c]) ? loaded[c] : [];
    for (const r of db[c]) { rowCol.set(r, c); if (backend.kind === 'postgres') hashes.set(key(c, r.id), hashOf(r)); }
  }
  migrate();
}

async function close() { await flush(); await backend.close(); }

// JSON backend: also write synchronously on exit so nothing is lost
process.on('exit', () => { if (backend.kind === 'json' && ready && (dirty.size || deleted.size)) { try { backend.saveSync(db); } catch { /* ignore */ } } });

module.exports = {
  init, reload, flush, close, list, get, insert, update, touch, remove, removeWhere, newId, now, clone,
  exportProject, importProject, deleteProject, isEmpty, setting, applyRemote, refreshRows, refreshOne, onSaved, fullDiff,
  backend, isReady: () => ready, PROJECT_COLLECTIONS, SCOPED_COLLECTIONS,
};
