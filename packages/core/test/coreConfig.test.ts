import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { resolveCoreConfig } from '../src/index.ts';
import { createTempDir } from './helpers/tempDb.ts';

/** Writes an empty placeholder file and creates its parent directories. */
function touchFile(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, '');
}

test('resolveCoreConfig resolves a direct installation directory', () => {
  const directory = createTempDir();
  try {
    const dbPath = path.join(directory, 'db', 'Allusion.sqlite');
    touchFile(dbPath);

    const config = resolveCoreConfig({ installationDir: directory });

    assert.equal(config.installationDir, directory);
    assert.equal(config.dbPath, dbPath);
    assert.equal(config.layout, 'direct');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('resolveCoreConfig resolves a portable installation directory', () => {
  const directory = createTempDir();
  try {
    const dbPath = path.join(directory, 'Allusion', 'db', 'Allusion.sqlite');
    touchFile(dbPath);

    const config = resolveCoreConfig({ installationDir: directory });

    assert.equal(config.installationDir, directory);
    assert.equal(config.dbPath, dbPath);
    assert.equal(config.layout, 'portable');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('resolveCoreConfig reports a missing Allusion database clearly', () => {
  const directory = createTempDir();
  try {
    assert.throws(
      () => resolveCoreConfig({ installationDir: directory }),
      /Allusion database not found for installation directory/,
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('resolveCoreConfig rejects an empty installation directory', () => {
  assert.throws(
    () => resolveCoreConfig({ installationDir: '   ' }),
    /requires an installation directory/,
  );
});
