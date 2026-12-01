/**
 * Applies the SQL under `sql/` to the configured database.
 *
 * `npm run migrate` in `server/`. Migrations are plain SQL files applied in filename order, with
 * each file idempotent (`IF NOT EXISTS`, `CREATE OR REPLACE`), so re-running is safe and this
 * stays a script rather than a framework. When the schema outgrows that, this is the file that
 * grows a `schema_migrations` table - not a reason to adopt one now.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig } from './config.js';
import { createPool } from './db.js';

const here = dirname(fileURLToPath(import.meta.url));
const sqlDirectory = join(here, '..', 'sql');

async function main(): Promise<void> {
  const config = readConfig();
  const pool = createPool(config.databaseUrl);
  try {
    const files = (await readdir(sqlDirectory)).filter((name) => name.endsWith('.sql')).sort();
    if (files.length === 0) {
      console.log('No migrations found.');
      return;
    }
    for (const file of files) {
      const sql = await readFile(join(sqlDirectory, file), 'utf8');
      console.log(`Applying ${file}...`);
      await pool.query(sql);
    }
    console.log(`Applied ${files.length} migration(s).`);
  } finally {
    await pool.end();
  }
}

await main();
