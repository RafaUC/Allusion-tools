import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  | 'file:ALLUSION_TOOLS_DB_PATH'
  | 'file:ALLUSION_TOOLS_INSTALLATION_DIR'
  | `profile:${AllusionProfile}`
  | `file:profile:${AllusionProfile}`;

/** Where the read-only flag came from. */
export type CoreConfigReadOnlySource =
  | 'option:readOnly'
  | 'env:ALLUSION_TOOLS_READ_ONLY'
  | 'file:ALLUSION_TOOLS_READ_ONLY'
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
  /** Working directory used for config file lookup and relative paths; defaults to cwd. */
  cwd?: string;
  /** Monorepo root used for config file lookup; defaults to the nearest workspace root. */
  workspaceRoot?: string | null;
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
  /** Path of the loaded `allusion-tools.conf`, or null when no config file was found. */
  configFile: string | null;
}

const DB_FILE_NAME = 'Allusion.sqlite';
const CONFIG_FILE_NAME = 'allusion-tools.conf';
const CONFIG_KEYS = [
  'ALLUSION_TOOLS_DB_PATH',
  'ALLUSION_TOOLS_INSTALLATION_DIR',
  'ALLUSION_TOOLS_PROFILE',
  'ALLUSION_TOOLS_READ_ONLY',
] as const;
type ConfigKey = (typeof CONFIG_KEYS)[number];

const PROFILE_DIRECTORY_NAMES: Record<AllusionProfile, string> = {
  prod: 'Allusion',
  dev: 'AllusionDev',
};

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));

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

