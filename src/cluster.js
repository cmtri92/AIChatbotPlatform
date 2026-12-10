// Horizontal scaling with Redis (REDIS_URL). Without Redis everything works on a single instance.
//  - event bus bridge: realtime events (webchat SSE, console inbox) reach every instance
//  - change notifications: rows saved by one instance are reloaded by the others
//  - distributed locks: one instance at a time processes a given conversation
//  - rate limiting and "run once" jobs shared across instances
const crypto = require('crypto');

const enabled = !!process.env.REDIS_URL;
const instanceId = crypto.randomBytes(6).toString('hex');
const BRIDGED = new Set(['message', 'conversation']);
const UNLOCK = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
let cmd = null, sub = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let started = false;
async function init(store, bus) {
  if (!enabled || started) return;
  const Redis = require('ioredis');
  if (cmd) { cmd.disconnect(); sub.disconnect(); }
  const opts = { maxRetriesPerRequest: 3, enableReadyCheck: true, lazyConnect: true };
  cmd = new Redis(process.env.REDIS_URL, opts);
  sub = new Redis(process.env.REDIS_URL, opts);
  for (const c of [cmd, sub]) c.on('error', (e) => console.error('[redis]', e.message));
  try { new URL(process.env.REDIS_URL); } catch { throw new Error('REDIS_URL is not a valid URL'); }
  await cmd.connect(); await sub.connect();
  await sub.subscribe('mcb:bus', 'mcb:changes');

  // 1) bridge the in-process event bus
  const localEmit = bus.emit.bind(bus);
  bus.emit = (ev, payload) => {
    const r = localEmit(ev, payload);
    if (BRIDGED.has(ev) && !(payload && payload.__remote)) cmd.publish('mcb:bus', JSON.stringify({ o: instanceId, ev, p: payload })).catch(() => {});
    return r;
  };

  // 2) publish what we saved; reload what others saved
  store.onSaved(({ upserts, deletes }) => {
    if (upserts.length || deletes.length) cmd.publish('mcb:changes', JSON.stringify({ o: instanceId, up: upserts, del: deletes })).catch(() => {});
  });
  let pending = []; let scheduled = false;
  const drain = async () => {
    scheduled = false;
    const items = pending; pending = [];
    for (let i = 0; i < items.length; i += 200) await store.refreshRows(items.slice(i, i + 200)).catch((e) => console.error('[cluster] refresh', e.message));
  };

  sub.on('message', (channel, raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.o === instanceId) return;
    if (channel === 'mcb:bus') localEmit(m.ev, { ...m.p, __remote: true });
    if (channel === 'mcb:changes') {
      for (const d of m.del || []) store.applyRemote(d.col, d.id, null);
      pending.push(...(m.up || []));
      if (!scheduled) { scheduled = true; setImmediate(drain); }
    }
  });
  started = true;
  console.log(`[cluster] Redis connected — instance ${instanceId}`);
}

// Serialize work on a key: always within this process, and across instances when Redis is on.
const localChains = new Map();
async function withLock(key, fn, { ttlMs = 15000, waitMs = 10000 } = {}) {
  const prev = localChains.get(key) || Promise.resolve();
  let release; const mine = new Promise((r) => { release = r; });
  const chain = prev.then(() => mine);
  localChains.set(key, chain);
  await prev;
  try {
    if (!enabled) return await fn();
    const k = `mcb:lock:${key}`; const token = crypto.randomBytes(8).toString('hex');
    const deadline = Date.now() + waitMs;
    while (!(await cmd.set(k, token, 'PX', ttlMs, 'NX'))) {
      if (Date.now() > deadline) { const e = new Error('Busy — please try again'); e.status = 503; throw e; }
      await sleep(30);
    }
    try { return await fn(); } finally { await cmd.eval(UNLOCK, 1, k, token).catch(() => {}); }
  } finally {
    release();
    if (localChains.get(key) === chain) localChains.delete(key);
  }
}

// Fixed-window rate limit. Returns { allowed, remaining, resetMs }.
const localHits = new Map();
async function hit(key, limit, windowSec) {
  if (enabled) {
    const k = `mcb:rl:${key}:${Math.floor(Date.now() / (windowSec * 1000))}`;
    const n = await cmd.incr(k);
    if (n === 1) await cmd.pexpire(k, windowSec * 1000);
    return { allowed: n <= limit, remaining: Math.max(0, limit - n) };
  }
  const now = Date.now(); const e = localHits.get(key);
  if (!e || e.reset < now) { localHits.set(key, { n: 1, reset: now + windowSec * 1000 }); if (localHits.size > 50000) localHits.clear(); return { allowed: true, remaining: limit - 1 }; }
  e.n++; return { allowed: e.n <= limit, remaining: Math.max(0, limit - e.n) };
}
function rateLimit({ name, limit, windowSec, keyFn }) {
  return async (req, res, next) => {
    if (!limit) return next();
    try {
      const r = await hit(`${name}:${keyFn ? keyFn(req) : req.ip}`, limit, windowSec);
      res.set('RateLimit-Limit', String(limit)); res.set('RateLimit-Remaining', String(r.remaining));
      if (!r.allowed) { res.set('Retry-After', String(windowSec)); return res.status(429).json({ error: 'Too many requests — slow down' }); }
    } catch (e) { console.error('[ratelimit]', e.message); }
    next();
  };
}

// Run a job on one instance only (leader by lock). Without Redis it always runs.
async function runExclusive(name, ttlMs, fn) {
  if (!enabled) return fn();
  const ok = await cmd.set(`mcb:job:${name}`, instanceId, 'PX', ttlMs, 'NX');
  if (ok) return fn();
  return null;
}

async function ping() { if (!enabled) return true; return (await cmd.ping()) === 'PONG'; }
async function close() { if (!enabled) return; await Promise.allSettled([sub.quit(), cmd.quit()]); }

module.exports = { enabled, instanceId, init, withLock, rateLimit, hit, runExclusive, ping, close };
