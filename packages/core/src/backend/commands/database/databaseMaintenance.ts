import { sql, type Kysely } from 'kysely';

import type { AllusionDB_SQL } from '../../../vendor/allusion/backend/schemaTypes.ts';
import { assertBoolean, assertRecord, commandError } from '../common.ts';

export interface OptimizeDatabaseOptions {
  vacuum?: boolean;
}

export interface OptimizeDatabaseResult {
  optimized: true;
  vacuumed: boolean;
}

/** Runs SQLite optimize and optionally VACUUM outside an application transaction. */
export async function optimizeDatabase(
  db: Kysely<AllusionDB_SQL>,
  options: OptimizeDatabaseOptions = {},
): Promise<OptimizeDatabaseResult> {
  const record = assertRecord(options, 'options', 'write');
  const vacuum =
    record.vacuum === undefined
      ? false
      : assertBoolean(record.vacuum, 'vacuum', 'write');
  try {
    await sql`PRAGMA optimize`.execute(db);
    if (vacuum) {
      await sql`VACUUM`.execute(db);
    }
  } catch (error) {
    throw commandError(
      'write',
      'maintenance-failed',
      error instanceof Error ? error.message : String(error),
    );
  }
  return { optimized: true, vacuumed: vacuum };
}
