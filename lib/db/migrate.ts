import fs from 'node:fs';
import path from 'node:path';
import type { Database } from 'better-sqlite3';

// Forward-only migrations. Files are named `<4-digit version>_<name>.sql`, for example `0001_init.sql`.
// The database version is stored in `PRAGMA user_version`.

const FILE_PATTERN = /^(\d{4})_[A-Za-z0-9_-]+\.sql$/;

/** Default migrations folder. Resolved from the working directory so it also works once bundled. */
export function defaultMigrationsDir(): string {
  return path.join(process.cwd(), 'lib', 'db', 'migrations');
}

interface Migration {
  version: number;
  file: string;
  sql: string;
}

function loadMigrations(dir: string): Migration[] {
  const migrations: Migration[] = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith('.sql')) continue;
    const match = FILE_PATTERN.exec(file);
    if (!match) {
      throw new Error(`Invalid migration file name: ${file}. Expected NNNN_name.sql.`);
    }
    migrations.push({
      version: Number(match[1]),
      file,
      sql: fs.readFileSync(path.join(dir, file), 'utf8'),
    });
  }
  // Versions must be 1, 2, 3, ... with no gaps or repeats.
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(`Migration ${m.file} has version ${m.version}. Expected ${i + 1}.`);
    }
  });
  return migrations;
}

/**
 * Applies every migration newer than `PRAGMA user_version`, all inside one transaction,
 * then sets `user_version` to the newest applied version. If any file fails, nothing is
 * applied and the error is rethrown. Returns the resulting version.
 */
export function migrate(db: Database, dir: string = defaultMigrationsDir()): number {
  const migrations = loadMigrations(dir);
  const current = db.pragma('user_version', { simple: true }) as number;
  const latest = migrations.length;

  if (current > latest) {
    throw new Error(
      `Database version ${current} is newer than the newest migration (${latest}).`,
    );
  }
  const pending = migrations.filter((m) => m.version > current);
  if (pending.length === 0) return current;

  db.transaction(() => {
    for (const m of pending) db.exec(m.sql);
    // `latest` is an integer computed above, so interpolation is safe (PRAGMA takes no bound parameters).
    db.pragma(`user_version = ${latest}`);
  })();
  return latest;
}
