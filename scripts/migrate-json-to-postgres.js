// Copy a JSON-file database (data/db.json) into PostgreSQL.
//   DATABASE_URL=postgres://user:pass@host:5432/db node scripts/migrate-json-to-postgres.js [data/db.json] [--force]
// In Docker:  docker compose cp data/db.json mychatbot:/tmp/db.json
//             docker compose exec mychatbot node scripts/migrate-json-to-postgres.js /tmp/db.json
const fs = require('fs');
const path = require('path');

(async () => {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const file = args.find((a) => !a.startsWith('--')) || process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'db.json');
  if (!process.env.DATABASE_URL && !process.env.PGHOST) { console.error('Set DATABASE_URL (or PGHOST/PGUSER/PGPASSWORD/PGDATABASE)'); process.exit(1); }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const pg = require('../src/persistence/postgres');
  await pg.init();
  const { rows } = await pg.pool().query('SELECT count(*)::int AS n FROM documents');
  if (rows[0].n > 0 && !force) { console.error(`The database already has ${rows[0].n} documents. Re-run with --force to merge/overwrite.`); await pg.close(); process.exit(1); }
  const upserts = [];
  for (const [col, list] of Object.entries(data)) if (Array.isArray(list)) for (const row of list) if (row && row.id) upserts.push({ col, row });
  for (let i = 0; i < upserts.length; i += 1000) await pg.save({ upserts: upserts.slice(i, i + 1000), deletes: [] });
  console.log(`Imported ${upserts.length} documents from ${file} into PostgreSQL.`);
  console.log('Note: data without a project is moved to "Default project" on the next app start.');
  await pg.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