/** Parses a simple boolean value; returns undefined when invalid. */
function parseBoolean(value: string): boolean | undefined {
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

/** Expands a leading `~` and resolves the path against the given base directory. */
function resolveUserPath(value: string, homeDir: string, baseDirectory: string): string {
  if (value === '~') {
    return path.resolve(homeDir);
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.resolve(homeDir, value.slice(2));
  }
  return path.resolve(baseDirectory, value);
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

/** Finds the nearest ancestor containing `pnpm-workspace.yaml`, if any. */
function findWorkspaceRoot(startDirectory: string): string | null {
  let current = path.resolve(startDirectory);
  while (true) {
    if (fs.existsSync(path.join(current, 'pnpm-workspace.yaml'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

/** Finds the config file in cwd first, then in the monorepo root. */
function findConfigFile(cwd: string, workspaceRoot: string | null): string | null {
  const candidates = [path.join(cwd, CONFIG_FILE_NAME)];
  if (workspaceRoot !== null) {
    const workspaceCandidate = path.join(workspaceRoot, CONFIG_FILE_NAME);
    if (!candidates.includes(workspaceCandidate)) {
      candidates.push(workspaceCandidate);
    }
  }
  return candidates.find((candidate) => isFile(candidate)) ?? null;
}

/** Reads a flat `KEY=VALUE` config file; blank lines and `#` comments are ignored. */
function loadConfigValues(configFile: string | null): Partial<Record<ConfigKey, string>> {
  const values: Partial<Record<ConfigKey, string>> = {};
  if (configFile === null) {
    return values;
  }

  let content: string;
  try {
    content = fs.readFileSync(configFile, 'utf8');
  } catch {
    throw configError('config-read-failed', configFile);
  }

  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const equalsIndex = line.indexOf('=');
    if (equalsIndex === -1) {
      throw configError('invalid-line', `${configFile}:${index + 1}`);
    }
    const key = line.slice(0, equalsIndex).trim();
    const value = line.slice(equalsIndex + 1).trim();
    if (!(CONFIG_KEYS as readonly string[]).includes(key)) {
      throw configError('unknown-key', `${key} (${configFile}:${index + 1})`);
    }
    values[key as ConfigKey] = value;
  }
  return values;
}

interface ResolvedEnvironment {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  homeDir: string;
  cwd: string;
  configFile: string | null;
  fileValues: Partial<Record<ConfigKey, string>>;
}

/** Resolves an installation directory using the direct and portable layouts. */
function resolveInstallationDirectory(
  installationDir: string,
  source:
    | 'option:installationDir'
    | 'env:ALLUSION_TOOLS_INSTALLATION_DIR'
    | 'file:ALLUSION_TOOLS_INSTALLATION_DIR',
  configFile: string | null,
): Omit<CoreConfig, 'readOnly' | 'readOnlySource'> {
  const directDbPath = path.join(installationDir, 'db', DB_FILE_NAME);
  if (isFile(directDbPath)) {
    return {
      dbPath: directDbPath,
      layout: 'direct',
      profile: null,
      dbPathSource: source,
      configFile,
    };
  }

  const portableDbPath = path.join(installationDir, 'Allusion', 'db', DB_FILE_NAME);
  if (isFile(portableDbPath)) {
    return {
      dbPath: portableDbPath,
      layout: 'portable',
      profile: null,
      dbPathSource: source,
      configFile,
    };
  }

  throw configError('database-not-found', `${directDbPath} | ${portableDbPath}`);
}

/** Resolves which database path and layout to use, validating the final file. */
function resolveDatabaseConfig(
  input: CoreConfigInput,
  environment: ResolvedEnvironment,
): Omit<CoreConfig, 'readOnly' | 'readOnlySource'> {
  const { env, platform, homeDir, cwd, configFile, fileValues } = environment;
  const fileBaseDirectory = configFile === null ? cwd : path.dirname(configFile);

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
    const dbPath = resolveUserPath(optionDbPath, homeDir, cwd);
    assertDatabaseFile(dbPath);
    return {
      dbPath,
      layout: 'explicit',
      profile: null,
      dbPathSource: 'option:dbPath',
      configFile,
    };
  }

  if (optionInstallationDir !== undefined) {
    return resolveInstallationDirectory(
      resolveUserPath(optionInstallationDir, homeDir, cwd),
      'option:installationDir',
      configFile,
    );
  }

  const envDbPath = cleanText(env.ALLUSION_TOOLS_DB_PATH);
  if (envDbPath !== undefined) {
    const dbPath = resolveUserPath(envDbPath, homeDir, cwd);
    assertDatabaseFile(dbPath);
    return {
      dbPath,
      layout: 'explicit',
      profile: null,
      dbPathSource: 'env:ALLUSION_TOOLS_DB_PATH',
      configFile,
    };
  }

  const envInstallationDir = cleanText(env.ALLUSION_TOOLS_INSTALLATION_DIR);
  if (envInstallationDir !== undefined) {
    return resolveInstallationDirectory(
      resolveUserPath(envInstallationDir, homeDir, cwd),
      'env:ALLUSION_TOOLS_INSTALLATION_DIR',
      configFile,
    );
  }

  const fileDbPath = cleanText(fileValues.ALLUSION_TOOLS_DB_PATH);
  if (fileDbPath !== undefined) {
    const dbPath = resolveUserPath(fileDbPath, homeDir, fileBaseDirectory);
    assertDatabaseFile(dbPath);
    return {
      dbPath,
      layout: 'explicit',
      profile: null,
      dbPathSource: 'file:ALLUSION_TOOLS_DB_PATH',
      configFile,
    };
  }

  const fileInstallationDir = cleanText(fileValues.ALLUSION_TOOLS_INSTALLATION_DIR);
  if (fileInstallationDir !== undefined) {
    return resolveInstallationDirectory(
      resolveUserPath(fileInstallationDir, homeDir, fileBaseDirectory),
      'file:ALLUSION_TOOLS_INSTALLATION_DIR',
      configFile,
    );
  }

  let profile: AllusionProfile;
  let profileSource: 'option' | 'env' | 'file' | 'default' = 'default';
  if (optionProfile !== undefined) {
    profile = parseProfile(optionProfile, 'profile');
    profileSource = 'option';
  } else {
    const envProfile = cleanText(env.ALLUSION_TOOLS_PROFILE);
    if (envProfile !== undefined) {
      profile = parseProfile(envProfile, 'ALLUSION_TOOLS_PROFILE');
      profileSource = 'env';
    } else {
      const fileProfile = cleanText(fileValues.ALLUSION_TOOLS_PROFILE);
      if (fileProfile !== undefined) {
        profile = parseProfile(fileProfile, `ALLUSION_TOOLS_PROFILE (${configFile})`);
        profileSource = 'file';
      } else {
        profile = 'prod';
      }
    }
  }

  const profileDirectory = path.join(
    resolveAppDataDirectory(env, platform, homeDir),
    PROFILE_DIRECTORY_NAMES[profile],
  );
  const dbPath = path.join(profileDirectory, 'db', DB_FILE_NAME);
  assertDatabaseFile(dbPath);
  const dbPathSource: CoreConfigPathSource =
    profileSource === 'file' ? `file:profile:${profile}` : `profile:${profile}`;
  return {
    dbPath,
    layout: 'profile',
    profile,
    dbPathSource,
    configFile,
  };
}

/** Resolves the read-only flag from the explicit option, environment, file or default. */
function resolveReadOnly(
  input: CoreConfigInput,
  env: NodeJS.ProcessEnv,
  fileValues: Partial<Record<ConfigKey, string>>,
): { readOnly: boolean; readOnlySource: CoreConfigReadOnlySource } {
  if (input.readOnly !== undefined) {
    if (typeof input.readOnly !== 'boolean') {
      throw configError('invalid-option', 'readOnly');
    }
    return { readOnly: input.readOnly, readOnlySource: 'option:readOnly' };
  }

  const envValue = cleanText(env.ALLUSION_TOOLS_READ_ONLY);
  if (envValue !== undefined) {
    const parsed = parseBoolean(envValue);
    if (parsed === undefined) {
      throw configError('invalid-boolean', `ALLUSION_TOOLS_READ_ONLY=${envValue}`);
    }
    return { readOnly: parsed, readOnlySource: 'env:ALLUSION_TOOLS_READ_ONLY' };
  }

  const fileValue = cleanText(fileValues.ALLUSION_TOOLS_READ_ONLY);
  if (fileValue !== undefined) {
    const parsed = parseBoolean(fileValue);
    if (parsed === undefined) {
      throw configError('invalid-boolean', `ALLUSION_TOOLS_READ_ONLY=${fileValue}`);
    }
    return { readOnly: parsed, readOnlySource: 'file:ALLUSION_TOOLS_READ_ONLY' };
  }

  return { readOnly: false, readOnlySource: 'default' };
}

/** Logs the resolved configuration to stderr so stdout stays clean for CLI/MCP consumers. */
function logResolvedConfig(config: CoreConfig): void {
  console.error(`[core-config] ${JSON.stringify(config)}`);
}

/**
 * Resolves the Allusion database path and read-only flag from explicit options, environment
 * values, the optional `allusion-tools.conf` pre-fallback and the built-in profile defaults.
 */
export function resolveCoreConfig(input: CoreConfigInput = {}): CoreConfig {
  const env = input.env ?? process.env;
  const platform = input.platform ?? process.platform;
  const homeDir = path.resolve(cleanText(input.homeDir) ?? os.homedir());
  const cwd = path.resolve(input.cwd ?? process.cwd());
  const workspaceRoot =
    input.workspaceRoot === undefined ? findWorkspaceRoot(moduleDirectory) : input.workspaceRoot;
  const configFile = findConfigFile(cwd, workspaceRoot);
  const fileValues = loadConfigValues(configFile);

  const environment: ResolvedEnvironment = {
    env,
    platform,
    homeDir,
    cwd,
    configFile,
    fileValues,
  };
  const database = resolveDatabaseConfig(input, environment);
  const { readOnly, readOnlySource } = resolveReadOnly(input, env, fileValues);
  const config: CoreConfig = { ...database, readOnly, readOnlySource };
  logResolvedConfig(config);
  return config;
}
