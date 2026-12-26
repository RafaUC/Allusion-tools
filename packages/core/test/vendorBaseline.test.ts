import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sql } from 'kysely';
import { OrderDirection, SearchConjunctions } from '../src/vendor/allusion/api/data-storage-search.ts';
import { ExtraPropertyType } from '../src/vendor/allusion/api/extraProperty.ts';
import { FILE_TAGS_SORTING, IMG_EXTENSIONS } from '../src/vendor/allusion/api/file.ts';
import { ROOT_LOCATIONS_TAG_ID, ROOT_TAG_ID } from '../src/vendor/allusion/api/tag.ts';
import { computeBatchSize } from '../src/vendor/allusion/backend/backend.ts';
import type { AllusionDB_SQL } from '../src/vendor/allusion/backend/schemaTypes.ts';
import { deserializeDate, serializeDate } from '../src/vendor/allusion/backend/schemaTypes.ts';
import {
  APP_OWNER_PREFIX,
  EXTERNAL_OWNER_PREFIX,
  GRANT_HEARTBEAT_MS,
  GRANT_INTENT_POLL_MS,
  GRANT_INTENT_TIMEOUT_MS,
  GRANT_TTL_MS,
  PROTOCOL_VERSION,
  checkWriteAccess,
  claimGrant,
  hasWriteProtocolSchema,
  readGrant,
  readProtocolVersion,
  releaseGrant,
} from '../src/vendor/allusion/backend/writeProtocol.ts';
import { SUPPORTED_MIGRATIONS } from '../src/backend/databaseCompatibility.ts';
import { createTempDatabase } from './helpers/tempDb.ts';

/** Creates the baseline tags table and ledger rows needed for compatibility checks. */
async function createBaselineSchema(
  db: Parameters<typeof hasWriteProtocolSchema>[0],
): Promise<void> {
  await sql`CREATE TABLE tags (id TEXT PRIMARY KEY NOT NULL)`.execute(db);
  await sql`
    CREATE TABLE kysely_migration (
      name TEXT PRIMARY KEY NOT NULL,
      timestamp TEXT NOT NULL
    )
  `.execute(db);
  for (const name of SUPPORTED_MIGRATIONS.slice(0, -1)) {
    await sql`
      INSERT INTO kysely_migration (name, timestamp)
      VALUES (${name}, '2026-01-01T00:00:00.000Z')
    `.execute(db);
  }
}

/** Creates the write-grant table and records the latest migration in the ledger. */
async function createWriteGrantTable(db: Parameters<typeof hasWriteProtocolSchema>[0]): Promise<void> {
  await sql`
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
    )
  `.execute(db);
  await sql`
    INSERT INTO write_grant (
      id, version, owner, owner_kind, intent, intent_by, heartbeat_at, granted_at, ttl_ms, denied_reason
    )
    VALUES (1, 1, NULL, 'app', NULL, NULL, NULL, NULL, 10000, NULL)
  `.execute(db);
  const latestMigration = SUPPORTED_MIGRATIONS[SUPPORTED_MIGRATIONS.length - 1];
  await sql`
    INSERT INTO kysely_migration (name, timestamp)
    VALUES (${latestMigration}, '2026-01-01T00:00:00.000Z')
  `.execute(db);
}

test('vendored api and schema helpers keep their runtime values', () => {
  assert.equal(ExtraPropertyType.text, 'text');
  assert.equal(ExtraPropertyType.number, 'number');
  assert.equal(OrderDirection.Asc, 0);
  assert.equal(OrderDirection.Desc, 1);
  assert.deepEqual(SearchConjunctions, ['and', 'or']);
  assert.equal(ROOT_TAG_ID, 'root');
  assert.equal(ROOT_LOCATIONS_TAG_ID, 'locations_root');
  assert.ok(IMG_EXTENSIONS.includes('jpg'));
  assert.deepEqual(FILE_TAGS_SORTING, ['insertion', 'hierarchy']);

  assert.equal(serializeDate(new Date(1234)), 1234);
  const roundTrip = deserializeDate(1234);
  assert.ok(roundTrip instanceof Date);
  assert.equal(roundTrip.getTime(), 1234);

  assert.equal(computeBatchSize(1000), 501);
  assert.equal(computeBatchSize(1000, { first: 1, second: 2 }), 500);
});

test('vendored protocol constants match protocol version 1', () => {
  assert.equal(PROTOCOL_VERSION, 1);
  assert.equal(GRANT_TTL_MS, 10_000);
  assert.equal(GRANT_HEARTBEAT_MS, 5_000);
  assert.equal(GRANT_INTENT_POLL_MS, 250);
  assert.equal(GRANT_INTENT_TIMEOUT_MS, 15_000);
  assert.equal(APP_OWNER_PREFIX, 'app:');
  assert.equal(EXTERNAL_OWNER_PREFIX, 'ext:');
});

test('write protocol refuses legacy databases by default and guards the v1 write grant', async () => {
  const { db, cleanup } = createTempDatabase<AllusionDB_SQL>();
  try {
    await createBaselineSchema(db);
    assert.equal(await hasWriteProtocolSchema(db), false);
    const legacyAccess = await checkWriteAccess(db, 'app:tester');
    assert.deepEqual(legacyAccess, {
      allowed: false,
      legacy: true,
      owner: null,
      reason: 'legacy-database',
    });
    const allowedLegacy = await checkWriteAccess(db, 'app:tester', Date.now(), true);
    assert.deepEqual(allowedLegacy, { allowed: true, legacy: true, owner: null });

    await createWriteGrantTable(db);
    assert.equal(await hasWriteProtocolSchema(db), true);
    assert.equal(await readProtocolVersion(db), 1);

    await sql`UPDATE write_grant SET version = 2 WHERE id = 1`.execute(db);
    const versionAccess = await checkWriteAccess(db, 'app:tester', Date.now(), true);
    assert.equal(versionAccess.allowed, false);
    assert.equal(versionAccess.legacy, false);
    assert.equal(versionAccess.reason, 'protocol-version');
    await sql`UPDATE write_grant SET version = 1 WHERE id = 1`.execute(db);

    const unownedAccess = await checkWriteAccess(db, 'app:tester');
    assert.equal(unownedAccess.allowed, false);
    assert.equal(unownedAccess.legacy, false);
    assert.equal(unownedAccess.reason, 'grant-stale');

    assert.equal(
      await claimGrant(db, { owner: 'ext:test-run', ownerKind: 'external', now: 1000 }),
      true,
    );
    const claimed = await readGrant(db);
    assert.equal(claimed?.owner, 'ext:test-run');
    assert.equal(claimed?.ownerKind, 'external');
    assert.equal(claimed?.heartbeatAt, 1000);

    const ownerAccess = await checkWriteAccess(db, 'ext:test-run', 1500);
    assert.equal(ownerAccess.allowed, true);
    assert.equal(ownerAccess.owner, 'ext:test-run');
    const otherAccess = await checkWriteAccess(db, 'app:other', 1500);
    assert.equal(otherAccess.allowed, false);
    assert.equal(otherAccess.reason, 'grant-other');

    assert.equal(await releaseGrant(db, { owner: 'ext:test-run', now: 1500 }), true);
    const released = await readGrant(db);
    assert.equal(released?.owner, null);
  } finally {
    await cleanup();
  }
});
