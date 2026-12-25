import fs from 'node:fs';
import path from 'node:path';

/** Layout of the configured Allusion installation. */
export type AllusionInstallationLayout = 'direct' | 'portable';

/** Input for resolving which Allusion installation core should use. */
export interface CoreConfigInput {
  /**
   * Directory of the Allusion installation to use.
   *
   * - A directory that directly contains `db/Allusion.sqlite` (for example `%APPDATA%/Allusion`,
   *   `%APPDATA%/AllusionDev` or a portable Allusion data folder) resolves as `direct`.
   * - A portable distribution directory that contains `Allusion/db/Allusion.sqlite` resolves as
   *   `portable`.
   */
  installationDir: string;
}

/** Resolved configuration needed to open the Allusion database. */
export interface CoreConfig {
  /** Absolute installation directory provided by the caller. */
  installationDir: string;
  /** Absolute path to the Allusion SQLite database file. */
  dbPath: string;
  /** Which directory layout matched. */
  layout: AllusionInstallationLayout;
}

const ALLUSION_DB_FILE_NAME = 'Allusion.sqlite';

/** Returns true when the path exists and points to a regular file. */
function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolves the Allusion database path from the installation directory.
 *
 * The direct layout is checked first, then the portable `<dir>/Allusion/db` layout. No environment
 * variables or default installation paths are guessed here.
 */
export function resolveCoreConfig(input: CoreConfigInput): CoreConfig {
  if (typeof input.installationDir !== 'string' || input.installationDir.trim().length === 0) {
    throw new Error('Core configuration requires an installation directory.');
  }

  const installationDir = path.resolve(input.installationDir.trim());
  const directDbPath = path.join(installationDir, 'db', ALLUSION_DB_FILE_NAME);
  if (isFile(directDbPath)) {
    return { installationDir, dbPath: directDbPath, layout: 'direct' };
  }

  const portableDbPath = path.join(installationDir, 'Allusion', 'db', ALLUSION_DB_FILE_NAME);
  if (isFile(portableDbPath)) {
    return { installationDir, dbPath: portableDbPath, layout: 'portable' };
  }

  throw new Error(
    `Allusion database not found for installation directory "${installationDir}". ` +
      `Checked "${directDbPath}" and "${portableDbPath}".`,
  );
}
