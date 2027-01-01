import { sql } from 'kysely';
import type { Kysely } from 'kysely';

import type { BackendAdapter } from './backendAdapter.ts';
import type { AllusionDB_SQL } from '../vendor/allusion/backend/schemaTypes.ts';

/** Migrations required for general database compatibility. */
export const REQUIRED_MIGRATIONS = [
  '000_initial',
  '001_migrateJSON',
  '002_files_add_generated_directory_path',
  '003_tag_palettes',
  '004_write_grant',
  '006_ep_values_cleanup_and_file_tag_count',
] as const;

/** Migrations that enable optional database features. */
export const OPTIONAL_MIGRATIONS = ['005_extra_property_groups'] as const;

/** Migrations known to this Allusion-tools version, including optional capabilities. */
export const SUPPORTED_MIGRATIONS = [
  '000_initial',
  '001_migrateJSON',
  '002_files_add_generated_directory_path',
  '003_tag_palettes',
  '004_write_grant',
  '005_extra_property_groups',
  '006_ep_values_cleanup_and_file_tag_count',
] as const;

/** Write protocol version supported by this package. */
export const SUPPORTED_PROTOCOL_VERSION = 1;

export type DatabaseStatus = 'compatible' | 'legacy' | 'newer' | 'invalid';
export type ProtocolClassification = 'legacy' | 'v1' | 'newer' | 'invalid';

export type CompatibilityReason =
  | 'read-only'
  | 'legacy-database'
  | 'schema-missing'
  | 'schema-newer'
  | 'protocol-version'
  | 'grant-missing'
  | 'database-invalid';

export type WriteCompatibilityReason = Exclude<CompatibilityReason, 'read-only'>;

/** Read-only summary of what an opened Allusion database supports. */
export interface DatabaseCompatibilityReport {
  status: DatabaseStatus;
  migrations: {
    required: string[];
    applied: string[];
    missing: string[];
    /** Applied ledger names not known to this package; treated as newer. */
    unknown: string[];
  };
  protocol: {
    present: boolean;
    version: number | null;
    classification: ProtocolClassification;
  };
  canRead: boolean;
  canWrite: boolean;
  reasons: CompatibilityReason[];
}

export interface CompatibilityOptions {
  readOnly?: boolean;
  allowLegacyWrites?: boolean;
}

interface ProtocolScan {
  present: boolean;
  version: number | null;
  classification: ProtocolClassification;
  problem: CompatibilityReason | null;
}

