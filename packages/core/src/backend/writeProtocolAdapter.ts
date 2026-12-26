import { CompiledQuery } from 'kysely';
import type { Kysely } from 'kysely';

import { generateId } from '../vendor/allusion/api/id.ts';
import { evaluateDatabaseCompatibility, primaryWriteRefusalReason } from './databaseCompatibility.ts';
import type Backend from '../vendor/allusion/backend/backend.ts';
import type { AllusionDB_SQL } from '../vendor/allusion/backend/schemaTypes.ts';
import {
  GRANT_HEARTBEAT_MS,
  GRANT_INTENT_POLL_MS,
  GRANT_INTENT_TIMEOUT_MS,
  PROTOCOL_VERSION,
  appOwner,
  checkWriteAccess,
  claimGrant,
  clearGrantIntent,
  externalOwner,
  heartbeatGrant,
  isGrantStale,
  ownerKind,
  readGrant,
  releaseGrant,
  requestGrantIntent,
  type ProtocolInitOptions,
  type WriteRefusal,
  type WriteRefusalReason,
} from '../vendor/allusion/backend/writeProtocol.ts';

const LOG_SCOPE = '[core-write-protocol]';
const PENDING_WRITES_TIMEOUT_MS = 10_000;

/** Options for opening a coordinated write session. */
export interface WriteSessionOptions {
  /** Starts a periodic heartbeat timer; disabled by default for fast tool writes. */
  heartbeat?: boolean;
  /** Heartbeat interval in milliseconds; defaults to the protocol heartbeat interval. */
  heartbeatIntervalMs?: number;
  /** Requests a handover from a fresh app-owned grant; defaults to true. */
  requestHandover?: boolean;
  /** Maximum time to wait for grant acquisition; defaults to the protocol intent timeout. */
  acquireTimeoutMs?: number;
  /** Maximum time to wait for an app handover response. */
  handshakeTimeoutMs?: number;
  /** Poll interval while waiting for a grant; defaults to the protocol poll interval. */
  pollIntervalMs?: number;
}

/** Metadata for a direct guarded mutation. */
export interface GuardedWriteOptions {
  operation: string;
  entity: string;
  ids?: string[];
  count?: number;
  notify?: boolean;
  /** Runs the guarded action and rolls it back without marking dirty or notifying. */
  dryRun?: boolean;
  /** Retain a failed write for waitForPendingWrites/close; defaults to true. */
  retainError?: boolean;
}

/** A coordinated write session over one adapter owner. */
export interface WriteSession {
  readonly owner: string;
  readonly isLegacy: boolean;
  heartbeat(): Promise<boolean>;
  release(): Promise<void>;
  write<T>(
    options: GuardedWriteOptions,
    action: (trx: Kysely<AllusionDB_SQL>) => Promise<T>,
  ): Promise<T>;
}

/** Per-adapter protocol configuration passed by the lifecycle adapter. */
export interface WriteProtocolAdapterInit {
  backend: Backend;
  owner: string;
  readOnly: boolean;
  allowLegacyWrites: boolean;
  notifyChange: () => void;
  isClosed: () => boolean;
}

/** Resolves default protocol options: writable tools are external owners. */
export function resolveProtocolOptions(
  options?: ProtocolInitOptions,
): Required<ProtocolInitOptions> {
  const actor = options?.actor ?? 'external';
  const owner =
    options?.owner ??
    (actor === 'app' ? appOwner(generateId()) : externalOwner(generateId()));
  return { actor, owner };
}

/** Builds a short grouped write error. */
function writeError(code: string, detail?: string, cause?: unknown): Error {
  const message = detail ? `write: ${code}: ${detail}` : `write: ${code}`;
  return cause === undefined ? new Error(message) : new Error(message, { cause });
}

/** Builds the lifecycle error used when the adapter is closed. */
function closedError(): Error {
  return new Error('backend: closed');
}

/** Waits briefly between grant acquisition polls. */
function sleep(durationMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, durationMs);
  });
}

type GuardedWriteOutcome<T> =
  | { refused: WriteRefusalReason }
  | { value: T };

