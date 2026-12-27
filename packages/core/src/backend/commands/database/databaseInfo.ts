import fs from 'node:fs';

import { sql, type Kysely, type RawBuilder } from 'kysely';

import type { AllusionDB_SQL } from '../../../vendor/allusion/backend/schemaTypes.ts';
import { commandError } from '../common.ts';

const MAIN_TABLES = [
  'tags',
  'sub_tags',
  'tag_implications',
  'tag_aliases',
  'location_nodes',
  'locations',
  'sub_locations',
  'location_tags',
  'files',
  'file_tags',
  'extra_properties',
  'ep_values',
  'saved_searches',
  'search_groups',
  'search_criteria',
  'tag_palettes',
  'tag_palette_items',
] as const;

export interface DatabaseInfo {
  dbPath: string;
  exists: boolean;
  sizeBytes: number;
  walBytes: number;
  shmBytes: number;
  sqliteVersion: string | null;
  journalMode: string | null;
  foreignKeysEnabled: boolean;
  pageSize: number | null;
  pageCount: number | null;
  freePages: number | null;
  migrations: Array<{ name: string; timestamp: string }>;
  tableCounts: Record<string, number | null>;
  tables: string[];
}

export interface DatabaseSchemaOptions {
  tables?: readonly string[];
}

export interface DatabaseColumnSchema {
  name: string;
  type: string | null;
  notNull: boolean;
  defaultValue: string | null;
  primaryKeyPosition: number;
  generated: boolean;
  hidden: number;
}

export interface DatabaseForeignKeySchema {
  from: string;
  table: string;
  to: string;
  onDelete: string;
  onUpdate: string;
}

export interface DatabaseIndexSchema {
  name: string;
  unique: boolean;
  columns: string[];
}

export interface DatabaseTableSchema {
  ddl: string | null;
  columns: DatabaseColumnSchema[];
  foreignKeys: DatabaseForeignKeySchema[];
  indexes: DatabaseIndexSchema[];
}

export interface DatabaseSchema {
  tables: Record<string, DatabaseTableSchema>;
  availableTables: string[];
}

export interface LibraryStats {
  counts: Record<string, number | null>;
  files: {
    total: number | null;
    untagged: number;
    byExtension: Array<{ extension: string | null; count: number }>;
    largestFiles: Array<{ id: string; name: string; size: number | null }>;
  };
  tags: {
    total: number | null;
    withDirtyCount: number;
    topByExplicitFiles: Array<{ id: string; name: string; explicitFileCount: number }>;
  };
  orphans: Record<string, number>;
}

const ORPHAN_CHECKS = [
  {
    key: 'fileTagsMissingFile',
    query: sql`SELECT COUNT(*) AS count FROM file_tags ft
      LEFT JOIN files f ON f.id = ft.file_id WHERE f.id IS NULL`,
  },
  {
    key: 'fileTagsMissingTag',
    query: sql`SELECT COUNT(*) AS count FROM file_tags ft
      LEFT JOIN tags t ON t.id = ft.tag_id WHERE t.id IS NULL`,
  },
  {
    key: 'epValuesMissingFile',
    query: sql`SELECT COUNT(*) AS count FROM ep_values v
      LEFT JOIN files f ON f.id = v.file_id WHERE f.id IS NULL`,
  },
  {
    key: 'epValuesMissingProperty',
    query: sql`SELECT COUNT(*) AS count FROM ep_values v
      LEFT JOIN extra_properties ep ON ep.id = v.ep_id WHERE ep.id IS NULL`,
  },
  {
    key: 'filesMissingLocation',
    query: sql`SELECT COUNT(*) AS count FROM files f
      LEFT JOIN locations l ON l.node_id = f.location_id WHERE l.node_id IS NULL`,
  },
  {
    key: 'subTagsMissingTag',
    query: sql`SELECT COUNT(*) AS count FROM sub_tags st
      LEFT JOIN tags parent ON parent.id = st.tag_id
      LEFT JOIN tags child ON child.id = st.sub_tag_id
      WHERE parent.id IS NULL OR child.id IS NULL`,
  },
  {
    key: 'locationTagsMissingRelation',
    query: sql`SELECT COUNT(*) AS count FROM location_tags lt
      LEFT JOIN location_nodes n ON n.id = lt.node_id
      LEFT JOIN tags t ON t.id = lt.tag_id
      WHERE n.id IS NULL OR t.id IS NULL`,
  },
  {
    key: 'tagImplicationsMissingTag',
    query: sql`SELECT COUNT(*) AS count FROM tag_implications ti
      LEFT JOIN tags a ON a.id = ti.tag_id
      LEFT JOIN tags b ON b.id = ti.implied_tag_id
      WHERE a.id IS NULL OR b.id IS NULL`,
  },
  {
    key: 'paletteItemsMissingRelation',
    query: sql`SELECT COUNT(*) AS count FROM tag_palette_items pi
      LEFT JOIN tag_palettes p ON p.id = pi.palette_id
      LEFT JOIN tags t ON t.id = pi.tag_id
      WHERE p.id IS NULL OR t.id IS NULL`,
  },
  {
    key: 'locationsMissingNode',
    query: sql`SELECT COUNT(*) AS count FROM locations l
      LEFT JOIN location_nodes n ON n.id = l.node_id WHERE n.id IS NULL`,
  },
] as const;

