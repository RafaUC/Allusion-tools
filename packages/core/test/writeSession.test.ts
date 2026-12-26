import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openBackendAdapter } from '../src/index.ts';
import type { BackendAdapter, CoreConfig, WriteRefusal } from '../src/index.ts';
import { ROOT_TAG_ID } from '../src/vendor/allusion/api/tag.ts';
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitFor(condition: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for condition');
    }
    await delay(5);
  }
}

function countActiveTimeouts(): number {
  return process.getActiveResourcesInfo().filter((resource) => resource === 'Timeout').length;
}

test('fails closed on legacy databases, read-only adapters and closed adapters', async () => {
  const legacyFixture = createAllusionFixture({ writeGrant: false });
  let legacyAdapter: BackendAdapter | undefined;
  try {
    legacyAdapter = await openBackendAdapter(fixtureConfig(legacyFixture));
    await assert.rejects(
      legacyAdapter.openWriteSession(),
      /write: legacy-database/,
    );
  } finally {
    await legacyAdapter?.close();
    legacyFixture.cleanup();
  }

  const readOnlyFixture = createAllusionFixture();
  let readOnlyAdapter: BackendAdapter | undefined;
  try {
    readOnlyAdapter = await openBackendAdapter(fixtureConfig(readOnlyFixture, true));
    await assert.rejects(
      readOnlyAdapter.openWriteSession(),
      /write: read-only/,
    );
  } finally {
    await readOnlyAdapter?.close();
    readOnlyFixture.cleanup();
  }

  const closedFixture = createAllusionFixture();
  let closedAdapter: BackendAdapter | undefined;
  try {
    closedAdapter = await openBackendAdapter(fixtureConfig(closedFixture));
    await closedAdapter.close();
    await assert.rejects(
      closedAdapter.openWriteSession(),
      /backend: closed/,
    );
  } finally {
    await closedAdapter?.close();
    closedFixture.cleanup();
  }
});

test('allows uncoordinated legacy writes only with allowLegacyWrites', async () => {
  const fixture = createAllusionFixture({ writeGrant: false });
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      allowLegacyWrites: true,
      notifyChange: () => {
        notifications += 1;
      },
    });
    const session = await adapter.openWriteSession();
    assert.equal(session.isLegacy, true);
    assert.equal(await session.heartbeat(), true);

    const result = await session.write(
      {
        operation: 'renameTag',
        entity: 'tags',
        ids: [ROOT_TAG_ID],
        count: 1,
      },
      async (trx) => {
        await trx
          .updateTable('tags')
          .set({ name: 'Legacy renamed' })
          .where('id', '=', ROOT_TAG_ID)
          .execute();
        return 'updated';
      },
    );
    assert.equal(result, 'updated');

    const row = await adapter.database
      .selectFrom('tags')
      .select('name')
      .where('id', '=', ROOT_TAG_ID)
      .executeTakeFirstOrThrow();
    assert.equal(row.name, 'Legacy renamed');
    assert.equal(notifications, 1);

    await session.release();
    await session.release();
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('backend write gate refuses legacy databases by default and allows them only with allowLegacyWrites', async () => {
  const refusedFixture = createAllusionFixture({ writeGrant: false });
  const refusedConnection = new SecondConnection(refusedFixture.dbPath);
  let refusedAdapter: BackendAdapter | undefined;
  try {
    const refusals: WriteRefusal[] = [];
    let notifications = 0;
    refusedAdapter = await openBackendAdapter(fixtureConfig(refusedFixture), {
      onWriteRefused: (refusal) => refusals.push(refusal),
      notifyChange: () => {
        notifications += 1;
      },
    });
    await refusedAdapter.backend.removeTags([ROOT_TAG_ID]);
    assert.equal(refusedConnection.readTagName(ROOT_TAG_ID), 'Root');
    assert.deepEqual(refusals, [
      {
        operation: 'removeTags',
        entity: 'tags',
        ids: [ROOT_TAG_ID],
        count: 1,
        reason: 'legacy-database',
      },
    ]);
    assert.equal(notifications, 0);
  } finally {
    await refusedAdapter?.close();
    refusedConnection.close();
    refusedFixture.cleanup();
  }

  const allowedFixture = createAllusionFixture({ writeGrant: false });
  const allowedConnection = new SecondConnection(allowedFixture.dbPath);
  let allowedAdapter: BackendAdapter | undefined;
  try {
    const refusals: WriteRefusal[] = [];
    let notifications = 0;
    allowedAdapter = await openBackendAdapter(fixtureConfig(allowedFixture), {
      allowLegacyWrites: true,
      onWriteRefused: (refusal) => refusals.push(refusal),
      notifyChange: () => {
        notifications += 1;
      },
    });
    await allowedAdapter.backend.removeTags([ROOT_TAG_ID]);
    assert.equal(allowedConnection.readTagName(ROOT_TAG_ID), undefined);
    assert.deepEqual(refusals, []);
    assert.equal(notifications, 1);
  } finally {
    await allowedAdapter?.close();
    allowedConnection.close();
    allowedFixture.cleanup();
  }
});

