import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import {
  REQUIRED_MIGRATIONS,
  SUPPORTED_MIGRATIONS,
  SUPPORTED_PROTOCOL_VERSION,
  inspectDatabase,
  openBackendAdapter,
} from '../src/index.ts';
import type { BackendAdapter, CoreConfig, WriteRefusal } from '../src/index.ts';
import { ROOT_TAG_ID } from '../src/vendor/allusion/api/tag.ts';
import { PROTOCOL_VERSION } from '../src/vendor/allusion/backend/writeProtocol.ts';
import { createAllusionFixture, type AllusionFixture } from './helpers/allusionFixture.ts';
import { SecondConnection } from './helpers/secondConnection.ts';

function fixtureConfig(fixture: AllusionFixture, readOnly = false): CoreConfig {
  return {
    dbPath: fixture.dbPath,
    layout: 'explicit',
    profile: null,
    readOnly,
    dbPathSource: 'option:dbPath',
    readOnlySource: 'option:readOnly',
    configFile: null,
  };
}

test('compatibility metadata matches package metadata and protocol version', () => {
  const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8')) as {
    allusion?: { schemaMigrations?: string[]; writeProtocolVersions?: number[] };
  };
  assert.deepEqual([...SUPPORTED_MIGRATIONS], packageJson.allusion?.schemaMigrations);
  assert.deepEqual([SUPPORTED_PROTOCOL_VERSION], packageJson.allusion?.writeProtocolVersions);
  assert.equal(SUPPORTED_PROTOCOL_VERSION, PROTOCOL_VERSION);
});

test('reports compatible databases, read-only policy and closed adapters', async () => {
  const fixture = createAllusionFixture();
  const second = new SecondConnection(fixture.dbPath);
  let adapter: BackendAdapter | undefined;
  let readOnlyAdapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    const report = await inspectDatabase(adapter);
    assert.deepEqual(report, {
      status: 'compatible',
      migrations: {
        required: [...REQUIRED_MIGRATIONS],
        applied: [...SUPPORTED_MIGRATIONS],
        missing: [],
        unknown: [],
      },
      protocol: { present: true, version: 1, classification: 'v1' },
      canRead: true,
      canWrite: true,
      reasons: [],
    });
    assert.equal(second.readGrant().owner, null);

    await adapter.close();
    await assert.rejects(inspectDatabase(adapter), /backend: closed/);

    readOnlyAdapter = await openBackendAdapter(fixtureConfig(fixture, true));
    const readOnlyReport = await inspectDatabase(readOnlyAdapter);
    assert.equal(readOnlyReport.status, 'compatible');
    assert.equal(readOnlyReport.canRead, true);
    assert.equal(readOnlyReport.canWrite, false);
    assert.deepEqual(readOnlyReport.reasons, ['read-only']);
  } finally {
    await adapter?.close();
    await readOnlyAdapter?.close();
    second.close();
    fixture.cleanup();
  }
});

