// PostgreSQL backend: every document is a JSONB row in one table, keyed by (collection, id).
// Writes are batched upserts/deletes in a transaction. Schema is migrated automatically.
const { Pool } = require('pg');

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS documents (
     collection  text        NOT NULL,
     id          text        NOT NULL,
     project_id  text,
     data        jsonb       NOT NULL,
     updated_at  timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (collection, id)
   )`,
  `CREATE INDEX IF NOT EXISTS documents_project_idx ON documents (collection, project_id)`,
  `CREATE INDEX IF NOT EXISTS documents_conv_lookup_idx ON documents ((data->>'endpointId'), (data->>'externalId')) WHERE collection = 'conversations'`,
  `CREATE INDEX IF NOT EXISTS documents_updated_idx ON documents (collection, updated_at)`,
];

let pool = null;

module.exports = {
  kind: 'postgres',
  async init() {
    if (pool) { await pool.end().catch(() => {}); pool = null; }
    const ssl = /sslmode=require|ssl=true/.test(process.env.DATABASE_URL || '') || process.env.PGSSL === 'true' ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED !== 'false' } : undefined;
    // DATABASE_URL, or the standard PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE variables (no URL-encoding needed)
    const cfg = process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {};
    if (cfg.connectionString) {
      let u; try { u = new URL(cfg.connectionString); } catch { u = null; }
      // a raw '#', '@', '/' or '?' in the password silently breaks the URL (e.g. host becomes part of the password)
      if (!u || u.hash || !u.hostname || (u.password && /[@/]/.test(decodeURIComponent(u.hostname)))) {
        throw new Error('DATABASE_URL is not valid — the password probably contains special characters (# @ / ? %). URL-encode them, or use PGHOST/PGUSER/PGPASSWORD/PGDATABASE instead (docker-compose.yml does this for you).');
      }
    }
    pool = new Pool({ ...cfg, max: Number(process.env.PG_POOL_SIZE || 10), ssl, connectionTimeoutMillis: 10000 });
    pool.on('error', (e) => console.error('[postgres]', e.message));
    const c = await pool.connect();
    try {
      await c.query('SELECT pg_advisory_lock(424242)'); // one instance migrates at a time
      await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (version int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
      const { rows } = await c.query('SELECT coalesce(max(version), 0) AS v FROM schema_migrations');
      for (let v = Number(rows[0].v); v < MIGRATIONS.length; v++) {
        await c.query(MIGRATIONS[v]);
        await c.query('INSERT INTO schema_migrations (version) VALUES ($1)', [v + 1]);
      }
    } finally { await c.query('SELECT pg_advisory_unlock(424242)').catch(() => {}); c.release(); }
  },
  async load(collections) {
    const db = {};
    for (const col of collections) db[col] = [];
    const { rows } = await pool.query('SELECT collection, data FROM documents');
    for (const r of rows) (db[r.collection] ||= []).push(r.data);
    return db;
  },
  async save({ upserts, deletes }) {
    if (!upserts.length && !deletes.length) return;
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      for (let i = 0; i < upserts.length; i += 200) {
        const chunk = upserts.slice(i, i + 200);
        const vals = []; const params = [];
        chunk.forEach((u, k) => { vals.push(`($${k * 4 + 1}, $${k * 4 + 2}, $${k * 4 + 3}, $${k * 4 + 4}::jsonb, now())`); params.push(u.col, u.row.id, u.row.projectId || null, JSON.stringify(u.row)); });
        await c.query(`INSERT INTO documents (collection, id, project_id, data, updated_at) VALUES ${vals.join(',')}
          ON CONFLICT (collection, id) DO UPDATE SET data = EXCLUDED.data, project_id = EXCLUDED.project_id, updated_at = now()`, params);
      }
      for (const d of deletes) await c.query('DELETE FROM documents WHERE collection = $1 AND id = $2', [d.col, d.id]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  },
  async loadRows(items) {
    if (!items.length) return [];
    const params = []; const conds = items.map((it, i) => { params.push(it.col, it.id); return `(collection = $${i * 2 + 1} AND id = $${i * 2 + 2})`; });
    const { rows } = await pool.query(`SELECT collection, id, data FROM documents WHERE ${conds.join(' OR ')}`, params);
    return rows.map((r) => ({ col: r.collection, id: r.id, row: r.data }));
  },
  // Fresh read of a conversation by endpoint + external id (used under the conversation lock)
  async findOne(col, match) {
    const { rows } = await pool.query('SELECT data FROM documents WHERE collection = $1 AND data @> $2::jsonb ORDER BY updated_at DESC LIMIT 1', [col, JSON.stringify(match)]);
    return rows[0]?.data || null;
  },
  async ping() { await pool.query('SELECT 1'); return true; },
  async close() { if (pool) await pool.end(); },
  pool: () => pool,
};
