import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Supported Allusion user-data profiles. */
export const AllusionProfiles = ['prod', 'dev'] as const;
export type AllusionProfile = (typeof AllusionProfiles)[number];

/** How the database path was resolved. */
export type CoreConfigLayout = 'explicit' | 'direct' | 'portable' | 'profile';

/** Where the database path came from. */
export type CoreConfigPathSource =
  | 'option:dbPath'
  | 'option:installationDir'
  | 'env:ALLUSION_TOOLS_DB_PATH'
  | 'env:ALLUSION_TOOLS_INSTALLATION_DIR'
  | `profile:${AllusionProfile}`;

/** Where the read-only flag came from. */
export type CoreConfigReadOnlySource =
  | 'option:readOnly'
  | 'env:ALLUSION_TOOLS_READ_ONLY'
  | 'default';

/** Input accepted by `resolveCoreConfig`. */
export interface CoreConfigInput {
  /** Explicit SQLite database file path. */
  dbPath?: string;
  /**
   * Allusion installation directory:
   * - direct layout: contains `db/Allusion.sqlite`
   * - portable layout: contains `Allusion/db/Allusion.sqlite`
   */
  installationDir?: string;
  /** Installed Allusion profile used when no explicit path is provided. */
  profile?: AllusionProfile;
  /** Explicit read-only switch; defaults to false. */
  readOnly?: boolean;
  /** Environment source; defaults to `process.env` and can be injected in tests. */
  env?: NodeJS.ProcessEnv;
  /** Platform source; defaults to `process.platform` and can be injected in tests. */
  platform?: NodeJS.Platform;
  /** Home directory; defaults to `os.homedir()` and can be injected in tests. */
  homeDir?: string;
}

/** Resolved configuration for opening the Allusion database. */
export interface CoreConfig {
  /** Absolute path to the Allusion SQLite database file. */
  dbPath: string;
  /** Which path resolution rule matched. */
  layout: CoreConfigLayout;
  /** Profile used when `layout` is `profile`; otherwise null. */
  profile: AllusionProfile | null;
  /** Whether the database should be opened read-only. */
  readOnly: boolean;
  /** Source that selected `dbPath`. */
  dbPathSource: CoreConfigPathSource;
  /** Source that selected `readOnly`. */
  readOnlySource: CoreConfigReadOnlySource;
}

const DB_FILE_NAME = 'Allusion.sqlite';
const PROFILE_DIRECTORY_NAMES: Record<AllusionProfile, string> = {
  prod: 'Allusion',
  dev: 'AllusionDev',
};

/** Builds a short, unambiguous configuration error. */
function configError(code: string, detail?: string): Error {
  return new Error(detail ? `config: ${code}: ${detail}` : `config: ${code}`);
}