test('refuses unsupported protocol versions and missing grant rows', async () => {
  const versionFixture = createAllusionFixture({ writeGrantVersion: 2 });
  const versionConnection = new SecondConnection(versionFixture.dbPath);
  let versionAdapter: BackendAdapter | undefined;
  try {
    const refusals: WriteRefusal[] = [];
    let notifications = 0;
    versionAdapter = await openBackendAdapter(fixtureConfig(versionFixture), {
      allowLegacyWrites: true,
      onWriteRefused: (refusal) => refusals.push(refusal),
      notifyChange: () => {
        notifications += 1;
      },
    });
    await assert.rejects(
      versionAdapter.openWriteSession(),
      /write: protocol-version: 2/,
    );
    await versionAdapter.backend.removeTags([ROOT_TAG_ID]);
    assert.equal(versionConnection.readTagName(ROOT_TAG_ID), 'Root');
    assert.deepEqual(refusals, [
      {
        operation: 'removeTags',
        entity: 'tags',
        ids: [ROOT_TAG_ID],
        count: 1,
        reason: 'protocol-version',
      },
    ]);
    assert.equal(notifications, 0);
    assert.equal(versionConnection.readGrant().owner, null);
  } finally {
    await versionAdapter?.close();
    versionConnection.close();
    versionFixture.cleanup();
  }

  const missingFixture = createAllusionFixture();
  const missingConnection = new SecondConnection(missingFixture.dbPath);
  missingConnection.deleteGrantRow();
  let missingAdapter: BackendAdapter | undefined;
  try {
    const refusals: WriteRefusal[] = [];
    let notifications = 0;
    missingAdapter = await openBackendAdapter(fixtureConfig(missingFixture), {
      onWriteRefused: (refusal) => refusals.push(refusal),
      notifyChange: () => {
        notifications += 1;
      },
    });
    await assert.rejects(
      missingAdapter.openWriteSession(),
      /write: grant-missing/,
    );
    await missingAdapter.backend.removeTags([ROOT_TAG_ID]);
    assert.equal(missingConnection.readTagName(ROOT_TAG_ID), 'Root');
    assert.equal(refusals[0]?.reason, 'grant-missing');
    assert.equal(notifications, 0);
  } finally {
    await missingAdapter?.close();
    missingConnection.close();
    missingFixture.cleanup();
  }
});

