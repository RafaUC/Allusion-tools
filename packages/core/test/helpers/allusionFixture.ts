import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

import { SUPPORTED_MIGRATIONS } from '../../src/backend/databaseCompatibility.ts';
import { assertTempPath, createTempDir } from './tempDb.ts';

const CORE_SCHEMA_SQL = `
  CREATE TABLE tags (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    date_added INTEGER NOT NULL,
    color TEXT NOT NULL,
    is_hidden INTEGER NOT NULL,
    is_visible_inherited INTEGER NOT NULL,
    is_header INTEGER NOT NULL,
    description TEXT NOT NULL,
    file_count INTEGER NOT NULL,
    is_file_count_dirty INTEGER NOT NULL,
    modified_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE files (
    id TEXT PRIMARY KEY NOT NULL,
    ino TEXT NOT NULL,
    location_id TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    absolute_path TEXT NOT NULL,
    tag_sorting TEXT NOT NULL,
    date_added INTEGER NOT NULL,
    date_modified INTEGER NOT NULL,
    date_modified_os INTEGER NOT NULL,
    date_last_indexed INTEGER NOT NULL,
    name TEXT NOT NULL,
    extension TEXT NOT NULL,
    size INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    date_created INTEGER NOT NULL,
    directory_path TEXT
  );
  CREATE TABLE file_tags (
    file_id TEXT NOT NULL,
    tag_id TEXT NOT NULL
  );
  CREATE TABLE location_nodes (
    id TEXT PRIMARY KEY NOT NULL,
    parent_id TEXT,
    path TEXT NOT NULL
  );
  CREATE TABLE ep_values (
    file_id TEXT NOT NULL,
    ep_id TEXT NOT NULL,
    text_value TEXT,
    number_value REAL,
    timestamp_value INTEGER
  );
  CREATE TABLE sub_tags (
    tag_id TEXT NOT NULL,
    sub_tag_id TEXT NOT NULL,
    idx INTEGER NOT NULL
  );
  CREATE TABLE tag_implications (
    tag_id TEXT NOT NULL,
    implied_tag_id TEXT NOT NULL
  );
  CREATE TABLE tag_aliases (
    tag_id TEXT NOT NULL,
    alias TEXT NOT NULL
  );
  CREATE TABLE locations (
    node_id TEXT PRIMARY KEY NOT NULL,
    date_added INTEGER NOT NULL,
    idx INTEGER NOT NULL,
    is_watching_files INTEGER NOT NULL
  );
  CREATE TABLE sub_locations (
    node_id TEXT PRIMARY KEY NOT NULL,
    is_excluded INTEGER NOT NULL
  );
  CREATE TABLE location_tags (
    node_id TEXT NOT NULL,
    tag_id TEXT NOT NULL
  );
  CREATE TABLE extra_properties (
    id TEXT PRIMARY KEY NOT NULL,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    date_added INTEGER NOT NULL
  );
  CREATE TABLE saved_searches (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    idx INTEGER NOT NULL
  );
  CREATE TABLE search_groups (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    saved_search_id TEXT NOT NULL,
    parent_group_id TEXT,
    idx INTEGER NOT NULL,
    conjunction TEXT NOT NULL
  );
  CREATE TABLE search_criteria (
    id TEXT PRIMARY KEY NOT NULL,
    group_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    key TEXT NOT NULL,
    value_type TEXT NOT NULL,
    operator TEXT NOT NULL,
    json_value TEXT NOT NULL
  );
  CREATE TABLE tag_palettes (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    idx INTEGER NOT NULL
  );
  CREATE TABLE tag_palette_items (
    palette_id TEXT NOT NULL,
    tag_id TEXT NOT NULL,
    idx INTEGER NOT NULL
  );
  CREATE TABLE change_versions (
    domain TEXT PRIMARY KEY NOT NULL,
    version INTEGER NOT NULL DEFAULT 0
  );
`;

const WRITE_GRANT_SCHEMA_SQL = `
  CREATE TABLE write_grant (
    id INTEGER PRIMARY KEY NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    owner TEXT,
    owner_kind TEXT NOT NULL DEFAULT 'app',
    intent TEXT,
    intent_by TEXT,
    heartbeat_at INTEGER,
    granted_at INTEGER,
    ttl_ms INTEGER NOT NULL DEFAULT 10000,
    denied_reason TEXT
  );
  INSERT INTO write_grant (
    id, version, owner, owner_kind, intent, intent_by, heartbeat_at, granted_at, ttl_ms, denied_reason
  )
  VALUES (1, 1, NULL, 'app', NULL, NULL, NULL, NULL, 10000, NULL);
`;

export interface AllusionFixtureOptions {
  writeGrant?: boolean;
  writeGrantVersion?: number;
  /** Names recorded in kysely_migration; defaults to the supported ledger. */
  migrations?: readonly string[];
  /** Set false to omit the baseline Allusion tables. */
  coreSchema?: boolean;
}

export interface AllusionFixture {
  dir: string;
  dbPath: string;
  /** Removes the temporary fixture directory. */
  cleanup(): void;
}

/** Creates a minimal WAL-mode Allusion-like database in a throwaway temp directory. */
export function createAllusionFixture(options: AllusionFixtureOptions = {}): AllusionFixture {
  const dir = createTempDir('allusion-tools-backend-');
  const dbPath = path.join(dir, 'Allusion.sqlite');
  assertTempPath(dbPath);

  const sqlite = new Database(dbPath);
  try {
    sqlite.exec('PRAGMA journal_mode = WAL;');
    if (options.coreSchema !== false) {
      sqlite.exec(CORE_SCHEMA_SQL);
    }
    sqlite.exec(`
      CREATE TABLE kysely_migration (
        name TEXT PRIMARY KEY NOT NULL,
        timestamp TEXT NOT NULL
      );
    `);
    const migrations =
      options.migrations ??
      (options.writeGrant === false
        ? SUPPORTED_MIGRATIONS.slice(0, -1)
        : SUPPORTED_MIGRATIONS);
    const insertMigration = sqlite.prepare(
      'INSERT INTO kysely_migration (name, timestamp) VALUES (?, ?)',
    );
    for (const name of migrations) {
      insertMigration.run(name, '2026-01-01T00:00:00.000Z');
    }
    if (options.writeGrant !== false) {
      sqlite.exec(WRITE_GRANT_SCHEMA_SQL);
      const version = options.writeGrantVersion ?? 1;
      if (version !== 1) {
        sqlite.prepare('UPDATE write_grant SET version = ? WHERE id = 1').run(version);
      }
    }
  } finally {
    sqlite.close();
  }

  let cleanedUp = false;
  return {
    dir,
    dbPath,
    cleanup(): void {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
