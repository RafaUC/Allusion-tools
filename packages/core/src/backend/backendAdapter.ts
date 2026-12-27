import type { Kysely } from 'kysely';

import type { CoreConfig } from '../config/coreConfig.ts';
import {
  OrderDirection,
  type ConditionGroupDTO,
  type Cursor,
  type ExtraPropertyDTO,
  type FileDTO,
  type FileSearchDTO,
  type ID,
  type IDateSearchCriteria,
  type LocationDTO,
  type OrderBy,
  type PaginationDirection,
  type SearchCriteria,
  type SearchGroupDTO,
  type TagDTO,
  type TagPaletteDTO,
} from '../dto.ts';
import { parseDateValue } from '../serialization.ts';
import Backend from '../vendor/allusion/backend/backend.ts';
import type { AllusionDB_SQL } from '../vendor/allusion/backend/schemaTypes.ts';
import type {
  ProtocolInitOptions,
  WriteRefusal,
} from '../vendor/allusion/backend/writeProtocol.ts';
import {
  applyTagPlanInTransaction,
  assignTagToFilesInTransaction,
  createTagInTransaction,
  deleteTagInTransaction,
  getTagClosure,
  getTagContext,
  getTagOverview,
  getTagTree,
  getTagsContext,
  listTags,
  mergeTagsInTransaction,
  moveTagInTransaction,
  recountTagsInTransaction,
  removeTagFromFilesInTransaction,
  updateTagInTransaction,
  type ApplyTagPlanInput,
  type ListTagsOptions,
  type ListTagsResult,
  type RecountTagsOptions,
  type RecountTagsResult,
  type TagClosureResult,
  type TagContextOptions,
  type TagContextResult,
  type TagCreateInput,
  type TagMergeInput,
  type TagMoveInput,
  type TagOverviewOptions,
  type TagOverviewResult,
  type TagPlanResult,
  type TagQueryRef,
  type TagTreeOptions,
  type TagTreeResult,
  type TagUpdateInput,
  type TagsContextOptions,
  type TagsContextResult,
} from './commands/tags/index.ts';
import {
  WriteProtocolAdapter,
  resolveProtocolOptions,
  type GuardedWriteOptions,
  type WriteSession,
  type WriteSessionOptions,
} from './writeProtocolAdapter.ts';

const LOG_SCOPE = '[core-backend]';

/** Options passed through to the vendored backend initialization. */
export interface BackendAdapterOptions {
  /** Called when a data change commits; failures are logged and isolated. */
  notifyChange?: () => void;
  /** Stub for the app-owned restore callback; defaults to a no-op. */
  restoreEmpty?: () => Promise<void>;
  /** Write protocol options; defaults to actor `external` with a generated `ext:` owner. */
  protocol?: ProtocolInitOptions;
  /** Called when the backend write gate or a direct write refuses a mutation. */
  onWriteRefused?: (refusal: WriteRefusal) => void;
  /** Permits uncoordinated writes on legacy databases without write_grant; defaults to false. */
  allowLegacyWrites?: boolean;
}

/** Options for typed file reads; defaults to ascending dateAdded order. */
export interface FileReadOptions {
  order?: OrderBy<FileDTO>;
  direction?: OrderDirection;
  useNaturalOrdering?: boolean;
  limit?: number;
  pagination?: PaginationDirection;
  cursor?: Cursor;
  extraPropertyID?: ID;
}

const noopRestoreEmpty = async (): Promise<void> => {};

/** Builds a short grouped error consistent with the configuration error format. */
function backendError(code: string, detail?: string, cause?: unknown): Error {
  const message = detail ? `backend: ${code}: ${detail}` : `backend: ${code}`;
  return cause === undefined ? new Error(message) : new Error(message, { cause });
}

/** Rejects limits that cannot produce a finite whole-number page. */
function validateFileLimit(limit: number | undefined): void {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new Error(`read: invalid-limit: ${String(limit)}`);
  }
}

function fileReadArguments(options: FileReadOptions): [
  OrderBy<FileDTO>,
  OrderDirection,
  boolean,
  number | undefined,
  PaginationDirection | undefined,
  Cursor | undefined,
  ID | undefined,
] {
  return [
    options.order ?? 'dateAdded',
    options.direction ?? OrderDirection.Asc,
    options.useNaturalOrdering ?? false,
    options.limit,
    options.pagination,
    options.cursor,
    options.extraPropertyID,
  ];
}

function normalizeSearchGroup(group: SearchGroupDTO): SearchGroupDTO {
  return {
    id: group.id,
    name: group.name,
    conjunction: group.conjunction,
    children: group.children.map((child) =>
      'children' in child ? normalizeSearchGroup(child) : normalizeSearchCriteria(child),
    ),
  };
}