test('claims, refreshes, takes over stale grants and releases idempotently', async () => {
  const fixture = createAllusionFixture();
  const second = new SecondConnection(fixture.dbPath);
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    const session = await adapter.openWriteSession();
    assert.ok(session.owner.startsWith('ext:'));
    assert.equal(session.isLegacy, false);

    const claimed = second.readGrant();
    assert.equal(claimed.owner, session.owner);
    assert.equal(claimed.owner_kind, 'external');
    assert.equal(typeof claimed.heartbeat_at, 'number');
    assert.equal(await session.heartbeat(), true);

    await session.release();
    assert.equal(second.readGrant().owner, null);
    await session.release();
    await assert.rejects(
      session.write({ operation: 'late', entity: 'tags' }, async () => 'never'),
      /write: session-released/,
    );

    second.claimAsApp('app:stale');
    second.makeStale('app:stale');
    const staleHeartbeat = second.readGrant().heartbeat_at;
    const takeover = await adapter.openWriteSession();
    assert.equal(takeover.owner, session.owner);
    const taken = second.readGrant();
    assert.equal(taken.owner, takeover.owner);
    assert.notEqual(taken.heartbeat_at, staleHeartbeat);
    await takeover.release();
  } finally {
    await adapter?.close();
    second.close();
    fixture.cleanup();
  }
});

test('retries external contention and fails after the acquisition timeout', async () => {
  const fixture = createAllusionFixture();
  const second = new SecondConnection(fixture.dbPath);
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    second.setOwner('ext:other-tool', 'external');

    await assert.rejects(
      adapter.openWriteSession({ pollIntervalMs: 10, acquireTimeoutMs: 60 }),
      /write: grant-other/,
    );
    assert.equal(second.readGrant().owner, 'ext:other-tool');

    setTimeout(() => {
      second.release();
    }, 30);
    const session = await adapter.openWriteSession({
      pollIntervalMs: 10,
      acquireTimeoutMs: 1000,
    });
    assert.equal(session.owner, adapter.backend.getProtocolOwner());
    assert.equal(second.readGrant().owner, session.owner);
    await session.release();
  } finally {
    await adapter?.close();
    second.close();
    fixture.cleanup();
  }
});

test('serializes concurrent in-process sessions', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    const order: string[] = [];

    const first = adapter.withWriteSession({ pollIntervalMs: 10 }, async (session) => {
      order.push('first-start');
      await delay(30);
      await session.write(
        {
          operation: 'firstRename',
          entity: 'tags',
          ids: [ROOT_TAG_ID],
          count: 1,
        },
        async (trx) => {
          await trx
            .updateTable('tags')
            .set({ name: 'First' })
            .where('id', '=', ROOT_TAG_ID)
            .execute();
        },
      );
      order.push('first-end');
      return 'first';
    });

    const second = adapter.withWriteSession({ pollIntervalMs: 10 }, async (session) => {
      order.push('second-start');
      await session.write(
        {
          operation: 'secondRename',
          entity: 'tags',
          ids: [ROOT_TAG_ID],
          count: 1,
        },
        async (trx) => {
          await trx
            .updateTable('tags')
            .set({ name: 'Second' })
            .where('id', '=', ROOT_TAG_ID)
            .execute();
        },
      );
      order.push('second-end');
      return 'second';
    });

    assert.deepEqual(await Promise.all([first, second]), ['first', 'second']);
    assert.deepEqual(order, ['first-start', 'first-end', 'second-start', 'second-end']);

    const row = await adapter.database
      .selectFrom('tags')
      .select('name')
      .where('id', '=', ROOT_TAG_ID)
      .executeTakeFirstOrThrow();
    assert.equal(row.name, 'Second');
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('handles app intent handover grants, denials and timeouts', async () => {
  const fixture = createAllusionFixture();
  const second = new SecondConnection(fixture.dbPath);
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    const owner = adapter.backend.getProtocolOwner();
    second.claimAsApp('app:running');

    const opening = adapter.openWriteSession({
      pollIntervalMs: 10,
      acquireTimeoutMs: 1000,
      handshakeTimeoutMs: 1000,
    });
    await waitFor(() => {
      const grant = second.readGrant();
      return grant.intent === 'request-write' && grant.intent_by === owner;
    });
    second.grantIntentTo(owner);

    const granted = await opening;
    assert.equal(granted.owner, owner);
    const grantedRow = second.readGrant();
    assert.equal(grantedRow.owner, owner);
    assert.equal(grantedRow.intent, null);
    assert.equal(grantedRow.intent_by, null);
    await granted.release();

    second.claimAsApp('app:running');
    const deniedOpening = adapter.openWriteSession({
      pollIntervalMs: 10,
      acquireTimeoutMs: 1000,
      handshakeTimeoutMs: 1000,
    });
    await waitFor(() => second.readGrant().intent_by === owner);
    second.denyPendingIntent('busy');
    await assert.rejects(
      deniedOpening,
      /write: handshake-denied: busy/,
    );
    const deniedRow = second.readGrant();
    assert.equal(deniedRow.intent, null);
    assert.equal(deniedRow.intent_by, null);
    assert.equal(deniedRow.denied_reason, 'busy');

    second.claimAsApp('app:running');
    await assert.rejects(
      adapter.openWriteSession({
        pollIntervalMs: 10,
        acquireTimeoutMs: 1000,
        handshakeTimeoutMs: 60,
      }),
      /write: handshake-timeout/,
    );
    const timedOutRow = second.readGrant();
    assert.equal(timedOutRow.owner, 'app:running');
    assert.equal(timedOutRow.intent, null);
    assert.equal(timedOutRow.intent_by, null);
  } finally {
    await adapter?.close();
    second.close();
    fixture.cleanup();
  }
});

