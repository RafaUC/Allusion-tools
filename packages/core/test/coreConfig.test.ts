import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { resolveCoreConfig } from '../src/index.ts';
import type { AllusionProfile, CoreConfig, CoreConfigInput } from '../src/index.ts';
import { createTempDir } from './helpers/tempDb.ts';

/** Runs a test callback with a temporary directory and always removes it afterwards. */
function withTempDirectory(run: (directory: string) => void): void {
  const directory = createTempDir();
  try {
    run(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Creates an empty file at the path of a given Allusion database location. */
function createDatabaseFile(root: string, ...segments: string[]): string {
  const dbPath = path.join(root, ...segments, 'Allusion.sqlite');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.writeFileSync(dbPath, '');
  return dbPath;
}

/** Resolves config while capturing its stderr log line. */
function resolveWithLog(input: CoreConfigInput): { config: CoreConfig; logs: string[] } {
  const logs: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map((arg) => String(arg)).join(' '));
  };
  try {
    return { config: resolveCoreConfig(input), logs };
  } finally {
    console.error = originalError;
  }
}

test('resolves a direct installation directory', () => {
  withTempDirectory((directory) => {
    const dbPath = createDatabaseFile(directory, 'db');
    const { config, logs } = resolveWithLog({
      installationDir: directory,
      env: {},
      platform: 'win32',
      homeDir: directory,
    });

    assert.equal(config.dbPath, dbPath);
    assert.equal(config.layout, 'direct');
    assert.equal(config.profile, null);
    assert.equal(config.readOnly, false);
    assert.equal(config.dbPathSource, 'option:installationDir');
    assert.equal(config.readOnlySource, 'default');
    assert.equal(logs.length, 1);
    assert.ok(logs[0].startsWith('[core-config] '));
    const logged = JSON.parse(logs[0].slice('[core-config] '.length));
    assert.equal(logged.dbPath, dbPath);
  });
});

test('resolves a portable installation directory', () => {
  withTempDirectory((directory) => {
    const dbPath = createDatabaseFile(directory, 'Allusion', 'db');
    const { config } = resolveWithLog({ installationDir: directory, env: {} });

    assert.equal(config.dbPath, dbPath);
    assert.equal(config.layout, 'portable');
    assert.equal(config.dbPathSource, 'option:installationDir');
  });
});

test('resolves explicit dbPath values including relative and tilde paths', () => {
  withTempDirectory((directory) => {
    const dbPath = createDatabaseFile(directory);

    const absolute = resolveWithLog({ dbPath, env: {} }).config;
    assert.equal(absolute.dbPath, dbPath);
    assert.equal(absolute.layout, 'explicit');
    assert.equal(absolute.dbPathSource, 'option:dbPath');

    const relativePath = path.relative(process.cwd(), dbPath);
    const relative = resolveWithLog({ dbPath: relativePath, env: {} }).config;
    assert.equal(relative.dbPath, dbPath);

    const tilde = resolveWithLog({
      dbPath: '~/Allusion.sqlite',
      env: {},
      homeDir: directory,
    }).config;
    assert.equal(tilde.dbPath, dbPath);
  });
});

test('uses environment fallbacks and respects option precedence', () => {
  withTempDirectory((directory) => {
    const envDbPath = createDatabaseFile(directory, 'env-db');
    const installationDbPath = createDatabaseFile(directory, 'installation', 'db');
    const explicitDbPath = createDatabaseFile(directory, 'explicit');

    const fromDbPathEnv = resolveWithLog({
      env: { ALLUSION_TOOLS_DB_PATH: envDbPath },
      platform: 'win32',
      homeDir: directory,
    }).config;
    assert.equal(fromDbPathEnv.dbPath, envDbPath);
    assert.equal(fromDbPathEnv.dbPathSource, 'env:ALLUSION_TOOLS_DB_PATH');

    const fromInstallationEnv = resolveWithLog({
      env: {
        ALLUSION_TOOLS_DB_PATH: envDbPath,
        ALLUSION_TOOLS_INSTALLATION_DIR: path.dirname(path.dirname(installationDbPath)),
      },
      platform: 'win32',
      homeDir: directory,
    }).config;
    assert.equal(fromInstallationEnv.dbPath, envDbPath);

    const fromEnvInstallationOnly = resolveWithLog({
      env: { ALLUSION_TOOLS_INSTALLATION_DIR: path.dirname(path.dirname(installationDbPath)) },
      platform: 'win32',
      homeDir: directory,
    }).config;
    assert.equal(fromEnvInstallationOnly.dbPath, installationDbPath);
    assert.equal(fromEnvInstallationOnly.dbPathSource, 'env:ALLUSION_TOOLS_INSTALLATION_DIR');

    const explicitWins = resolveWithLog({
      dbPath: explicitDbPath,
      env: { ALLUSION_TOOLS_DB_PATH: envDbPath },
      platform: 'win32',
      homeDir: directory,
    }).config;
    assert.equal(explicitWins.dbPath, explicitDbPath);
    assert.equal(explicitWins.dbPathSource, 'option:dbPath');
  });
});

test('rejects conflicting explicit options', () => {
  assert.throws(
    () => resolveCoreConfig({ dbPath: 'a.sqlite', installationDir: 'b', env: {} }),
    /config: conflicting-options: dbPath,installationDir/,
  );
  assert.throws(
    () => resolveCoreConfig({ installationDir: 'b', profile: 'prod', env: {} }),
    /config: conflicting-options: installationDir,profile/,
  );
  assert.throws(
    () => resolveCoreConfig({ dbPath: 'a.sqlite', profile: 'prod', env: {} }),
    /config: conflicting-options: dbPath,profile/,
  );
});

test('validates paths, profiles and environment values with short errors', () => {
  withTempDirectory((directory) => {
    const directoryAsFile = path.join(directory, 'database-dir');
    fs.mkdirSync(directoryAsFile);

    assert.throws(
      () => resolveCoreConfig({ dbPath: path.join(directory, 'missing.sqlite'), env: {} }),
      /config: database-not-found:/,
    );
    assert.throws(
      () => resolveCoreConfig({ dbPath: directoryAsFile, env: {} }),
      /config: database-not-a-file:/,
    );
    assert.throws(
      () => resolveCoreConfig({ installationDir: directory, env: {} }),
      /config: database-not-found:/,
    );
    assert.throws(
      () => resolveCoreConfig({ dbPath: '   ', env: {} }),
      /config: empty-option: dbPath/,
    );
    assert.throws(
      () => resolveCoreConfig({ profile: 'staging' as AllusionProfile, env: {} }),
      /config: invalid-profile: profile=staging/,
    );
    assert.throws(
      () => resolveCoreConfig({ env: { ALLUSION_TOOLS_PROFILE: 'qa' } }),
      /config: invalid-profile: ALLUSION_TOOLS_PROFILE=qa/,
    );

    const dbPath = createDatabaseFile(directory);
    assert.throws(
      () => resolveCoreConfig({ dbPath, env: { ALLUSION_TOOLS_READ_ONLY: 'maybe' } }),
      /config: invalid-boolean: ALLUSION_TOOLS_READ_ONLY=maybe/,
    );
  });
});

test('resolves the prod profile by default and the dev profile when requested', () => {
  withTempDirectory((directory) => {
    const appData = path.join(directory, 'AppData', 'Roaming');
    const prodDbPath = createDatabaseFile(appData, 'Allusion', 'db');

    const prod = resolveWithLog({
      env: { APPDATA: appData },
      platform: 'win32',
      homeDir: directory,
    }).config;
    assert.equal(prod.dbPath, prodDbPath);
    assert.equal(prod.layout, 'profile');
    assert.equal(prod.profile, 'prod');
    assert.equal(prod.dbPathSource, 'profile:prod');

    const devDbPath = createDatabaseFile(appData, 'AllusionDev', 'db');
    const dev = resolveWithLog({
      profile: 'dev',
      env: { APPDATA: appData },
      platform: 'win32',
      homeDir: directory,
    }).config;
    assert.equal(dev.dbPath, devDbPath);
    assert.equal(dev.profile, 'dev');
    assert.equal(dev.dbPathSource, 'profile:dev');

    const envDev = resolveWithLog({
      env: { APPDATA: appData, ALLUSION_TOOLS_PROFILE: 'dev' },
      platform: 'win32',
      homeDir: directory,
    }).config;
    assert.equal(envDev.dbPath, devDbPath);
    assert.equal(envDev.dbPathSource, 'profile:dev');
  });
});

test('resolves platform app-data defaults', () => {
  withTempDirectory((directory) => {
    const macDbPath = createDatabaseFile(
      directory,
      'Library',
      'Application Support',
      'Allusion',
      'db',
    );
    const mac = resolveWithLog({ env: {}, platform: 'darwin', homeDir: directory }).config;
    assert.equal(mac.dbPath, macDbPath);

    const xdgPath = path.join(directory, 'xdg');
    const linuxDbPath = createDatabaseFile(xdgPath, 'Allusion', 'db');
    const linux = resolveWithLog({
      env: { XDG_CONFIG_HOME: xdgPath },
      platform: 'linux',
      homeDir: directory,
    }).config;
    assert.equal(linux.dbPath, linuxDbPath);
  });
});

test('does not fall back from a missing prod profile to dev', () => {
  withTempDirectory((directory) => {
    const appData = path.join(directory, 'AppData', 'Roaming');
    createDatabaseFile(appData, 'AllusionDev', 'db');

    assert.throws(
      () =>
        resolveCoreConfig({
          env: { APPDATA: appData },
          platform: 'win32',
          homeDir: directory,
        }),
      /config: database-not-found:/,
    );
  });
});

test('resolves read-only from option, environment or default', () => {
  withTempDirectory((directory) => {
    const dbPath = createDatabaseFile(directory);
    const base = { dbPath, env: {}, platform: 'win32' as const, homeDir: directory };

    const explicit = resolveWithLog({
      ...base,
      readOnly: true,
      env: { ALLUSION_TOOLS_READ_ONLY: '0' },
    }).config;
    assert.equal(explicit.readOnly, true);
    assert.equal(explicit.readOnlySource, 'option:readOnly');

    const envTrue = resolveWithLog({
      ...base,
      env: { ALLUSION_TOOLS_READ_ONLY: 'YES' },
    }).config;
    assert.equal(envTrue.readOnly, true);
    assert.equal(envTrue.readOnlySource, 'env:ALLUSION_TOOLS_READ_ONLY');

    const envFalse = resolveWithLog({
      ...base,
      env: { ALLUSION_TOOLS_READ_ONLY: 'off' },
    }).config;
    assert.equal(envFalse.readOnly, false);

    const byDefault = resolveWithLog(base).config;
    assert.equal(byDefault.readOnly, false);
    assert.equal(byDefault.readOnlySource, 'default');
  });
});

test('resolving configuration leaves the filesystem unchanged', () => {
  withTempDirectory((directory) => {
    const dbPath = createDatabaseFile(directory);
    const before = fs.readdirSync(directory, { recursive: true }).sort();

    const { config } = resolveWithLog({
      dbPath,
      readOnly: true,
      env: {},
      platform: 'win32',
      homeDir: directory,
    });

    const after = fs.readdirSync(directory, { recursive: true }).sort();
    assert.equal(config.readOnly, true);
    assert.deepEqual(after, before);
  });
});