async function rowsOrEmpty<T>(
  db: Kysely<AllusionDB_SQL>,
  query: RawBuilder<unknown>,
): Promise<T[]> {
  try {
    const result = await query.execute(db);
    return result.rows as unknown as T[];
  } catch {
    return [];
  }
}

async function countRows(
  db: Kysely<AllusionDB_SQL>,
  table: string,
): Promise<number | null> {
  try {
    const result = await sql<{ count: number }>`
      SELECT COUNT(*) AS count FROM ${sql.id(table)}
    `.execute(db);
    const count = result.rows[0]?.count;
    return count === undefined ? null : Number(count);
  } catch {
    return null;
  }
}

async function tableCounts(db: Kysely<AllusionDB_SQL>): Promise<Record<string, number | null>> {
  const counts: Record<string, number | null> = {};
  for (const table of MAIN_TABLES) {
    counts[table] = await countRows(db, table);
  }
  return counts;
}

function fileSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

async function pragmaValue(
  db: Kysely<AllusionDB_SQL>,
  pragma: string,
): Promise<unknown> {
  try {
    const result = await sql<Record<string, unknown>>`PRAGMA ${sql.raw(pragma)}`.execute(db);
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return Object.values(row)[0];
  } catch {
    return undefined;
  }
}

export async function getDatabaseInfo(
  db: Kysely<AllusionDB_SQL>,
  dbPath: string,
): Promise<DatabaseInfo> {
  const exists = fs.existsSync(dbPath);
  const counts = await tableCounts(db);
  const migrationRows = await rowsOrEmpty<{ name: string; timestamp: string }>(
    db,
    sql`SELECT name, timestamp FROM kysely_migration
      WHERE name IS NOT NULL ORDER BY name`,
  );
  const sqliteVersion = await rowsOrEmpty<{ version: string }>(
    db,
    sql`SELECT sqlite_version() AS version`,
  );
  const journalMode = await pragmaValue(db, 'journal_mode');
  const foreignKeys = await pragmaValue(db, 'foreign_keys');
  const pageSize = await pragmaValue(db, 'page_size');
  const pageCount = await pragmaValue(db, 'page_count');
  const freePages = await pragmaValue(db, 'freelist_count');
  return {
    dbPath,
    exists,
    sizeBytes: fileSize(dbPath),
    walBytes: fileSize(`${dbPath}-wal`),
    shmBytes: fileSize(`${dbPath}-shm`),
    sqliteVersion: sqliteVersion[0]?.version ?? null,
    journalMode: journalMode === undefined ? null : String(journalMode),
    foreignKeysEnabled: Number(foreignKeys) === 1,
    pageSize: pageSize === undefined ? null : Number(pageSize),
    pageCount: pageCount === undefined ? null : Number(pageCount),
    freePages: freePages === undefined ? null : Number(freePages),
    migrations: migrationRows,
    tableCounts: counts,
    tables: Object.keys(counts),
  };
}

interface RawColumnRow {
  name: string;
  type: string | null;
  notnull: number;
  dflt_value?: string | null;
  dfltValue?: string | null;
  pk: number;
  hidden: number;
}

interface RawForeignKeyRow {
  from: string;
  table: string;
  to: string;
  on_delete?: string;
  onDelete?: string;
  on_update?: string;
  onUpdate?: string;
}

interface RawIndexRow {
  name: string;
  unique: number;
}

interface RawIndexInfoRow {
  seqno: number;
  name: string;
}