test('keeps heartbeat opt-in, refreshes explicitly and cleans up timers', async () => {
  const fixture = createAllusionFixture();
  const second = new SecondConnection(fixture.dbPath);
  const baselineTimeouts = countActiveTimeouts();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));

    const fastSession = await adapter.openWriteSession();
    await delay(20);
    assert.equal(countActiveTimeouts(), baselineTimeouts);
    await fastSession.release();

    const heartbeatSession = await adapter.openWriteSession({
      heartbeat: true,
      heartbeatIntervalMs: 20,
    });
    await delay(10);
    assert.ok(countActiveTimeouts() >= baselineTimeouts + 1);

    const firstHeartbeat = second.readGrant().heartbeat_at as number;
    second.setHeartbeat(heartbeatSession.owner, firstHeartbeat - 1000);
    const staleValue = firstHeartbeat - 1000;
    await waitFor(() => (second.readGrant().heartbeat_at ?? staleValue) > staleValue);
    assert.equal(await heartbeatSession.heartbeat(), true);

    await heartbeatSession.release();
    assert.equal(second.readGrant().owner, null);
    await delay(20);
    assert.equal(countActiveTimeouts(), baselineTimeouts);

    const losingSession = await adapter.openWriteSession({
      heartbeat: true,
      heartbeatIntervalMs: 20,
    });
    second.setOwner('app:other', 'app');
    await delay(80);

    assert.equal(await losingSession.heartbeat(), false);
    await assert.rejects(
      losingSession.write({ operation: 'lostWrite', entity: 'tags' }, async () => 'never'),
      /write: session-lost/,
    );
    await losingSession.release();
    assert.equal(second.readGrant().owner, 'app:other');
    await delay(20);
    assert.equal(countActiveTimeouts(), baselineTimeouts);
  } finally {
    await adapter?.close();
    second.close();
    fixture.cleanup();
  }
});

