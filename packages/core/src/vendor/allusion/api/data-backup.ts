// Vendored from Allusion (feature/file-groups @ f1fa631). GPL-3.0-only. Do not edit directly; see packages/core/UPSTREAM.md.

/**
 * The data storage backup system and scheduler.
 */
export interface DataBackup {
  schedule(): void;
  backupToFile(path: string): Promise<void>;
  restoreFromFile(path: string): Promise<void>;
  restoreEmpty(): Promise<void>;
  peekFile(path: string): Promise<[numTags: number, numFiles: number]>;
}