async function describeTable(
  db: Kysely<AllusionDB_SQL>,
  tableName: string,
): Promise<DatabaseTableSchema> {
  const ddlRows = await rowsOrEmpty<{ sql: string | null }>(
    db,
    sql`SELECT sql FROM sqlite_master
      WHERE name = ${tableName} AND type IN ('table', 'view')`,
  );
  const columnRows = await rowsOrEmpty<RawColumnRow>(
    db,
    sql`PRAGMA table_xinfo(${sql.id(tableName)})`,
  );
  const foreignKeyRows = await rowsOrEmpty<RawForeignKeyRow>(
    db,
    sql`PRAGMA foreign_key_list(${sql.id(tableName)})`,
  );
  const indexRows = await rowsOrEmpty<RawIndexRow>(
    db,
    sql`PRAGMA index_list(${sql.id(tableName)})`,
  );
  const indexes: DatabaseIndexSchema[] = [];
  for (const index of indexRows) {
    const infoRows = await rowsOrEmpty<RawIndexInfoRow>(
      db,
      sql`PRAGMA index_info(${sql.id(index.name)})`,
    );
    indexes.push({
      name: index.name,
      unique: Number(index.unique) === 1,
      columns: infoRows
        .slice()
        .sort((left, right) => Number(left.seqno) - Number(right.seqno))
        .map((column) => column.name),
    });
  }
  return {
    ddl: ddlRows[0]?.sql ?? null,
    columns: columnRows.map((column) => ({
      name: column.name,
      type: column.type,
      notNull: Number(column.notnull) === 1,
      defaultValue: column.dflt_value ?? column.dfltValue ?? null,
      primaryKeyPosition: Number(column.pk),
      generated: Number(column.hidden) === 2 || Number(column.hidden) === 3,
      hidden: Number(column.hidden),
    })),
    foreignKeys: foreignKeyRows.map((foreignKey) => ({
      from: foreignKey.from,
      table: foreignKey.table,
      to: foreignKey.to,
      onDelete: foreignKey.on_delete ?? foreignKey.onDelete ?? '',
      onUpdate: foreignKey.on_update ?? foreignKey.onUpdate ?? '',
    })),
    indexes,
  };
}

export async function getDatabaseSchema(
  db: Kysely<AllusionDB_SQL>,
  options: DatabaseSchemaOptions = {},
): Promise<DatabaseSchema> {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw commandError('read', 'invalid-input', 'options must be an object');
  }
  if (options.tables !== undefined && !Array.isArray(options.tables)) {
    throw commandError('read', 'invalid-input', 'tables must be an array of table names');
  }
  const tableRows = await rowsOrEmpty<{ name: string }>(
    db,
    sql`SELECT name FROM sqlite_master
      WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
      ORDER BY name`,
  );
  const availableTables = tableRows.map((row) => row.name);
  const requested =
    options.tables === undefined ? null : new Set(options.tables.map(String));
  if (requested !== null) {
    const unknown = Array.from(requested).filter((name) => !availableTables.includes(name));
    if (unknown.length > 0) {
      throw commandError('read', 'table-not-found', unknown.join(', '));
    }
  }
  const selectedNames =
    requested === null
      ? availableTables
      : availableTables.filter((name) => requested.has(name));
  const tables: Record<string, DatabaseTableSchema> = {};
  for (const name of selectedNames) {
    tables[name] = await describeTable(db, name);
  }
  return { tables, availableTables };
}

export async function getLibraryStats(
  db: Kysely<AllusionDB_SQL>,
): Promise<LibraryStats> {
  const counts = await tableCounts(db);
  const untaggedRows = await rowsOrEmpty<{ count: number }>(
    db,
    sql`SELECT COUNT(*) AS count FROM files
      WHERE NOT EXISTS (
        SELECT 1 FROM file_tags ft WHERE ft.file_id = files.id
      )`,
  );
  const extensionRows = await rowsOrEmpty<{ extension: string | null; count: number }>(
    db,
    sql`SELECT extension, COUNT(*) AS count FROM files
      GROUP BY extension ORDER BY count DESC, extension`,
  );
  const largestRows = await rowsOrEmpty<{ id: string; name: string; size: number | null }>(
    db,
    sql`SELECT id, name, size FROM files ORDER BY size DESC LIMIT 5`,
  );
  const dirtyRows = await rowsOrEmpty<{ count: number }>(
    db,
    sql`SELECT COUNT(*) AS count FROM tags WHERE is_file_count_dirty = 1`,
  );
  const topTagRows = await rowsOrEmpty<{
    id: string;
    name: string;
    explicitFileCount: number;
  }>(
    db,
    sql`SELECT t.id, t.name, COUNT(ft.file_id) AS "explicitFileCount"
      FROM tags t LEFT JOIN file_tags ft ON ft.tag_id = t.id
      GROUP BY t.id
      ORDER BY "explicitFileCount" DESC, t.name COLLATE NOCASE
      LIMIT 20`,
  );
  const orphans: Record<string, number> = {};
  for (const check of ORPHAN_CHECKS) {
    const rows = await rowsOrEmpty<{ count: number }>(db, check.query);
    orphans[check.key] = Number(rows[0]?.count ?? 0);
  }
  return {
    counts,
    files: {
      total: counts.files ?? null,
      untagged: Number(untaggedRows[0]?.count ?? 0),
      byExtension: extensionRows.map((row) => ({
        extension: row.extension,
        count: Number(row.count),
      })),
      largestFiles: largestRows.map((row) => ({
        id: row.id,
        name: row.name,
        size: row.size === null ? null : Number(row.size),
      })),
    },
    tags: {
      total: counts.tags ?? null,
      withDirtyCount: Number(dirtyRows[0]?.count ?? 0),
      topByExplicitFiles: topTagRows
        .map((row) => ({
          id: row.id,
          name: row.name,
          explicitFileCount: Number(row.explicitFileCount),
        }))
        .filter((row) => row.explicitFileCount > 0),
    },
    orphans,
  };
}