function normalizeSearchCriteria(criteria: SearchCriteria): SearchCriteria {
  if (criteria.valueType !== 'date' || criteria.value instanceof Date) {
    return criteria;
  }
  return {
    ...(criteria as IDateSearchCriteria),
    value: parseStoredSearchDate(criteria.value),
  };
}

function parseStoredSearchDate(value: unknown): Date {
  if (typeof value === 'number') {
    return new Date(value);
  }
  if (typeof value === 'string') {
    let parsed: unknown = value.trim();
    try {
      parsed = JSON.parse(value);
    } catch {
      // Plain unquoted ISO strings are accepted as stored text.
    }
    if (typeof parsed === 'number') {
      return new Date(parsed);
    }
    if (typeof parsed === 'string') {
      return parseDateValue(parsed);
    }
  }
  throw new Error(`json: invalid-date: ${String(value)}`);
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
 * Exposes typed DTO reads and owns opening, sharing, write coordination and clean shutdown.
 */
export class BackendAdapter {
  readonly config: CoreConfig;
  readonly backend: Backend;

  #closed = false;
  #closing: Promise<void> | null = null;
  #protocolAdapter: WriteProtocolAdapter | null = null;
  #notifyChange: (() => void) | undefined;
  #onWriteRefused: ((refusal: WriteRefusal) => void) | undefined;
  #allowLegacyWrites = false;
  #changeListeners = new Map<number, () => void>();
  #nextChangeListenerId = 0;

  private constructor(config: CoreConfig, backend: Backend, options: BackendAdapterOptions) {
    this.config = config;
    this.backend = backend;
    this.#notifyChange = options.notifyChange;
    this.#onWriteRefused = options.onWriteRefused;
    this.#allowLegacyWrites = options.allowLegacyWrites === true;
  }

  /** Opens and initializes an independent adapter for a resolved configuration. */
  static async open(
    config: CoreConfig,
    options: BackendAdapterOptions = {},
  ): Promise<BackendAdapter> {
    const backend = new Backend();
    const adapter = new BackendAdapter(config, backend, options);
    try {
      await adapter.#initialize(options);
    } catch (error) {
      try {
        await backend.destroyDatabase();
      } catch (cleanupError) {
        console.error(`${LOG_SCOPE} failed to release connection after open failure`, cleanupError);
      }
      throw backendError('open-failed', describeError(error), error);
    }
    return adapter;
  }

  async #initialize(options: BackendAdapterOptions): Promise<void> {
    const protocol = resolveProtocolOptions(options.protocol);
    await this.backend.init(
      this.config.dbPath,
      undefined,
      () => this.#emitChange(),
      options.restoreEmpty ?? noopRestoreEmpty,
      this.config.readOnly ? 'readonly' : 'default',
      protocol,
      (refusal) => this.#reportRefusal(refusal),
    );
    this.backend.setAllowLegacyWrites(this.#allowLegacyWrites);
    this.#protocolAdapter = new WriteProtocolAdapter({
      backend: this.backend,
      owner: this.backend.getProtocolOwner(),
      readOnly: this.config.readOnly,
      allowLegacyWrites: this.#allowLegacyWrites,
      notifyChange: () => this.#emitChange(),
      isClosed: () => this.#closed,
    });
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

  get allowLegacyWrites(): boolean {
    return this.#allowLegacyWrites;
  }

  /** Reads tags as DTOs, optionally filtered to the given ids. */
  async readTags(ids?: ID[]): Promise<TagDTO[]> {
    this.#requireOpen();
    if (ids !== undefined && ids.length === 0) {
      return [];
    }
    return this.backend.fetchTags(ids);
  }

  /** Reads files as DTOs in ascending dateAdded order unless options override it. */
  async readFiles(options: FileReadOptions = {}): Promise<FileDTO[]> {
    this.#requireOpen();
    validateFileLimit(options.limit);
    return this.backend.fetchFiles(...fileReadArguments(options));
  }

  /** Reads files matching a search condition, with optional ordering and pagination. */
  async searchFiles(
    criteria: ConditionGroupDTO<FileDTO> | undefined,
    options: FileReadOptions = {},
  ): Promise<FileDTO[]> {
    this.#requireOpen();
    validateFileLimit(options.limit);
    return this.backend.searchFiles(criteria, ...fileReadArguments(options));
  }

  /** Reads files by id, returning an empty list without querying for no ids. */
  async readFilesByIds(ids: ID[]): Promise<FileDTO[]> {
    this.#requireOpen();
    if (ids.length === 0) {
      return [];
    }
    return this.backend.fetchFilesByID(ids);
  }

  /** Reads the location tree as DTOs. */
  async readLocations(): Promise<LocationDTO[]> {
    this.#requireOpen();
    return this.backend.fetchLocations();
  }

  /** Reads saved searches as DTOs with stored date criteria normalized to Dates. */
  async readSearches(): Promise<FileSearchDTO[]> {
    this.#requireOpen();
    const searches = await this.backend.fetchSearches();
    return searches.map((search) => ({
      ...search,
      rootGroup: normalizeSearchGroup(search.rootGroup),
    }));
  }

  /** Reads extra property definitions as DTOs. */
  async readExtraProperties(): Promise<ExtraPropertyDTO[]> {
    this.#requireOpen();
    return this.backend.fetchExtraProperties();
  }

  /** Reads tag palettes as DTOs. */
  async readTagPalettes(): Promise<TagPaletteDTO[]> {
    this.#requireOpen();
    return this.backend.fetchTagPalettes();
  }

  /** Lists tags with hierarchy paths, filters and pagination. */
  async listTags(options: ListTagsOptions = {}): Promise<ListTagsResult> {
    this.#requireOpen();
    return listTags(this.backend.getDatabase(), options);
  }

  /** Reads a depth-bounded nested tag tree. */
  async getTagTree(options: TagTreeOptions = {}): Promise<TagTreeResult> {
    this.#requireOpen();
    return getTagTree(this.backend.getDatabase(), options);
  }

  /**
   * Reads context for every tag matching the reference. Name/alias collisions return all
   * matches rather than rejecting as ambiguous.
   */
  async getTagContext(
    tag: TagQueryRef,
    options: TagContextOptions = {},
  ): Promise<TagContextResult> {
    this.#requireOpen();
    return getTagContext(this.backend.getDatabase(), tag, options);
  }

  /** Reads a bounded category overview from the tag hierarchy. */
  async getTagOverview(options: TagOverviewOptions = {}): Promise<TagOverviewResult> {
    this.#requireOpen();
    return getTagOverview(this.backend.getDatabase(), options);
  }

  /** Resolves a batch of tag references to compact, budgeted context entries. */
  async getTagsContext(options: TagsContextOptions): Promise<TagsContextResult> {
    this.#requireOpen();
    return getTagsContext(this.backend.getDatabase(), options);
  }

  /** Expands a tag into descendant subtags and tags that transitively imply it. */
  async getTagClosure(tagId: ID): Promise<TagClosureResult> {
    this.#requireOpen();
    return getTagClosure(this.backend.getDatabase(), tagId);
  }

  /** Creates a tag in the hierarchy, validating names, aliases, implications and cycles. */
  async createTag(input: TagCreateInput): Promise<TagDTO> {
    const ids = typeof input.id === 'string' && input.id.length > 0 ? [input.id] : [];
    return this.#runTagMutation(
      { operation: 'createTag', entity: 'tags', ids, count: 1 },
      (trx) => createTagInTransaction(this.backend, trx, input),
    );
  }

  /** Updates scalar fields and optionally replaces aliases and implied tags. */
  async updateTag(tagId: ID, input: TagUpdateInput): Promise<TagDTO> {
    return this.#runTagMutation(
      { operation: 'updateTag', entity: 'tags', ids: [tagId], count: 1 },
      (trx) => updateTagInTransaction(this.backend, trx, tagId, input),
    );
  }

  /** Moves a tag to a new parent and optional sibling position. */
  async moveTag(tagId: ID, input: TagMoveInput): Promise<TagDTO> {
    return this.#runTagMutation(
      { operation: 'moveTag', entity: 'tags', ids: [tagId], count: 1 },
      (trx) => moveTagInTransaction(this.backend, trx, tagId, input),
    );
  }

  /** Deletes a tag and its subtree, cascading related rows. */
  async deleteTag(tagId: ID): Promise<void> {
    return this.#runTagMutation(
      { operation: 'deleteTag', entity: 'tags', ids: [tagId], count: 1 },
      (trx) => deleteTagInTransaction(this.backend, trx, tagId),
    );
  }

  /** Merges one leaf tag into another, moving its relations and optional aliases. */
  async mergeTags(input: TagMergeInput): Promise<TagDTO> {
    return this.#runTagMutation(
      {
        operation: 'mergeTags',
        entity: 'tags',
        ids: [input.from, input.to],
        count: 2,
      },
      (trx) => mergeTagsInTransaction(this.backend, trx, input),
    );
  }

  /** Assigns a tag to explicit files. */
  async assignTagToFiles(tagId: ID, fileIds: readonly ID[]): Promise<void> {
    const ids = Array.isArray(fileIds) ? [...fileIds] : [];
    return this.#runTagMutation(
      {
        operation: 'assignTagToFiles',
        entity: 'file_tags',
        ids,
        count: ids.length,
      },
      (trx) => assignTagToFilesInTransaction(this.backend, trx, tagId, fileIds),
    );
  }

  /** Removes a tag from explicit files. */
  async removeTagFromFiles(tagId: ID, fileIds: readonly ID[]): Promise<void> {
    const ids = Array.isArray(fileIds) ? [...fileIds] : [];
    return this.#runTagMutation(
      {
        operation: 'removeTagFromFiles',
        entity: 'file_tags',
        ids,
        count: ids.length,
      },
      (trx) => removeTagFromFilesInTransaction(this.backend, trx, tagId, fileIds),
    );
  }

  /** Recomputes cached file counts and clears their dirty flags. */
  async recountTags(options: RecountTagsOptions = {}): Promise<RecountTagsResult> {
    const ids = Array.isArray(options.ids) ? [...options.ids] : [];
    return this.#runTagMutation(
      {
        operation: 'recountTags',
        entity: 'tags',
        ids,
        count: options.ids === undefined ? 0 : ids.length,
      },
      (trx) => recountTagsInTransaction(trx, options),
    );
  }

  /** Applies ordered tag mutations in one guarded transaction, with optional dry-run rollback. */
  async applyTagPlan(input: ApplyTagPlanInput): Promise<TagPlanResult> {
    const dryRun = input.dryRun === true;
    const actionCount = Array.isArray(input.actions) ? input.actions.length : 0;
    return this.#runTagMutation(
      {
        operation: 'applyTagPlan',
        entity: 'tags',
        ids: [],
        count: actionCount,
        ...(dryRun ? { dryRun: true } : {}),
      },
      (trx) => applyTagPlanInTransaction(this.backend, trx, input),
    );
  }

  /**
   * Subscribes to committed change notifications. Returns an idempotent unsubscribe
   * function. Listener failures are caught and logged.
   */
  onChange(listener: () => void): () => void {
    const listenerId = ++this.#nextChangeListenerId;
    this.#changeListeners.set(listenerId, listener);
    let subscribed = true;
    return () => {
      if (subscribed) {
        subscribed = false;
        this.#changeListeners.delete(listenerId);
      }
    };
  }

  /** Opens a coordinated write session, serialized per adapter. */
  async openWriteSession(options: WriteSessionOptions = {}): Promise<WriteSession> {
    return this.#requireProtocolAdapter().openWriteSession(options);
  }

  /** Opens a coordinated write session, runs the action and releases it. */
  async withWriteSession<T>(
    options: WriteSessionOptions,
    action: (session: WriteSession) => Promise<T> | T,
  ): Promise<T> {
    return this.#requireProtocolAdapter().withWriteSession(options, action);
  }

  /** Drains tracked direct and backend writes, surfacing rejected writes. */
  async waitForPendingWrites(timeoutMs?: number): Promise<void> {
    return this.#requireProtocolAdapter().waitForPendingWrites(timeoutMs);
  }

  /**
   * Drains pending writes, stops and releases active sessions, stops protocol
   * timers and listeners, releases this adapter's grant and closes the connection.
   * Safe to call repeatedly or concurrently.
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
    this.#changeListeners.clear();
    let failure: unknown;
    const protocolAdapter = this.#protocolAdapter;
    if (protocolAdapter !== null) {
      try {
        await protocolAdapter.waitForPendingWrites();
      } catch (error) {
        failure ??= error;
        console.error(`${LOG_SCOPE} pending write drain failed`, error);
      }
      try {
        await protocolAdapter.close();
      } catch (error) {
        failure ??= error;
        console.error(`${LOG_SCOPE} active session cleanup failed`, error);
      }
    }
    try {
      await this.backend.closeProtocol();
    } catch (error) {
      failure ??= error;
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

  #requireOpen(): void {
    if (this.#closed) {
      throw backendError('closed');
    }
  }

  async #runTagMutation<T>(
    options: GuardedWriteOptions,
    action: (trx: Kysely<AllusionDB_SQL>) => Promise<T>,
  ): Promise<T> {
    this.#requireOpen();
    const protocol = this.#requireProtocolAdapter();
    return protocol.withWriteSession({}, async (session) =>
      session.write(
        { ...options, retainError: false },
        async (trx) => this.backend.runCoordinatedWrite(trx, () => action(trx)),
      ),
    );
  }

  #requireProtocolAdapter(): WriteProtocolAdapter {
    if (this.#protocolAdapter === null || this.#closed) {
      throw backendError('closed');
    }
    return this.#protocolAdapter;
  }

  #reportRefusal(refusal: WriteRefusal): void {
    this.#onWriteRefused?.(refusal);
  }

  #emitChange(): void {
    if (this.#closed) {
      return;
    }
    if (this.#notifyChange !== undefined) {
      try {
        this.#notifyChange();
      } catch (error) {
        console.error(`${LOG_SCOPE} notifyChange callback failed`, error);
      }
    }
    for (const listener of Array.from(this.#changeListeners.values())) {
      try {
        listener();
      } catch (error) {
        console.error(`${LOG_SCOPE} change listener failed`, error);
      }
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
