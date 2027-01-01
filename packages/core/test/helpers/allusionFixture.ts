import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

import {
  REQUIRED_MIGRATIONS,
  SUPPORTED_MIGRATIONS,
} from '../../src/backend/databaseCompatibility.ts';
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
  CREATE TABLE location_nodes (
    id TEXT PRIMARY KEY NOT NULL,
    parent_id TEXT,
    path TEXT NOT NULL,
    UNIQUE (parent_id, path),
    FOREIGN KEY (parent_id) REFERENCES location_nodes(id) ON DELETE CASCADE
  );
  CREATE TABLE locations (
    node_id TEXT PRIMARY KEY NOT NULL,
    date_added INTEGER NOT NULL,
    idx INTEGER NOT NULL,
    is_watching_files INTEGER NOT NULL,
    FOREIGN KEY (node_id) REFERENCES location_nodes(id) ON DELETE CASCADE
  );
  CREATE TABLE sub_locations (
    node_id TEXT PRIMARY KEY NOT NULL,
    is_excluded INTEGER NOT NULL,
    FOREIGN KEY (node_id) REFERENCES location_nodes(id) ON DELETE CASCADE
  );
  CREATE TABLE files (
    id TEXT PRIMARY KEY NOT NULL,
    ino TEXT NOT NULL,
    location_id TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    absolute_path TEXT NOT NULL UNIQUE,
    tag_sorting TEXT NOT NULL,
    tag_count INTEGER NOT NULL DEFAULT 0,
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
    directory_path TEXT GENERATED ALWAYS AS (
      SUBSTR(absolute_path, 1, LENGTH(absolute_path) - LENGTH(name) - 1)
    ) VIRTUAL,
    FOREIGN KEY (location_id) REFERENCES locations(node_id) ON DELETE CASCADE
  );
  CREATE INDEX idx_files_directory_path ON files(directory_path);
  CREATE TABLE sub_tags (
    tag_id TEXT NOT NULL,
    sub_tag_id TEXT NOT NULL UNIQUE,
    idx INTEGER NOT NULL,
    PRIMARY KEY (tag_id, sub_tag_id),
    FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE,
    FOREIGN KEY (sub_tag_id) REFERENCES tags(id) ON DELETE CASCADE
  );
  CREATE TABLE tag_implications (
    tag_id TEXT NOT NULL,
    implied_tag_id TEXT NOT NULL,
    PRIMARY KEY (tag_id, implied_tag_id),
    FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE,
    FOREIGN KEY (implied_tag_id) REFERENCES tags(id) ON DELETE CASCADE
  );
  CREATE TABLE tag_aliases (
    tag_id TEXT NOT NULL,
    alias TEXT NOT NULL,
    PRIMARY KEY (tag_id, alias),
    FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
  );
  CREATE TABLE location_tags (
    node_id TEXT NOT NULL,
    tag_id TEXT NOT NULL,
    PRIMARY KEY (node_id, tag_id),
    FOREIGN KEY (node_id) REFERENCES location_nodes(id) ON DELETE CASCADE,
    FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
  );
  CREATE TABLE file_tags (
    file_id TEXT NOT NULL,
    tag_id TEXT NOT NULL,
    PRIMARY KEY (file_id, tag_id),
    FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
    FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
  );
  CREATE INDEX idx_file_tags_tag ON file_tags(tag_id);
  CREATE INDEX idx_file_tags_file ON file_tags(file_id);
  CREATE TABLE extra_properties (
    id TEXT PRIMARY KEY NOT NULL,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    date_added INTEGER NOT NULL
  );
  CREATE TABLE ep_values (
    file_id TEXT NOT NULL,
    ep_id TEXT NOT NULL,
    text_value TEXT,
    number_value REAL,
    PRIMARY KEY (file_id, ep_id),
    FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
    FOREIGN KEY (ep_id) REFERENCES extra_properties(id) ON DELETE CASCADE
  );
  CREATE INDEX idx_ep_values_ep_text ON ep_values(ep_id, text_value)
    WHERE text_value IS NOT NULL;
  CREATE INDEX idx_ep_values_ep_number ON ep_values(ep_id, number_value)
    WHERE number_value IS NOT NULL;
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
    conjunction TEXT NOT NULL,
    FOREIGN KEY (saved_search_id) REFERENCES saved_searches(id) ON DELETE CASCADE,
    FOREIGN KEY (parent_group_id) REFERENCES search_groups(id) ON DELETE CASCADE
  );
  CREATE TABLE search_criteria (
    id TEXT PRIMARY KEY NOT NULL,
    group_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    key TEXT NOT NULL,
    value_type TEXT NOT NULL,
    operator TEXT NOT NULL,
    json_value TEXT NOT NULL,
    FOREIGN KEY (group_id) REFERENCES search_groups(id) ON DELETE CASCADE
  );
  CREATE TABLE tag_palettes (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    idx INTEGER NOT NULL
  );
  CREATE TABLE tag_palette_items (
    palette_id TEXT NOT NULL,
    tag_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    PRIMARY KEY (palette_id, tag_id, idx),
    FOREIGN KEY (palette_id) REFERENCES tag_palettes(id) ON DELETE CASCADE,
    FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
  );
  CREATE TABLE change_versions (
    domain TEXT PRIMARY KEY NOT NULL,
    version INTEGER NOT NULL DEFAULT 0
  );
