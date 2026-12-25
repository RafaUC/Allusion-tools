import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { CamelCasePlugin, Kysely, ParseJSONResultsPlugin, SqliteDialect } from 'kysely';

const tempRoot = path.resolve(os.tmpdir());

/** Refuses any test database path outside the OS temp directory. */
export function assertTempPath(target: string): void {
  const resolved = path.resolve(target);
  const relative = path.relative(tempRoot, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Test path must be inside the OS temp directory: ${resolved}`);
  }

  const appData = process.env.APPDATA;
  if (appData) {
    const appDataRelative = path.relative(path.resolve(appData), resolved);
    if (appDataRelative && !appDataRelative.startsWith('..') && !path.isAbsolute(appDataRelative)) {
      throw new Error(`Test path must never point inside APPDATA: ${resolved}`);
    }
  }
}

/** Creates a unique temporary directory for one test. */
export function createTempDir(prefix = 'allusion-tools-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  assertTempPath(dir);
  return dir;
}

export interface TempDatabase<DB> {
  dir: string;
  dbPath: string;
  db: Kysely<DB>;
  /** Closes the connection and removes the temp directory, including WAL siblings. */
  cleanup(): Promise<void>;
}

/** Opens a fresh WAL-mode SQLite database inside a throwaway temp directory. */
export function createTempDatabase<DB>(prefix = 'allusion-tools-test-'): TempDatabase<DB> {
  const dir = createTempDir(prefix);
  const dbPath = path.join(dir, 'test.sqlite');
  assertTempPath(dbPath);

  const sqlite = new Database(dbPath);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  const db = new Kysely<DB>({
    dialect: new SqliteDialect({ database: sqlite }),
    plugins: [new ParseJSONResultsPlugin(), new CamelCasePlugin()],
  });

  let cleanedUp = false;
  return {
    dir,
    dbPath,
    db,
    async cleanup(): Promise<void> {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      await db.destroy();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