test('supports general operations without optional file-group capability', async () => {
  const fixture = createAllusionFixture({ migrations: REQUIRED_MIGRATIONS, fileGroups: false });
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });
    const report = await inspectDatabase(adapter);
    assert.equal(report.status, 'compatible');
    assert.deepEqual(report.migrations.missing, []);
    assert.equal(report.canWrite, true);

    await adapter.database
      .insertInto('extraProperties')
      .values({
        id: 'ep-legacy-stored',
        type: 'number',
        name: 'Existing Legacy',
        dateAdded: 1,
      })
      .execute();
    const properties = await adapter.readExtraProperties();
    assert.deepEqual(properties, [
      {
        id: 'ep-legacy-stored',
        type: 'number',
        name: 'Existing Legacy',
        dateAdded: new Date(1),
        isGroup: false,
      },
    ]);
    const property = await adapter.createExtraProperty({ name: 'Legacy', type: 'number' });
    assert.equal(property.isGroup, false);
    const updatedProperty = await adapter.updateExtraProperty(property.id, {
      name: 'Legacy Updated',
    });
    assert.equal(updatedProperty.name, 'Legacy Updated');
    assert.equal(updatedProperty.isGroup, false);
    assert.equal(notifications, 2);

    await assert.rejects(
      adapter.createExtraProperty({ name: 'Group', type: 'number', isGroup: true }),
      /write: schema-missing/,
    );
    await assert.rejects(
      adapter.updateGroupFileRanks({
        groupId: property.id,
        updates: [{ fileId: 'missing-file', rank: 0 }],
      }),
      /write: schema-missing/,
    );
    assert.equal(notifications, 2);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('requires the 006 schema cleanup and file tag count migration', async () => {
  const fixture = createAllusionFixture({
    migrations: SUPPORTED_MIGRATIONS.filter(
      (name) => name !== '006_ep_values_cleanup_and_file_tag_count',
    ),
  });
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    const report = await inspectDatabase(adapter);
    assert.equal(report.status, 'invalid');
    assert.deepEqual(report.migrations.missing, [
      '006_ep_values_cleanup_and_file_tag_count',
    ]);
    assert.equal(report.canRead, true);
    assert.equal(report.canWrite, false);
    assert.deepEqual(report.reasons, ['schema-missing']);
    await assert.rejects(adapter.openWriteSession(), /write: schema-missing/);
    await assert.rejects(
      adapter.refreshFileTagCounts(['missing-file']),
      /write: schema-missing/,
    );
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('classifies legacy databases and scopes the legacy write override', async () => {
  const fixture = createAllusionFixture({ writeGrant: false });
  let adapter: BackendAdapter | undefined;
  let legacyAdapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    const report = await inspectDatabase(adapter);
    assert.equal(report.status, 'legacy');
    assert.equal(report.protocol.present, false);
    assert.equal(report.protocol.version, null);
    assert.equal(report.protocol.classification, 'legacy');
    assert.deepEqual(report.migrations.missing, [
      '004_write_grant',
      '006_ep_values_cleanup_and_file_tag_count',
    ]);
    assert.equal(report.canRead, true);
    assert.equal(report.canWrite, false);
    assert.deepEqual(report.reasons, ['legacy-database']);

    legacyAdapter = await openBackendAdapter(fixtureConfig(fixture), {
      allowLegacyWrites: true,
    });
    const overrideReport = await inspectDatabase(legacyAdapter);
    assert.equal(overrideReport.status, 'legacy');
    assert.equal(overrideReport.canWrite, true);
    assert.deepEqual(overrideReport.reasons, []);
  } finally {
    await adapter?.close();
    await legacyAdapter?.close();
    fixture.cleanup();
  }
});

test('classifies newer databases from the migration ledger and protocol version', async () => {
  const ledgerFixture = createAllusionFixture({
    migrations: [...SUPPORTED_MIGRATIONS, '999_future_feature'],
  });
  let ledgerAdapter: BackendAdapter | undefined;
  try {
    ledgerAdapter = await openBackendAdapter(fixtureConfig(ledgerFixture));
    const report = await inspectDatabase(ledgerAdapter);
    assert.equal(report.status, 'newer');
    assert.deepEqual(report.migrations.applied, [...SUPPORTED_MIGRATIONS, '999_future_feature']);
    assert.deepEqual(report.migrations.unknown, ['999_future_feature']);
    assert.equal(report.protocol.classification, 'v1');
    assert.equal(report.canRead, true);
    assert.equal(report.canWrite, false);
    assert.deepEqual(report.reasons, ['schema-newer']);
  } finally {
    await ledgerAdapter?.close();
    ledgerFixture.cleanup();
  }

  const protocolFixture = createAllusionFixture({ writeGrantVersion: 2 });
  let protocolAdapter: BackendAdapter | undefined;
  try {
    protocolAdapter = await openBackendAdapter(fixtureConfig(protocolFixture));
    const report = await inspectDatabase(protocolAdapter);
    assert.equal(report.status, 'newer');
    assert.deepEqual(report.protocol, { present: true, version: 2, classification: 'newer' });
    assert.equal(report.canRead, true);
    assert.equal(report.canWrite, false);
    assert.deepEqual(report.reasons, ['protocol-version']);
  } finally {
    await protocolAdapter?.close();
    protocolFixture.cleanup();
  }
});

test('classifies invalid schemas and malformed protocol state deterministically', async () => {
  const missingMigrationFixture = createAllusionFixture({
    migrations: SUPPORTED_MIGRATIONS.filter((name) => name !== '003_tag_palettes'),
  });
  let missingMigrationAdapter: BackendAdapter | undefined;
  try {
    missingMigrationAdapter = await openBackendAdapter(fixtureConfig(missingMigrationFixture));
    const report = await inspectDatabase(missingMigrationAdapter);
    assert.equal(report.status, 'invalid');
    assert.deepEqual(report.migrations.missing, ['003_tag_palettes']);
    assert.equal(report.protocol.classification, 'v1');
    assert.equal(report.canRead, true);
    assert.equal(report.canWrite, false);
    assert.deepEqual(report.reasons, ['schema-missing']);
  } finally {
    await missingMigrationAdapter?.close();
    missingMigrationFixture.cleanup();
  }

  const malformedFixture = createAllusionFixture();
  const malformedConnection = new SecondConnection(malformedFixture.dbPath);
  let malformedAdapter: BackendAdapter | undefined;
  try {
    malformedConnection.deleteGrantRow();
    malformedAdapter = await openBackendAdapter(fixtureConfig(malformedFixture));
    const report = await inspectDatabase(malformedAdapter);
    assert.equal(report.status, 'invalid');
    assert.deepEqual(report.protocol, { present: true, version: null, classification: 'invalid' });
    assert.equal(report.canRead, true);
    assert.equal(report.canWrite, false);
    assert.deepEqual(report.reasons, ['grant-missing']);
  } finally {
    await malformedAdapter?.close();
    malformedConnection.close();
    malformedFixture.cleanup();
  }

  const noBaselineFixture = createAllusionFixture({ coreSchema: false });
  let noBaselineAdapter: BackendAdapter | undefined;
  try {
    noBaselineAdapter = await openBackendAdapter(fixtureConfig(noBaselineFixture, true));
    const report = await inspectDatabase(noBaselineAdapter);
    assert.equal(report.status, 'invalid');
    assert.equal(report.canRead, false);
    assert.equal(report.canWrite, false);
    assert.deepEqual(report.reasons, ['database-invalid']);
  } finally {
    await noBaselineAdapter?.close();
    noBaselineFixture.cleanup();
  }
});

test('refuses backend and guarded writes on unsupported databases', async () => {
  const newerFixture = createAllusionFixture({
    migrations: [...SUPPORTED_MIGRATIONS, '999_future_feature'],
  });
  const newerConnection = new SecondConnection(newerFixture.dbPath);
  let newerAdapter: BackendAdapter | undefined;
  try {
    const refusals: WriteRefusal[] = [];
    let notifications = 0;
    newerAdapter = await openBackendAdapter(fixtureConfig(newerFixture), {
      allowLegacyWrites: true,
      onWriteRefused: (refusal) => refusals.push(refusal),
      notifyChange: () => {
        notifications += 1;
      },
    });
    await assert.rejects(newerAdapter.openWriteSession(), /write: schema-newer/);
    await newerAdapter.backend.removeTags([ROOT_TAG_ID]);
    assert.equal(newerConnection.readTagName(ROOT_TAG_ID), 'Root');
    assert.equal(refusals[0]?.reason, 'schema-newer');
    assert.equal(notifications, 0);
  } finally {
    await newerAdapter?.close();
    newerConnection.close();
    newerFixture.cleanup();
  }

  const missingFixture = createAllusionFixture({
    migrations: SUPPORTED_MIGRATIONS.filter((name) => name !== '003_tag_palettes'),
  });
  const missingConnection = new SecondConnection(missingFixture.dbPath);
  let missingAdapter: BackendAdapter | undefined;
  try {
    const refusals: WriteRefusal[] = [];
    let notifications = 0;
    missingAdapter = await openBackendAdapter(fixtureConfig(missingFixture), {
      allowLegacyWrites: true,
      onWriteRefused: (refusal) => refusals.push(refusal),
      notifyChange: () => {
        notifications += 1;
      },
    });
    await assert.rejects(missingAdapter.openWriteSession(), /write: schema-missing/);
    await missingAdapter.backend.removeTags([ROOT_TAG_ID]);
    assert.equal(missingConnection.readTagName(ROOT_TAG_ID), 'Root');
    assert.equal(refusals[0]?.reason, 'schema-missing');
    assert.equal(notifications, 0);
  } finally {
    await missingAdapter?.close();
    missingConnection.close();
    missingFixture.cleanup();
  }

  const guardedFixture = createAllusionFixture();
  const guardedConnection = new SecondConnection(guardedFixture.dbPath);
  let guardedAdapter: BackendAdapter | undefined;
  try {
    const refusals: WriteRefusal[] = [];
    let notifications = 0;
    guardedAdapter = await openBackendAdapter(fixtureConfig(guardedFixture), {
      onWriteRefused: (refusal) => refusals.push(refusal),
      notifyChange: () => {
        notifications += 1;
      },
    });
    const session = await guardedAdapter.openWriteSession();
    guardedConnection.addMigration('999_future_feature');
    let actionRan = false;
    await assert.rejects(
      session.write(
        {
          operation: 'renameTag',
          entity: 'tags',
          ids: [ROOT_TAG_ID],
          count: 1,
        },
        async (trx) => {
          actionRan = true;
          await trx
            .updateTable('tags')
            .set({ name: 'Should not write' })
            .where('id', '=', ROOT_TAG_ID)
            .execute();
        },
      ),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, 'write: refused: schema-newer: renameTag');
        assert.equal((error.cause as WriteRefusal).reason, 'schema-newer');
        return true;
      },
    );
    assert.equal(actionRan, false);
    assert.equal(guardedConnection.readTagName(ROOT_TAG_ID), 'Root');
    assert.equal(refusals[0]?.reason, 'schema-newer');
    assert.equal(notifications, 0);
    await assert.rejects(
      guardedAdapter.waitForPendingWrites(),
      /write: refused: schema-newer: renameTag/,
    );
    await session.release();
  } finally {
    await guardedAdapter?.close();
    guardedConnection.close();
    guardedFixture.cleanup();
  }
});
