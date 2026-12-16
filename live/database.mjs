import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function applyMigrations(db, directory = 'drizzle') {
  const names = readdirSync(directory).filter(name=>/^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort();
  if (!names.length || new Set(names.map(name=>name.slice(0,4))).size!==names.length)
    throw Error('Missing or ambiguous database migration files.');
  db.exec('PRAGMA busy_timeout=5000');
  db.exec('CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY)');
  for (const applied of db.prepare('SELECT name FROM migrations').all()) {
    if (!names.includes(applied.name)) throw Error('Database uses migrations not present in this release. Do not downgrade in place.');
  }
  const applied = db.prepare('SELECT 1 AS present FROM migrations WHERE name=?');
  const record = db.prepare('INSERT INTO migrations(name) VALUES(?)');
  for (const name of names) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Check under the write lock: another process may have won the race.
      if (!applied.get(name)) {
        db.exec(readFileSync(join(directory,name),'utf8'));
        record.run(name);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${name} rolled back.`, { cause:error });
    }
  }
}
