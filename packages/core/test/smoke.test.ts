import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertTempPath, createTempDatabase } from './helpers/tempDb.ts';

interface SmokeRow {
  id: number;
  name: string;
}

interface SmokeDb {
  smoke: SmokeRow;
}

test('temporary database is isolated, usable and cleaned up', async () => {
  const { dir, dbPath, db, cleanup } = createTempDatabase<SmokeDb>();
  try {
    const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(dbPath));
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));

    await db.schema
      .createTable('smoke')
      .addColumn('id', 'integer', (column) => column.primaryKey())
      .addColumn('name', 'text', (column) => column.notNull())
      .execute();
    await db.insertInto('smoke').values({ id: 1, name: 'temp' }).execute();

    const rows = await db.selectFrom('smoke').selectAll().execute();
    assert.deepEqual(rows, [{ id: 1, name: 'temp' }]);
  } finally {
    await cleanup();
  }

  assert.equal(fs.existsSync(dir), false);
  assert.equal(fs.existsSync(`${dbPath}-wal`), false);
  await cleanup();
});

test('test helpers reject database paths outside the OS temp directory', () => {
  assert.throws(() => assertTempPath(path.join(process.cwd(), 'allusion.sqlite')));
  assert.throws(() => assertTempPath(path.join(os.tmpdir(), '..', 'escape.sqlite')));
  assert.doesNotThrow(() => assertTempPath(path.join(os.tmpdir(), 'allusion-tools-check.sqlite')));
});
