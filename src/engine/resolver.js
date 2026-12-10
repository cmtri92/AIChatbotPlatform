// Runtime resolver: where the engine reads flows / agents / lexicons / knowledge from.
// - live: the editable (draft) project in the store
// - snapshot: a frozen, published version — endpoints bound to a snapshot run it, so builders
//   can keep editing without affecting production (Cognigy-style "deploy snapshot to endpoint").
const { AsyncLocalStorage } = require('async_hooks');
const store = require('../store');

const RUNTIME_COLLECTIONS = new Set(store.PROJECT_COLLECTIONS);
const als = new AsyncLocalStorage();
const live = { kind: 'live', get: (c, id) => store.get(c, id), list: (c, f) => store.list(c, f) };
const cache = new Map(); // snapshotId -> resolver (snapshots are immutable)

function snapshotResolver(snapshotId) {
  if (cache.has(snapshotId)) return cache.get(snapshotId);
  const snap = store.get('snapshots', snapshotId);
  if (!snap) return null;
  const idx = {};
  for (const [c, rows] of Object.entries(snap.data || {})) idx[c] = new Map(rows.map((r) => [r.id, r]));
  const r = {
    kind: 'snapshot', snapshotId, name: snap.name,
    // runtime data comes from the snapshot; everything else (conversations, profiles…) stays live
    get: (c, id) => (RUNTIME_COLLECTIONS.has(c) ? idx[c]?.get(id) || null : store.get(c, id)),
    list: (c, f) => (RUNTIME_COLLECTIONS.has(c) ? [...(idx[c]?.values() || [])].filter(f || (() => true)) : store.list(c, f)),
  };
  if (cache.size > 50) cache.clear();
  cache.set(snapshotId, r);
  return r;
}

const R = () => als.getStore() || live;
function runWith(snapshotId, fn) {
  const r = snapshotId ? snapshotResolver(snapshotId) : live;
  if (!r) throw new Error('Deployed snapshot not found — redeploy the endpoint');
  return als.run(r, fn);
}
const forget = (snapshotId) => cache.delete(snapshotId);

module.exports = { R, runWith, forget };
