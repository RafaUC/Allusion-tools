import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { sql } from 'kysely';

import {
  closeSharedBackend,
  getSharedBackend,
  openBackendAdapter,
} from '../src/index.ts';
import type { BackendAdapter } from '../src/index.ts';
import type { CoreConfig } from '../src/index.ts';
import { ROOT_LOCATIONS_TAG_ID, ROOT_TAG_ID } from '../src/vendor/allusion/api/tag.ts';
import { createAllusionFixture, type AllusionFixture } from './helpers/allusionFixture.ts';
import { assertTempPath, createTempDir } from './helpers/tempDb.ts';

interface GrantRow {
  owner: string | null;
  intent: string | null;
  intent_by: string | null;
  heartbeat_at: number | null;
}

/** Builds a resolved configuration pointing at a temporary fixture. */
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

/** Counts active Node timers to verify protocol timers are stopped. */
function countActiveTimeouts(): number {
  return process.getActiveResourcesInfo().filter((resource) => resource === 'Timeout').length;
}

/** Reads the write-grant row from the fixture database. */
function readWriteGrantRow(dbPath: string): GrantRow {
  const sqlite = new Database(dbPath, { readonly: true });
  try {
    return sqlite
      .prepare('SELECT owner, intent, intent_by, heartbeat_at FROM write_grant WHERE id = 1')
      .get() as GrantRow;
  } finally {
    sqlite.close();
  }
}

/** Counts rows in one fixture table using a short-lived read-only handle. */
function countRows(dbPath: string, table: 'tags'): number {
  const sqlite = new Database(dbPath, { readonly: true });
  try {
    const row = sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
    return Number(row.count);
  } finally {
    sqlite.close();
  }
}

test('opens a default-mode adapter and closes its connection idempotently', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    assert.equal(adapter.isClosed, false);
    assert.equal(adapter.config.dbPath, fixture.dbPath);
    assert.equal(adapter.config.readOnly, false);
    assert.ok(adapter.backend.getProtocolOwner().startsWith('app:'));

    const tags = await adapter.database.selectFrom('tags').select('id').execute();
    assert.deepEqual(
      tags.map((tag) => tag.id).sort(),
      [ROOT_LOCATIONS_TAG_ID, ROOT_TAG_ID].sort(),
    );

    const firstClose = adapter.close();
    const secondClose = adapter.close();
    assert.equal(firstClose, secondClose);
    await firstClose;
    assert.equal(adapter.isClosed, true);
    assert.throws(() => adapter?.database, /backend: closed/);
    await assert.rejects(async () => adapter?.backend.fetchTags());
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('shares one physical connection across concurrent and repeated callers', async () => {
  const fixture = createAllusionFixture();
  try {
    const config = fixtureConfig(fixture);
    const [first, second] = await Promise.all([
      getSharedBackend(config),
      getSharedBackend(config),
    ]);
    assert.equal(first, second);

    const third = await getSharedBackend(config);
    assert.equal(third, first);

    await sql`CREATE TEMP TABLE shared_connection_check (id INTEGER PRIMARY KEY)`.execute(
      first.database,
    );
    const tempTables = await sql<{ name: string }>`
      SELECT name FROM sqlite_temp_master
      WHERE type = 'table' AND name = 'shared_connection_check'
    `.execute(second.database);
    assert.deepEqual(
      tempTables.rows.map((row) => row.name),
      ['shared_connection_check'],
    );

    await closeSharedBackend();
    assert.equal(first.isClosed, true);
    await closeSharedBackend();

    const reopened = await getSharedBackend(config);
    assert.notEqual(reopened, first);
    assert.equal(reopened.isClosed, false);
  } finally {
    await closeSharedBackend();
    fixture.cleanup();
  }
});

test('rejects conflicting shared configurations while the adapter is open', async () => {
  const firstFixture = createAllusionFixture();
  const secondFixture = createAllusionFixture();
  try {
    const first = await getSharedBackend(fixtureConfig(firstFixture));

    await assert.rejects(
      getSharedBackend(fixtureConfig(secondFixture)),
      /backend: shared-config-conflict:/,
    );
    await assert.rejects(
      getSharedBackend(fixtureConfig(firstFixture, true)),
      /backend: shared-config-conflict:/,
    );

    const tags = await first.database.selectFrom('tags').select('id').execute();
    assert.equal(tags.length, 2);

    await closeSharedBackend();
    const second = await getSharedBackend(fixtureConfig(secondFixture));
    assert.equal(second.config.dbPath, secondFixture.dbPath);
  } finally {
    await closeSharedBackend();
    firstFixture.cleanup();
    secondFixture.cleanup();
  }
});

test('closes the shared adapter when close is requested during an open', async () => {
  const fixture = createAllusionFixture();
  try {
    const opening = getSharedBackend(fixtureConfig(fixture));
    const closing = closeSharedBackend();
    const [adapter] = await Promise.all([opening, closing]);
    assert.equal(adapter.isClosed, true);
    await closeSharedBackend();
  } finally {
    await closeSharedBackend();
    fixture.cleanup();
  }
});

test('clears shared state after an open failure and releases the connection', async () => {
  const badDir = createTempDir('allusion-tools-backend-failure-');
  const badDbPath = path.join(badDir, 'Allusion.sqlite');
  assertTempPath(badDbPath);
  fs.writeFileSync(badDbPath, '');

  const badConfig: CoreConfig = {
    dbPath: badDbPath,
    layout: 'explicit',
    profile: null,
    readOnly: false,
    dbPathSource: 'option:dbPath',
    readOnlySource: 'default',
    configFile: null,
  };

  const fixture = createAllusionFixture();
  try {
    await assert.rejects(getSharedBackend(badConfig), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^backend: open-failed:/);
      assert.ok(error.cause instanceof Error);
      return true;
    });

    const adapter = await getSharedBackend(fixtureConfig(fixture));
    assert.equal(adapter.config.dbPath, fixture.dbPath);
    await closeSharedBackend();
  } finally {
    await closeSharedBackend();
    fixture.cleanup();
    fs.rmSync(badDir, { recursive: true, force: true });
  }

  assert.equal(fs.existsSync(badDir), false);
});