`;

const WRITE_GRANT_TABLE_SQL = `
  CREATE TABLE write_grant (
    id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
    version INTEGER NOT NULL DEFAULT 1,
    owner TEXT,
    owner_kind TEXT NOT NULL DEFAULT 'app' CHECK (owner_kind IN ('app', 'external')),
    intent TEXT CHECK (intent IS NULL OR intent = 'request-write'),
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

const WRITE_GRANT_SCHEMA_SQL = `${WRITE_GRANT_TABLE_SQL}
  INSERT INTO change_versions (domain, version) VALUES
    ('files', 0),
    ('file_tags', 0),
    ('ep_values', 0),
    ('extra_properties', 0),
    ('tag_palettes', 0),
    ('tag_palette_items', 0),
    ('locations', 0),
    ('location_nodes', 0),
    ('sub_locations', 0),
    ('location_tags', 0),
    ('saved_searches', 0),
    ('search_groups', 0),
    ('search_criteria', 0);

  CREATE TRIGGER trg_tags_modified_at_insert
  AFTER INSERT ON tags
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id = NEW.id;
  END;
`;

const WRITE_GRANT_TRIGGERS_SQL = `
  CREATE TRIGGER trg_tags_modified_at_update
  AFTER UPDATE ON tags
  WHEN NEW.modified_at = OLD.modified_at
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id = NEW.id;
  END;

  CREATE TRIGGER trg_tags_modified_at_before_delete
  BEFORE DELETE ON tags
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id IN (
      SELECT tag_id FROM sub_tags WHERE sub_tag_id = OLD.id
      UNION
      SELECT tag_id FROM tag_implications WHERE implied_tag_id = OLD.id
    );
  END;

  CREATE TRIGGER trg_tags_delete_domains
  AFTER DELETE ON tags
  BEGIN
    UPDATE change_versions
    SET version = version + 1
    WHERE domain IN ('file_tags', 'location_tags');
  END;

  CREATE TRIGGER trg_sub_tags_modified_at_insert
  AFTER INSERT ON sub_tags
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id = NEW.tag_id;
  END;

  CREATE TRIGGER trg_sub_tags_modified_at_update
  AFTER UPDATE ON sub_tags
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id IN (NEW.tag_id, OLD.tag_id);
  END;

  CREATE TRIGGER trg_sub_tags_modified_at_delete
  AFTER DELETE ON sub_tags
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id = OLD.tag_id;
  END;

  CREATE TRIGGER trg_tag_implications_modified_at_insert
  AFTER INSERT ON tag_implications
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id = NEW.tag_id;
  END;

  CREATE TRIGGER trg_tag_implications_modified_at_update
  AFTER UPDATE ON tag_implications
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id IN (NEW.tag_id, OLD.tag_id);
  END;

  CREATE TRIGGER trg_tag_implications_modified_at_delete
  AFTER DELETE ON tag_implications
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id = OLD.tag_id;
  END;

  CREATE TRIGGER trg_tag_aliases_modified_at_insert
  AFTER INSERT ON tag_aliases
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id = NEW.tag_id;
  END;

  CREATE TRIGGER trg_tag_aliases_modified_at_update
  AFTER UPDATE ON tag_aliases
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id IN (NEW.tag_id, OLD.tag_id);
  END;

  CREATE TRIGGER trg_tag_aliases_modified_at_delete
  AFTER DELETE ON tag_aliases
  BEGIN
    UPDATE tags
    SET modified_at = MAX(
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
      (SELECT COALESCE(MAX(modified_at), 0) + 1 FROM tags)
    )
    WHERE id = OLD.tag_id;
  END;
`;

const CHANGE_DOMAINS = [
  'files',
  'file_tags',
  'ep_values',
  'extra_properties',
  'tag_palettes',
  'tag_palette_items',
  'locations',
  'location_nodes',
  'sub_locations',
  'location_tags',
  'saved_searches',
  'search_groups',
  'search_criteria',
] as const;

function domainVersionTriggersSql(): string {
  const triggers: string[] = [];
  for (const domain of CHANGE_DOMAINS) {
    for (const event of ['insert', 'update', 'delete'] as const) {
      triggers.push(`
        CREATE TRIGGER trg_change_versions_${domain}_${event}
        AFTER ${event.toUpperCase()} ON ${domain}
        BEGIN
          UPDATE change_versions
          SET version = version + 1
          WHERE domain = '${domain}';
        END;
      `);
    }
  }
  return triggers.join('\n');
}

export interface AllusionFixtureOptions {
  writeGrant?: boolean;
  writeGrantVersion?: number;
  /** Names recorded in kysely_migration; defaults to the supported ledger. */
  migrations?: readonly string[];
  /** Add the app-owned file-group schema, defaulting to the migration ledger. */
  fileGroups?: boolean;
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
    const migrations =
      options.migrations ??
      (options.writeGrant === false
        ? (['000_initial', '001_migrateJSON', '002_files_add_generated_directory_path', '003_tag_palettes'] as const)
        : SUPPORTED_MIGRATIONS);
    if (options.coreSchema !== false) {
      sqlite.exec(CORE_SCHEMA_SQL);
      if (
        options.fileGroups ??
        migrations.includes('005_extra_property_groups')
      ) {
        sqlite.exec(
          'ALTER TABLE extra_properties ADD COLUMN is_group INTEGER NOT NULL DEFAULT 0',
        );
      }
    }
    sqlite.exec(`
      CREATE TABLE kysely_migration (
        name TEXT PRIMARY KEY NOT NULL,
        timestamp TEXT NOT NULL
      );
    `);
    const insertMigration = sqlite.prepare(
      'INSERT INTO kysely_migration (name, timestamp) VALUES (?, ?)',
    );
    for (const name of migrations) {
      insertMigration.run(name, '2026-01-01T00:00:00.000Z');
    }
    if (options.writeGrant !== false) {
      if (options.coreSchema === false) {
        sqlite.exec(WRITE_GRANT_TABLE_SQL);
      } else {
        sqlite.exec(WRITE_GRANT_SCHEMA_SQL);
        sqlite.exec(WRITE_GRANT_TRIGGERS_SQL);
        sqlite.exec(domainVersionTriggersSql());
      }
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
