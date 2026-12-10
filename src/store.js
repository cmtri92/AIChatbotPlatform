// Simple durable JSON document store. Swap for Postgres/Mongo in production —
// every access goes through this module, so only this file needs replacing.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'db.json');
const COLLECTIONS = [
  'agents', 'flows', 'endpoints', 'knowledgeStores', 'knowledgeSources',
  'conversations', 'snapshots', 'lexicons', 'profiles',
];
// Collections that make up a "project" (used by snapshots / export)
const PROJECT_COLLECTIONS = ['agents', 'flows', 'endpoints', 'knowledgeStores', 'knowledgeSources', 'lexicons'];

let db = {};
let timer = null;

function load() {
  try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { db = {}; }
  for (const c of COLLECTIONS) if (!Array.isArray(db[c])) db[c] = [];
}

function flush() {
  clearTimeout(timer); timer = null;
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DATA_FILE);
}
function persist() { if (!timer) timer = setTimeout(flush, 150); }

const newId = (prefix) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
const now = () => new Date().toISOString();
const clone = (o) => JSON.parse(JSON.stringify(o));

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

function exportProject() {
  const out = {}; for (const c of PROJECT_COLLECTIONS) out[c] = clone(db[c]); return out;
}
function importProject(data) {
  for (const c of PROJECT_COLLECTIONS) if (Array.isArray(data[c])) db[c] = clone(data[c]);
  persist();
}
function isEmpty() { return PROJECT_COLLECTIONS.every((c) => db[c].length === 0); }

load();
process.on('exit', () => { if (timer) flush(); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { if (timer) flush(); process.exit(0); });

module.exports = { list, get, insert, update, touch, remove, newId, now, clone, exportProject, importProject, isEmpty, flush };