class ActiveWriteSession implements WriteSession {
  readonly owner: string;
  readonly isLegacy: boolean;
  readonly #protocol: WriteProtocolAdapter;
  readonly #releaseSlot: () => void;
  #active = true;
  #lost = false;
  #releasePromise: Promise<void> | null = null;
  #heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  #heartbeatInFlight = false;

  constructor(
    protocol: WriteProtocolAdapter,
    owner: string,
    isLegacy: boolean,
    releaseSlot: () => void,
  ) {
    this.#protocol = protocol;
    this.owner = owner;
    this.isLegacy = isLegacy;
    this.#releaseSlot = releaseSlot;
  }

  get isActive(): boolean {
    return this.#active;
  }

  get isLost(): boolean {
    return this.#lost;
  }

  startHeartbeat(intervalMs: number): void {
    this.stopHeartbeat();
    if (!this.#active || this.#lost || this.isLegacy) {
      return;
    }
    this.#heartbeatTimer = setInterval(() => {
      if (!this.#active || this.#lost) {
        this.stopHeartbeat();
        return;
      }
      if (this.#heartbeatInFlight) {
        return;
      }
      this.#heartbeatInFlight = true;
      void this.#protocol
        .heartbeatSession(this)
        .then((alive) => {
          if (!alive && this.#active) {
            this.markLost();
          }
        })
        .catch((error) => {
          console.error(`${LOG_SCOPE} scheduled heartbeat failed`, error);
          if (this.#active) {
            this.markLost();
          }
        })
        .finally(() => {
          this.#heartbeatInFlight = false;
        });
    }, intervalMs);
  }

  stopHeartbeat(): void {
    if (this.#heartbeatTimer !== undefined) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = undefined;
    }
  }

  markLost(): void {
    this.#lost = true;
    this.stopHeartbeat();
  }

  markReleased(): void {
    this.#active = false;
    this.stopHeartbeat();
    this.#releaseSlot();
  }

  heartbeat(): Promise<boolean> {
    return this.#protocol.heartbeatSession(this);
  }

  release(): Promise<void> {
    if (this.#releasePromise !== null) {
      return this.#releasePromise;
    }
    this.#releasePromise = this.#protocol.releaseSession(this);
    return this.#releasePromise;
  }

  write<T>(
    options: GuardedWriteOptions,
    action: (trx: Kysely<AllusionDB_SQL>) => Promise<T>,
  ): Promise<T> {
    return this.#protocol.executeWrite(this, options, action);
  }
}

/**
 * Owns write protocol coordination for one backend adapter: grant acquisition,
 * app intent handshakes, claim/write/release sessions, guarded direct writes,
 * heartbeats and pending-write tracking.
 */
export class WriteProtocolAdapter {
  readonly #backend: Backend;
  readonly #owner: string;
  readonly #readOnly: boolean;
  readonly #allowLegacyWrites: boolean;
  readonly #notifyChange: () => void;
  readonly #isAdapterClosed: () => boolean;
  readonly #activeSessions = new Set<ActiveWriteSession>();
  #queueTail: Promise<void> = Promise.resolve();
  #exclusiveTail: Promise<void> = Promise.resolve();
  #pendingWrites = new Set<Promise<void>>();
  #pendingWriteErrors: unknown[] = [];
  #closed = false;

  constructor(init: WriteProtocolAdapterInit) {
    this.#backend = init.backend;
    this.#owner = init.owner;
    this.#readOnly = init.readOnly;
    this.#allowLegacyWrites = init.allowLegacyWrites;
    this.#notifyChange = init.notifyChange;
    this.#isAdapterClosed = init.isClosed;
  }

  /** Opens a session, claiming a grant when protocol coordination is required. */
  openWriteSession(options: WriteSessionOptions = {}): Promise<WriteSession> {
    return this.#openWriteSession(options);
  }

  /** Opens a session, runs the action and releases the session afterwards. */
  async withWriteSession<T>(
    options: WriteSessionOptions,
    action: (session: WriteSession) => Promise<T> | T,
  ): Promise<T> {
    const session = await this.#openWriteSession(options);
    try {
      return await action(session);
    } finally {
      await session.release();
    }
  }