async function tableExists(db: Kysely<AllusionDB_SQL>, name: string): Promise<boolean> {
  const result = await sql<{ name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${name}
  `.execute(db);
  return result.rows.length > 0;
}

/** Checks the app-owned migration marker and physical column for file-group support. */
export async function hasFileGroupCapability(db: Kysely<AllusionDB_SQL>): Promise<boolean> {
  if (
    !(await tableExists(db, 'extra_properties')) ||
    !(await tableExists(db, 'kysely_migration'))
  ) {
    return false;
  }
  try {
    const columns = await sql<{ name: string }>`PRAGMA table_info(extra_properties)`.execute(db);
    if (!columns.rows.some((column) => column.name === 'is_group')) {
      return false;
    }
    const migration = await sql<{ name: string }>`
      SELECT name FROM kysely_migration WHERE name = ${'005_extra_property_groups'} LIMIT 1
    `.execute(db);
    return migration.rows.length > 0;
  } catch {
    return false;
  }
}

async function scanProtocol(db: Kysely<AllusionDB_SQL>): Promise<ProtocolScan> {
  if (!(await tableExists(db, 'write_grant'))) {
    return { present: false, version: null, classification: 'legacy', problem: null };
  }
  let row: { version: number } | undefined;
  try {
    const result = await sql<{ version: number }>`
      SELECT version FROM write_grant WHERE id = 1
    `.execute(db);
    row = result.rows[0];
  } catch {
    return {
      present: true,
      version: null,
      classification: 'invalid',
      problem: 'database-invalid',
    };
  }
  if (!row) {
    return { present: true, version: null, classification: 'invalid', problem: 'grant-missing' };
  }
  const version =
    typeof row.version === 'number' && Number.isFinite(row.version) ? row.version : null;
  if (version === SUPPORTED_PROTOCOL_VERSION) {
    return { present: true, version, classification: 'v1', problem: null };
  }
  if (version !== null && Number.isInteger(version) && version > SUPPORTED_PROTOCOL_VERSION) {
    return {
      present: true,
      version,
      classification: 'newer',
      problem: 'protocol-version',
    };
  }
  return {
    present: true,
    version,
    classification: 'invalid',
    problem: 'protocol-version',
  };
}

/**
 * Evaluates database compatibility with a shallow migration-ledger check and
 * write-protocol inspection. Core never runs or repairs migrations; it expects
 * a database aligned with the supported Allusion app version.
 */
export async function evaluateDatabaseCompatibility(
  db: Kysely<AllusionDB_SQL>,
  options: CompatibilityOptions = {},
): Promise<DatabaseCompatibilityReport> {
  const readOnly = options.readOnly === true;
  const allowLegacyWrites = options.allowLegacyWrites === true;

  let hasTagsTable: boolean;
  let applied: string[];
  let protocol: ProtocolScan;
  try {
    hasTagsTable = await tableExists(db, 'tags');
    applied = [];
    if (await tableExists(db, 'kysely_migration')) {
      const result = await sql<{ name: string }>`
        SELECT name FROM kysely_migration ORDER BY name
      `.execute(db);
      applied = result.rows.map((row) => row.name);
    }
    protocol = await scanProtocol(db);
  } catch {
    return {
      status: 'invalid',
      migrations: {
        required: [...REQUIRED_MIGRATIONS],
        applied: [],
        missing: [...REQUIRED_MIGRATIONS],
        unknown: [],
      },
      protocol: { present: false, version: null, classification: 'invalid' },
      canRead: false,
      canWrite: false,
      reasons: ['database-invalid'],
    };
  }

  const required: string[] = [...REQUIRED_MIGRATIONS];
  const missing = required.filter((name) => !applied.includes(name));
  const supported = new Set<string>(SUPPORTED_MIGRATIONS);
  const unknown = applied.filter((name) => !supported.has(name));

  let status: DatabaseStatus;
  if (!hasTagsTable || protocol.classification === 'invalid') {
    status = 'invalid';
  } else if (protocol.classification === 'v1' && missing.length > 0) {
    status = 'invalid';
  } else if (unknown.length > 0 || protocol.classification === 'newer') {
    status = 'newer';
  } else if (protocol.classification === 'legacy') {
    status = 'legacy';
  } else {
    status = 'compatible';
  }

  const reasons: CompatibilityReason[] = [];
  if (!hasTagsTable) {
    reasons.push('database-invalid');
  } else if (status === 'invalid') {
    if (protocol.problem !== null) {
      reasons.push(protocol.problem);
    }
    if (protocol.classification === 'v1' && missing.length > 0) {
      reasons.push('schema-missing');
    }
  } else if (status === 'newer') {
    if (unknown.length > 0) {
      reasons.push('schema-newer');
    }
    if (protocol.problem !== null) {
      reasons.push(protocol.problem);
    }
  } else if (status === 'legacy' && !allowLegacyWrites) {
    reasons.push('legacy-database');
  }
  if (readOnly && hasTagsTable) {
    reasons.push('read-only');
  }

  const canRead = hasTagsTable;
  const canWrite =
    canRead &&
    !readOnly &&
    (status === 'compatible' || (status === 'legacy' && allowLegacyWrites));

  return {
    status,
    migrations: { required, applied, missing, unknown },
    protocol: {
      present: protocol.present,
      version: protocol.version,
      classification: protocol.classification,
    },
    canRead,
    canWrite,
    reasons,
  };
}

/** Returns the primary write-blocking reason from a compatibility report. */
export function primaryWriteRefusalReason(
  report: DatabaseCompatibilityReport,
): WriteCompatibilityReason | null {
  const reason = report.reasons.find(
    (candidate): candidate is WriteCompatibilityReason => candidate !== 'read-only',
  );
  return reason ?? null;
}

/** Inspects an open adapter without writing to its database. */
export async function inspectDatabase(
  adapter: BackendAdapter,
): Promise<DatabaseCompatibilityReport> {
  return evaluateDatabaseCompatibility(adapter.database, {
    readOnly: adapter.config.readOnly,
    allowLegacyWrites: adapter.allowLegacyWrites,
  });
}
