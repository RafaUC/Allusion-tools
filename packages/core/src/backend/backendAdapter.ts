import type { Kysely } from 'kysely';

import type { CoreConfig } from '../config/coreConfig.ts';
import Backend from '../vendor/allusion/backend/backend.ts';
import type { AllusionDB_SQL } from '../vendor/allusion/backend/schemaTypes.ts';
import type {
  ProtocolInitOptions,
  WriteRefusal,
} from '../vendor/allusion/backend/writeProtocol.ts';

const LOG_SCOPE = '[core-backend]';

/** Options passed through to the vendored backend initialization. */
export interface BackendAdapterOptions {
  /** Called when the backend reports a data change; defaults to a no-op. */
  notifyChange?: () => void;
  /** Stub for the app-owned restore callback; defaults to a no-op. */
  restoreEmpty?: () => Promise<void>;
  /** Write protocol options passed to `Backend.init`; omitted keeps legacy behavior. */
  protocol?: ProtocolInitOptions;
  /** Called when the backend write gate refuses a write. */
  onWriteRefused?: (refusal: WriteRefusal) => void;
}

const noop = (): void => {};
const noopRestoreEmpty = async (): Promise<void> => {};

/** Builds a short grouped error consistent with the configuration error format. */
function backendError(code: string, detail?: string, cause?: unknown): Error {
  const message = detail ? `backend: ${code}: ${detail}` : `backend: ${code}`;
  return cause === undefined ? new Error(message) : new Error(message, { cause });
}

/** Returns a readable message from an unknown thrown value. */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Returns a readable label for a resolved read-only mode. */
function modeLabel(readOnly: boolean): string {
  return readOnly ? 'read-only' : 'read-write';
}

/**
 * Lifecycle owner for one Allusion database connection and vendored backend instance.
 * Future typed CRUD services will live on this adapter; for now it owns opening,
 * sharing and clean shutdown.
 */
export class BackendAdapter {
  readonly config: CoreConfig;
  readonly backend: Backend;

  #closed = false;
  #closing: Promise<void> | null = null;

  private constructor(config: CoreConfig, backend: Backend) {
    this.config = config;
    this.backend = backend;
  }

  /** Opens and initializes an independent adapter for a resolved configuration. */
  static async open(
    config: CoreConfig,
    options: BackendAdapterOptions = {},
  ): Promise<BackendAdapter> {
    const backend = new Backend();
    try {
      await backend.init(
        config.dbPath,
        undefined,
        options.notifyChange ?? noop,
        options.restoreEmpty ?? noopRestoreEmpty,
        config.readOnly ? 'readonly' : 'default',
        options.protocol,
        options.onWriteRefused,
      );
    } catch (error) {
      try {
        await backend.destroyDatabase();
      } catch (cleanupError) {
        console.error(`${LOG_SCOPE} failed to release connection after open failure`, cleanupError);
      }
      throw backendError('open-failed', describeError(error), error);
    }
    return new BackendAdapter(config, backend);
  }

  /** Shared Kysely connection owned by this adapter. */
  get database(): Kysely<AllusionDB_SQL> {
    if (this.#closed) {
      throw backendError('closed');
    }
    return this.backend.getDatabase();
  }

  get isClosed(): boolean {
    return this.#closed;
  }

  /**
   * Releases this session's grant and pending intent, stops protocol timers and listeners,
   * and closes the SQLite connection. Safe to call repeatedly or concurrently.
   */
  close(): Promise<void> {
    if (this.#closing !== null) {
      return this.#closing;
    }
    this.#closing = this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    this.#closed = true;
    let failure: unknown;
    try {
      await this.backend.closeProtocol();
    } catch (error) {
      failure = error;
      console.error(`${LOG_SCOPE} protocol cleanup failed`, error);
    }
    try {
      await this.backend.destroyDatabase();
    } catch (error) {
      failure ??= error;
      console.error(`${LOG_SCOPE} connection close failed`, error);
    }
    if (failure !== undefined) {
      throw backendError('close-failed', describeError(failure), failure);
    }
  }
}

/** Opens an independent adapter for the given resolved configuration. */
export function openBackendAdapter(
  config: CoreConfig,
  options: BackendAdapterOptions = {},
): Promise<BackendAdapter> {
  return BackendAdapter.open(config, options);
}

interface SharedBackendState {
  dbPath: string;
  readOnly: boolean;
  open: Promise<BackendAdapter>;
}

let sharedState: SharedBackendState | null = null;
let sharedClosing: Promise<void> | null = null;

/**
 * Returns the process-wide adapter, opening it on first use. Concurrent and repeated calls
 * reuse the same connection when the resolved database path and read-only mode match.
 * Options from the first caller win; only path/mode conflicts are rejected.
 */
export async function getSharedBackend(
  config: CoreConfig,
  options: BackendAdapterOptions = {},
): Promise<BackendAdapter> {
  if (sharedClosing !== null) {
    try {
      await sharedClosing;
    } catch {
      // The close caller receives that failure; a new open can still proceed.
    }
  }

  const current = sharedState;
  if (current !== null) {
    let adapter: BackendAdapter;
    try {
      adapter = await current.open;
    } catch (error) {
      if (sharedState === current) {
        sharedState = null;
      }
      throw error;
    }
    if (!adapter.isClosed) {
      if (current.dbPath !== config.dbPath || current.readOnly !== config.readOnly) {
        throw backendError(
          'shared-config-conflict',
          `${current.dbPath} (${modeLabel(current.readOnly)}) != ${config.dbPath} (${modeLabel(config.readOnly)})`,
        );
      }
      return adapter;
    }
    if (sharedState === current) {
      sharedState = null;
    }
  }

  const next: SharedBackendState = {
    dbPath: config.dbPath,
    readOnly: config.readOnly,
    open: openBackendAdapter(config, options),
  };
  sharedState = next;
  try {
    return await next.open;
  } catch (error) {
    if (sharedState === next) {
      sharedState = null;
    }
    throw error;
  }
}

/** Closes the process-wide adapter, waiting for an in-flight open first. */
export function closeSharedBackend(): Promise<void> {
  if (sharedClosing !== null) {
    return sharedClosing;
  }
  const state = sharedState;
  if (state === null) {
    return Promise.resolve();
  }
  sharedState = null;

  const closing = (async (): Promise<void> => {
    try {
      let adapter: BackendAdapter;
      try {
        adapter = await state.open;
      } catch {
        return;
      }
      await adapter.close();
    } finally {
      sharedClosing = null;
    }
  })();
  sharedClosing = closing;
  return closing;
}