  /** Drains tracked direct and backend writes. */
  async waitForPendingWrites(timeoutMs: number = PENDING_WRITES_TIMEOUT_MS): Promise<void> {
    const results = await Promise.allSettled([
      this.#waitForOwnPendingWrites(timeoutMs),
      this.#backend.waitForPendingWrites(timeoutMs),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        throw result.reason;
      }
    }
  }

  /** Stops active sessions and waits for in-flight protocol operations to unwind. */
  async close(): Promise<void> {
    this.#closed = true;
    for (const session of this.#activeSessions) {
      session.stopHeartbeat();
    }
    await this.#exclusiveTail;
    let failure: unknown;
    for (const session of Array.from(this.#activeSessions)) {
      try {
        await session.release();
      } catch (error) {
        failure ??= error;
        console.error(`${LOG_SCOPE} session release failed`, error);
      }
    }
    await this.#exclusiveTail;
    if (failure !== undefined) {
      throw failure;
    }
  }

  async #openWriteSession(options: WriteSessionOptions): Promise<WriteSession> {
    const releaseSlot = await this.#acquireSessionSlot();
    try {
      return await this.#exclusive(async () => {
        if (this.#isAdapterClosed() || this.#closed) {
          throw closedError();
        }
        if (this.#readOnly) {
          throw writeError('read-only');
        }
        const db = this.#backend.getDatabase();
        const legacy = await this.#validateProtocol(db);
        if (!legacy) {
          await this.#claimGrant(db, options);
        }
        if (this.#isAdapterClosed() || this.#closed) {
          if (!legacy) {
            try {
              await releaseGrant(db, { owner: this.#owner });
            } catch (error) {
              console.warn(`${LOG_SCOPE} release-after-close:failed`, error);
            }
          }
          throw closedError();
        }
        const session = new ActiveWriteSession(this, this.#owner, legacy, releaseSlot);
        this.#activeSessions.add(session);
        if (options.heartbeat === true && !legacy) {
          session.startHeartbeat(Math.max(1, options.heartbeatIntervalMs ?? GRANT_HEARTBEAT_MS));
        }
        return session;
      });
    } catch (error) {
      releaseSlot();
      throw error;
    }
  }

  async #validateProtocol(db: Kysely<AllusionDB_SQL>): Promise<boolean> {
    const compatibility = await evaluateDatabaseCompatibility(db, {
      allowLegacyWrites: this.#allowLegacyWrites,
    });
    if (!compatibility.canWrite) {
      const reason = primaryWriteRefusalReason(compatibility) ?? 'protocol-unavailable';
      const detail =
        reason === 'protocol-version' && compatibility.protocol.version !== null
          ? String(compatibility.protocol.version)
          : undefined;
      throw writeError(reason, detail);
    }
    return compatibility.protocol.classification === 'legacy';
  }

