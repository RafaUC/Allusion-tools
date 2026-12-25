/**
 * Static stand-in for Allusion's backend config module.
 *
 * Core does not copy upstream migrations or environment settings. Allusion owns migrations, so
 * `migrateToLatest` intentionally does nothing and the database must already be migrated by the
 * app before core opens it.
 */
import type { Kysely, LogEvent, Logger } from 'kysely';
import type { AllusionDB_SQL } from './schemaTypes.ts';

/** Padding width used by the upstream natural-sorting SQL helper. */
export const PAD_STRING_LENGTH = 10;

/** No-op migration hook: the Allusion app creates and migrates its database. */
export async function migrateToLatest(
  _db: Kysely<AllusionDB_SQL>,
  _context: { jsonToImport: string | undefined },
): Promise<void> {
  // Intentionally empty: migrations belong to Allusion, not to the tools.
}

/** Kysely query and error logger copied from upstream config for debugging SQL. */
export const kyselyLogger: Logger = (event: LogEvent): void => {
  if (event.level === 'query') {
    console.log('SQL:', event.query.sql);
    console.log('Parameters:', event.query.parameters);
    console.log('Duration:', event.queryDurationMillis, 'ms');
  }

  if (event.level === 'error') {
    console.error('SQL Error:', event.error);
    console.error('Failed Query:', event.query.sql);
    console.error('Parameters:', event.query.parameters);
  }
};