test('notifies only after a direct write commits and isolates listener failures', async () => {
  const fixture = createAllusionFixture();
  const second = new SecondConnection(fixture.dbPath);
  let adapter: BackendAdapter | undefined;
  try {
    let callbackCount = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        callbackCount += 1;
      },
    });
    let observedName: string | undefined;
    let listenerCount = 0;
    const unsubscribeCounting = adapter.onChange(() => {
      listenerCount += 1;
      observedName = second.readTagName(ROOT_TAG_ID);
    });
    const unsubscribeFailing = adapter.onChange(() => {
      throw new Error('listener failed');
    });
    const session = await adapter.openWriteSession();

    await session.write(
      {
        operation: 'renameTag',
        entity: 'tags',
        ids: [ROOT_TAG_ID],
        count: 1,
      },
      async (trx) => {
        await trx
          .updateTable('tags')
          .set({ name: 'Committed' })
          .where('id', '=', ROOT_TAG_ID)
          .execute();
      },
    );
    assert.equal(observedName, 'Committed');
    assert.equal(callbackCount, 1);
    assert.equal(listenerCount, 1);

    await assert.rejects(
      session.write(
        {
          operation: 'renameTag',
          entity: 'tags',
          ids: [ROOT_TAG_ID],
          count: 1,
        },
        async (trx) => {
          await trx
            .updateTable('tags')
            .set({ name: 'Rolled back' })
            .where('id', '=', ROOT_TAG_ID)
            .execute();
          throw new Error('mutation failed');
        },
      ),
      /mutation failed/,
    );
    assert.equal(second.readTagName(ROOT_TAG_ID), 'Committed');
    assert.equal(callbackCount, 1);
    assert.equal(listenerCount, 1);
    await assert.rejects(adapter.waitForPendingWrites(), /mutation failed/);

    unsubscribeFailing();
    await session.write(
      {
        operation: 'renameTag',
        entity: 'tags',
        ids: [ROOT_TAG_ID],
        count: 1,
        notify: false,
      },
      async (trx) => {
        await trx
          .updateTable('tags')
          .set({ name: 'Silent' })
          .where('id', '=', ROOT_TAG_ID)
          .execute();
      },
    );
    assert.equal(second.readTagName(ROOT_TAG_ID), 'Silent');
    assert.equal(callbackCount, 1);
    assert.equal(listenerCount, 1);

    await session.write(
      {
        operation: 'renameTag',
        entity: 'tags',
        ids: [ROOT_TAG_ID],
        count: 1,
      },
      async (trx) => {
        await trx
          .updateTable('tags')
          .set({ name: 'Final' })
          .where('id', '=', ROOT_TAG_ID)
          .execute();
      },
    );
    assert.equal(observedName, 'Final');
    assert.equal(callbackCount, 2);
    assert.equal(listenerCount, 2);

    unsubscribeCounting();
    await session.write(
      {
        operation: 'renameTag',
        entity: 'tags',
        ids: [ROOT_TAG_ID],
        count: 1,
      },
      async (trx) => {
        await trx
          .updateTable('tags')
          .set({ name: 'Unobserved' })
          .where('id', '=', ROOT_TAG_ID)
          .execute();
      },
    );
    assert.equal(second.readTagName(ROOT_TAG_ID), 'Unobserved');
    assert.equal(callbackCount, 3);
    assert.equal(listenerCount, 2);
    await session.release();
  } finally {
    await adapter?.close();
    second.close();
    fixture.cleanup();
  }
});

test('refuses guarded writes when the grant is lost and preserves the refusal cause', async () => {
  const fixture = createAllusionFixture();
  const second = new SecondConnection(fixture.dbPath);
  let adapter: BackendAdapter | undefined;
  try {
    const refusals: WriteRefusal[] = [];
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      onWriteRefused: (refusal) => refusals.push(refusal),
      notifyChange: () => {
        notifications += 1;
      },
    });
    const session = await adapter.openWriteSession();
    second.setOwner('ext:other-tool', 'external');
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
        assert.equal(error.message, 'write: refused: grant-other: renameTag');
        assert.deepEqual(error.cause, {
          operation: 'renameTag',
          entity: 'tags',
          ids: [ROOT_TAG_ID],
          count: 1,
          reason: 'grant-other',
        });
        return true;
      },
    );
    const refusal: WriteRefusal = {
      operation: 'renameTag',
      entity: 'tags',
      ids: [ROOT_TAG_ID],
      count: 1,
      reason: 'grant-other',
    };
    assert.equal(actionRan, false);
    assert.deepEqual(refusals, [refusal]);
    assert.equal(notifications, 0);
    assert.equal(second.readTagName(ROOT_TAG_ID), 'Root');
    await assert.rejects(
      adapter.waitForPendingWrites(),
      /write: refused: grant-other: renameTag/,
    );

    await session.release();
    assert.equal(second.readGrant().owner, 'ext:other-tool');
  } finally {
    await adapter?.close();
    second.close();
    fixture.cleanup();
  }
});