  async #claimGrant(
    db: Kysely<AllusionDB_SQL>,
    options: WriteSessionOptions,
  ): Promise<void> {
    const pollMs = Math.max(1, options.pollIntervalMs ?? GRANT_INTENT_POLL_MS);
    const acquireTimeoutMs = Math.max(1, options.acquireTimeoutMs ?? GRANT_INTENT_TIMEOUT_MS);
    const handshakeTimeoutMs = Math.max(
      1,
      options.handshakeTimeoutMs ?? GRANT_INTENT_TIMEOUT_MS,
    );
    const requestHandover = options.requestHandover ?? true;
    const owner = this.#owner;
    const kind = ownerKind(owner) ?? 'external';
    const acquireDeadline = Date.now() + acquireTimeoutMs;
    let handshakeRequested = false;
    let handshakeDeadline: number | null = null;

    try {
      while (true) {
        if (this.#isAdapterClosed() || this.#closed) {
          throw closedError();
        }
        const grant = await readGrant(db);
        if (!grant) {
          throw writeError('grant-missing');
        }
        if (grant.version !== PROTOCOL_VERSION) {
          throw writeError('protocol-version', String(grant.version));
        }
        const now = Date.now();
        if (grant.owner === owner && !isGrantStale(grant, now)) {
          return;
        }
        const claimed = await claimGrant(db, {
          owner,
          ownerKind: kind,
          now,
          allowTakeover: true,
        });
        if (claimed) {
          return;
        }

        const current = await readGrant(db);
        if (!current) {
          throw writeError('grant-missing');
        }
        if (current.version !== PROTOCOL_VERSION) {
          throw writeError('protocol-version', String(current.version));
        }
        const currentNow = Date.now();
        if (current.owner === owner && !isGrantStale(current, currentNow)) {
          return;
        }

        if (handshakeRequested) {
          if (current.intentBy !== owner) {
            if (current.deniedReason !== null) {
              throw writeError('handshake-denied', current.deniedReason);
            }
            handshakeRequested = false;
            handshakeDeadline = null;
          }
        }

        const ownerStillBlocking =
          current.owner !== null && !isGrantStale(current, currentNow);
        if (
          ownerKind(current.owner) === 'app' &&
          ownerStillBlocking &&
          requestHandover &&
          !handshakeRequested
        ) {
          const requested = await requestGrantIntent(db, {
            intentBy: owner,
            now: currentNow,
          });
          if (requested) {
            handshakeRequested = true;
            handshakeDeadline = currentNow + handshakeTimeoutMs;
          }
        }

        const checkNow = Date.now();
        if (handshakeDeadline !== null && checkNow >= handshakeDeadline) {
          throw writeError('handshake-timeout');
        }
        if (checkNow >= acquireDeadline) {
          throw writeError('grant-other');
        }
        const nextDeadline =
          handshakeDeadline === null
            ? acquireDeadline
            : Math.min(handshakeDeadline, acquireDeadline);
        const waitMs = Math.max(1, Math.min(pollMs, nextDeadline - checkNow));
        await sleep(waitMs);
      }
    } catch (error) {
      if (handshakeRequested) {
        try {
          await clearGrantIntent(db, { intentBy: owner });
        } catch (clearError) {
          console.warn(`${LOG_SCOPE} clear-intent:failed`, clearError);
        }
      }
      throw error;
    }
  }

  /** Runs one guarded direct mutation inside a serialized immediate transaction. */
  executeWrite<T>(
    session: ActiveWriteSession,
    options: GuardedWriteOptions,
    action: (trx: Kysely<AllusionDB_SQL>) => Promise<T>,
  ): Promise<T> {
    const error = this.#writePreconditionError(session);
    if (error !== undefined) {
      return Promise.reject(error);
    }
    const task = this.#runGuardedWrite(session, options, action);
    return this.#trackPendingWrite(task, options.retainError !== false);
  }

  async #runGuardedWrite<T>(
    session: ActiveWriteSession,
    options: GuardedWriteOptions,
    action: (trx: Kysely<AllusionDB_SQL>) => Promise<T>,
  ): Promise<T> {
    const outcome = await this.#exclusive(async (): Promise<GuardedWriteOutcome<T>> => {
      const error = this.#sessionStateError(session);
      if (error !== undefined) {
        throw error;
      }
      const db = this.#backend.getDatabase();
      return db.connection().execute(async (trx) => {
        await trx.executeQuery(CompiledQuery.raw('BEGIN IMMEDIATE'));
        let committed = false;
        try {
          const access = await checkWriteAccess(
            trx,
            session.owner,
            Date.now(),
            this.#allowLegacyWrites,
          );
          if (!access.allowed) {
            return { refused: access.reason ?? 'protocol-unavailable' };
          }
          const value = await action(trx);
          if (options.dryRun !== true) {
            await trx.executeQuery(CompiledQuery.raw('COMMIT'));
            committed = true;
          }
          return { value };
        } finally {
          if (!committed) {
            try {
              await trx.executeQuery(CompiledQuery.raw('ROLLBACK'));
            } catch (rollbackError) {
              console.warn(`${LOG_SCOPE} rollback:failed`, rollbackError);
            }
          }
        }
      });
    });

    if ('refused' in outcome) {
      const ids = options.ids ? [...options.ids] : [];
      const refusal: WriteRefusal = {
        operation: options.operation,
        entity: options.entity,
        ids,
        count: options.count ?? ids.length,
        reason: outcome.refused,
      };
      console.warn('SQLite: Write refused', refusal);
      this.#backend.reportWriteRefusal(refusal);
      throw writeError(
        'refused',
        `${outcome.refused}: ${options.operation}`,
        refusal,
      );
    }

    if (options.dryRun !== true) {
      this.#backend.markQueryDirty();
      if (options.notify !== false) {
        this.#emitChange();
      }
    }
    return outcome.value;
  }

  #writePreconditionError(session: ActiveWriteSession): Error | undefined {
    if (this.#isAdapterClosed() || this.#closed) {
      return closedError();
    }
    return this.#sessionStateError(session);
  }

  #sessionStateError(session: ActiveWriteSession): Error | undefined {
    if (!session.isActive) {
      return writeError('session-released');
    }
    if (session.isLost) {
      return writeError('session-lost');
    }
    return undefined;
  }

  async heartbeatSession(session: ActiveWriteSession): Promise<boolean> {
    if (!session.isActive || session.isLost) {
      return false;
    }
    if (this.#isAdapterClosed() || this.#closed) {
      return false;
    }
    if (session.isLegacy) {
      return true;
    }
    try {
      const alive = await this.#exclusive(async () => {
        if (this.#isAdapterClosed() || this.#closed) {
          return false;
        }
        return heartbeatGrant(this.#backend.getDatabase(), { owner: session.owner });
      });
      if (!session.isActive) {
        return false;
      }
      if (this.#isAdapterClosed() || this.#closed) {
        return false;
      }
      if (!alive) {
        session.markLost();
        return false;
      }
      return !session.isLost;
    } catch (error) {
      console.warn(`${LOG_SCOPE} heartbeat:failed`, error);
      if (session.isActive) {
        session.markLost();
      }
      return false;
    }
  }

  async releaseSession(session: ActiveWriteSession): Promise<void> {
    try {
      await this.#exclusive(async () => {
        if (session.isLegacy) {
          return;
        }
        const db = this.#backend.getDatabase();
        let failure: unknown;
        try {
          await clearGrantIntent(db, { intentBy: session.owner });
        } catch (error) {
          failure = error;
        }
        try {
          await releaseGrant(db, { owner: session.owner });
        } catch (error) {
          failure ??= error;
        }
        if (failure !== undefined) {
          throw failure;
        }
      });
    } finally {
      session.markReleased();
      this.#activeSessions.delete(session);
    }
  }

  #emitChange(): void {
    try {
      this.#notifyChange();
    } catch (error) {
      console.error(`${LOG_SCOPE} change notification failed`, error);
    }
  }

  #trackPendingWrite<T>(task: Promise<T>, retainError: boolean): Promise<T> {
    const tracked = Promise.resolve(task) as Promise<void>;
    this.#pendingWrites.add(tracked);
    void tracked.then(
      () => {
        this.#pendingWrites.delete(tracked);
      },
      (error) => {
        this.#pendingWrites.delete(tracked);
        if (retainError) {
          this.#pendingWriteErrors.push(error);
        }
      },
    );
    return task;
  }

  async #waitForOwnPendingWrites(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.#pendingWrites.size > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        this.#pendingWriteErrors.length = 0;
        throw new Error(`Timed out waiting for ${this.#pendingWrites.size} pending writes`);
      }
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error('Timed out waiting for pending writes')),
          remaining,
        );
      });
      try {
        await Promise.race([Promise.allSettled(Array.from(this.#pendingWrites)), timeout]);
      } catch (error) {
        this.#pendingWriteErrors.length = 0;
        throw error;
      } finally {
        clearTimeout(timeoutId);
      }
    }
    if (this.#pendingWriteErrors.length > 0) {
      const [error] = this.#pendingWriteErrors;
      this.#pendingWriteErrors.length = 0;
      throw error;
    }
  }

  async #acquireSessionSlot(): Promise<() => void> {
    const previous = this.#queueTail;
    let releaseSlot!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseSlot = resolve;
    });
    this.#queueTail = previous.then(() => current);
    await previous;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        releaseSlot();
      }
    };
  }

  async #exclusive<T>(action: () => Promise<T>): Promise<T> {
    const previous = this.#exclusiveTail;
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#exclusiveTail = previous.then(() => current);
    await previous;
    try {
      return await action();
    } finally {
      release();
    }
  }
}