/** Returns a trimmed non-empty string, or undefined when the value is empty or missing. */
function cleanText(value: string | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Validates an explicit option value and rejects blank strings. */
function readOption(value: string | undefined, name: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const cleaned = cleanText(value);
  if (!cleaned) {
    throw configError('empty-option', name);
  }
  return cleaned;
}

/** Parses a profile value and rejects unknown names. */
function parseProfile(value: string, source: string): AllusionProfile {
  if ((AllusionProfiles as readonly string[]).includes(value)) {
    return value as AllusionProfile;
  }
  throw configError('invalid-profile', `${source}=${value}`);
}

/** Parses a simple boolean environment value; returns undefined when invalid. */
function parseBooleanEnv(value: string): boolean | undefined {
  switch (value.toLowerCase()) {
    case '1':
    case 'true':
    case 'yes':
    case 'on':
      return true;
    case '0':
    case 'false':
    case 'no':
    case 'off':
      return false;
    default:
      return undefined;
  }
}

/** Expands a leading `~` and resolves the path against the process working directory. */
function resolveUserPath(value: string, homeDir: string): string {
  if (value === '~') {
    return path.resolve(homeDir);
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.resolve(homeDir, value.slice(2));
  }
  return path.resolve(process.cwd(), value);
}

/** Returns true when the path exists and is a regular file. */
function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Validates that the chosen database path is an existing regular file. */
function assertDatabaseFile(dbPath: string): void {
  let stats: fs.Stats;
  try {
    stats = fs.statSync(dbPath);
  } catch {
    throw configError('database-not-found', dbPath);
  }
  if (!stats.isFile()) {
    throw configError('database-not-a-file', dbPath);
  }
}

/** Resolves the OS app-data directory used by installed Allusion profiles. */
function resolveAppDataDirectory(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  homeDir: string,
): string {
  if (platform === 'win32') {
    return path.resolve(cleanText(env.APPDATA) ?? path.join(homeDir, 'AppData', 'Roaming'));
  }
  if (platform === 'darwin') {
    return path.resolve(path.join(homeDir, 'Library', 'Application Support'));
  }
  return path.resolve(cleanText(env.XDG_CONFIG_HOME) ?? path.join(homeDir, '.config'));
}

/** Resolves an installation directory using the direct and portable layouts. */
function resolveInstallationDirectory(
  installationDir: string,
  source: 'option:installationDir' | 'env:ALLUSION_TOOLS_INSTALLATION_DIR',
): Omit<CoreConfig, 'readOnly' | 'readOnlySource'> {
  const directDbPath = path.join(installationDir, 'db', DB_FILE_NAME);
  if (isFile(directDbPath)) {
    return { dbPath: directDbPath, layout: 'direct', profile: null, dbPathSource: source };
  }

  const portableDbPath = path.join(installationDir, 'Allusion', 'db', DB_FILE_NAME);
  if (isFile(portableDbPath)) {
    return { dbPath: portableDbPath, layout: 'portable', profile: null, dbPathSource: source };
  }

  throw configError('database-not-found', `${directDbPath} | ${portableDbPath}`);
}

/** Resolves the read-only flag from the explicit option, environment or default. */
function resolveReadOnly(
  input: CoreConfigInput,
  env: NodeJS.ProcessEnv,
): { readOnly: boolean; readOnlySource: CoreConfigReadOnlySource } {
  if (input.readOnly !== undefined) {
    if (typeof input.readOnly !== 'boolean') {
      throw configError('invalid-option', 'readOnly');
    }
    return { readOnly: input.readOnly, readOnlySource: 'option:readOnly' };
  }

  const rawValue = cleanText(env.ALLUSION_TOOLS_READ_ONLY);
  if (rawValue === undefined) {
    return { readOnly: false, readOnlySource: 'default' };
  }

  const parsed = parseBooleanEnv(rawValue);
  if (parsed === undefined) {
    throw configError('invalid-boolean', `ALLUSION_TOOLS_READ_ONLY=${rawValue}`);
  }
  return { readOnly: parsed, readOnlySource: 'env:ALLUSION_TOOLS_READ_ONLY' };
}

/** Resolves which database path and layout to use, validating the final file. */
function resolveDatabaseConfig(
  input: CoreConfigInput,
): Omit<CoreConfig, 'readOnly' | 'readOnlySource'> {
  const env = input.env ?? process.env;
  const platform = input.platform ?? process.platform;
  const homeDir = path.resolve(cleanText(input.homeDir) ?? os.homedir());

  const optionDbPath = readOption(input.dbPath, 'dbPath');
  const optionInstallationDir = readOption(input.installationDir, 'installationDir');
  const optionProfile = readOption(input.profile, 'profile');

  const explicitOptions: string[] = [];
  if (optionDbPath !== undefined) {
    explicitOptions.push('dbPath');
  }
  if (optionInstallationDir !== undefined) {
    explicitOptions.push('installationDir');
  }
  if (optionProfile !== undefined) {
    explicitOptions.push('profile');
  }
  if (explicitOptions.length > 1) {
    throw configError('conflicting-options', explicitOptions.join(','));
  }

  if (optionDbPath !== undefined) {
    const dbPath = resolveUserPath(optionDbPath, homeDir);
    assertDatabaseFile(dbPath);
    return { dbPath, layout: 'explicit', profile: null, dbPathSource: 'option:dbPath' };
  }

  if (optionInstallationDir !== undefined) {
    return resolveInstallationDirectory(
      resolveUserPath(optionInstallationDir, homeDir),
      'option:installationDir',
    );
  }

  const envDbPath = cleanText(env.ALLUSION_TOOLS_DB_PATH);
  if (envDbPath !== undefined) {
    const dbPath = resolveUserPath(envDbPath, homeDir);
    assertDatabaseFile(dbPath);
    return {
      dbPath,
      layout: 'explicit',
      profile: null,
      dbPathSource: 'env:ALLUSION_TOOLS_DB_PATH',
    };
  }

  const envInstallationDir = cleanText(env.ALLUSION_TOOLS_INSTALLATION_DIR);
  if (envInstallationDir !== undefined) {
    return resolveInstallationDirectory(
      resolveUserPath(envInstallationDir, homeDir),
      'env:ALLUSION_TOOLS_INSTALLATION_DIR',
    );
  }

  let profile: AllusionProfile;
  if (optionProfile !== undefined) {
    profile = parseProfile(optionProfile, 'profile');
  } else {
    const envProfile = cleanText(env.ALLUSION_TOOLS_PROFILE);
    profile =
      envProfile === undefined ? 'prod' : parseProfile(envProfile, 'ALLUSION_TOOLS_PROFILE');
  }

  const profileDirectory = path.join(
    resolveAppDataDirectory(env, platform, homeDir),
    PROFILE_DIRECTORY_NAMES[profile],
  );
  const dbPath = path.join(profileDirectory, 'db', DB_FILE_NAME);
  assertDatabaseFile(dbPath);
  return {
    dbPath,
    layout: 'profile',
    profile,
    dbPathSource: `profile:${profile}`,
  };
}

/** Logs the resolved configuration to stderr so stdout stays clean for CLI/MCP consumers. */
function logResolvedConfig(config: CoreConfig): void {
  console.error(`[core-config] ${JSON.stringify(config)}`);
}

/**
 * Resolves the Allusion database path and read-only flag from explicit options, environment
 * fallbacks and profiles. Path resolution order:
 * dbPath option, installationDir option, ALLUSION_TOOLS_DB_PATH,
 * ALLUSION_TOOLS_INSTALLATION_DIR, then the profile database.
 */
export function resolveCoreConfig(input: CoreConfigInput = {}): CoreConfig {
  const database = resolveDatabaseConfig(input);
  const { readOnly, readOnlySource } = resolveReadOnly(input, input.env ?? process.env);
  const config: CoreConfig = { ...database, readOnly, readOnlySource };
  logResolvedConfig(config);
  return config;
}