test('releases an owned grant and stops protocol timers on close', async () => {
  const fixture = createAllusionFixture();
  const owner = 'ext:lifecycle-test';
  let adapter: BackendAdapter | undefined;
  try {
    const baselineTimeouts = countActiveTimeouts();
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      protocol: { actor: 'external', owner },
    });

    const claimed = await adapter.backend.claimProtocolGrant();
    assert.equal(claimed.owner, owner);

    let notifications = 0;
    adapter.backend.subscribeProtocolSnapshot(() => {
      notifications += 1;
    });
    await adapter.backend.getProtocolSnapshot();

    const openTimeouts = countActiveTimeouts();
    assert.ok(
      openTimeouts >= baselineTimeouts + 2,
      `expected heartbeat and watcher timers (${baselineTimeouts} -> ${openTimeouts})`,
    );

    await adapter.close();

    const grant = readWriteGrantRow(fixture.dbPath);
    assert.equal(grant.owner, null);
    assert.equal(grant.intent, null);
    assert.equal(grant.intent_by, null);
    assert.equal(grant.heartbeat_at, null);

    const callbacksAfterClose = notifications;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(notifications, callbacksAfterClose);
    assert.equal(countActiveTimeouts(), baselineTimeouts);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('enforces read-only mode at the SQLite handle', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture, true));
    const tags = await adapter.database.selectFrom('tags').select('id').execute();
    assert.deepEqual(tags, []);

    await assert.rejects(
      sql`
        INSERT INTO tags (
          id, name, date_added, color, is_hidden, is_visible_inherited, is_header,
          description, file_count, is_file_count_dirty
        )
        VALUES ('ro-test', 'Read only', 0, '', 0, 0, 0, '', 0, 0)
      `.execute(adapter.database),
      /readonly/i,
    );

    await adapter.close();
    assert.equal(countRows(fixture.dbPath, 'tags'), 0);
    assert.equal(readWriteGrantRow(fixture.dbPath).owner, null);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});