test('drains pending writes, stops heartbeat and releases the grant on close', async () => {
  const fixture = createAllusionFixture();
  const second = new SecondConnection(fixture.dbPath);
  const baselineTimeouts = countActiveTimeouts();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    const session = await adapter.openWriteSession({
      heartbeat: true,
      heartbeatIntervalMs: 20,
    });
    assert.ok(countActiveTimeouts() >= baselineTimeouts + 1);

    let firstStarted = false;
    const firstWrite = session.write(
      {
        operation: 'slowWrite',
        entity: 'tags',
        ids: [ROOT_TAG_ID],
        count: 1,
      },
      async (trx) => {
        firstStarted = true;
        await delay(30);
        await trx
          .updateTable('tags')
          .set({ name: 'Drained' })
          .where('id', '=', ROOT_TAG_ID)
          .execute();
        return 'drained';
      },
    );
    await waitFor(() => firstStarted);
    await adapter.waitForPendingWrites();
    assert.equal(await firstWrite, 'drained');
    assert.equal(second.readTagName(ROOT_TAG_ID), 'Drained');

    let secondStarted = false;
    const secondWrite = session.write(
      {
        operation: 'slowWrite',
        entity: 'tags',
        ids: [ROOT_TAG_ID],
        count: 1,
      },
      async (trx) => {
        secondStarted = true;
        await delay(30);
        await trx
          .updateTable('tags')
          .set({ name: 'Closed' })
          .where('id', '=', ROOT_TAG_ID)
          .execute();
        return 'closed';
      },
    );
    await waitFor(() => secondStarted);
    const closing = adapter.close();
    assert.equal(await secondWrite, 'closed');
    await closing;

    assert.equal(second.readTagName(ROOT_TAG_ID), 'Closed');
    const grant = second.readGrant();
    assert.equal(grant.owner, null);
    assert.equal(grant.intent, null);
    assert.equal(grant.intent_by, null);
    await session.release();
    await assert.rejects(
      session.write({ operation: 'postClose', entity: 'tags' }, async () => 'never'),
      /backend: closed/,
    );
    await delay(20);
    assert.equal(countActiveTimeouts(), baselineTimeouts);
  } finally {
    await adapter?.close();
    second.close();
    fixture.cleanup();
  }
});

test('cleans up sessions and connection before reporting a failed pending write on close', async () => {
  const fixture = createAllusionFixture();
  const second = new SecondConnection(fixture.dbPath);
  const baselineTimeouts = countActiveTimeouts();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    const session = await adapter.openWriteSession({
      heartbeat: true,
      heartbeatIntervalMs: 20,
    });
    let started = false;
    const pending = session.write(
      {
        operation: 'failingWrite',
        entity: 'tags',
        ids: [ROOT_TAG_ID],
        count: 1,
      },
      async (trx) => {
        started = true;
        await trx
          .updateTable('tags')
          .set({ name: 'Uncommitted' })
          .where('id', '=', ROOT_TAG_ID)
          .execute();
        await delay(30);
        throw new Error('write failed');
      },
    );
    void pending.catch(() => {});
    await waitFor(() => started);

    const closing = adapter.close();
    await assert.rejects(closing, (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'backend: close-failed: write failed');
      assert.ok(error.cause instanceof Error);
      assert.equal(error.cause.message, 'write failed');
      return true;
    });
    await assert.rejects(pending, /write failed/);

    assert.equal(adapter.isClosed, true);
    assert.equal(second.readTagName(ROOT_TAG_ID), 'Root');
    const grant = second.readGrant();
    assert.equal(grant.owner, null);
    assert.equal(grant.intent, null);
    await delay(20);
    assert.equal(countActiveTimeouts(), baselineTimeouts);
  } finally {
    await adapter?.close().catch(() => {});
    second.close();
    fixture.cleanup();
  }
});
