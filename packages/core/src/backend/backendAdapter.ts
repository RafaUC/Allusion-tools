import type { Kysely } from 'kysely';

import type { CoreConfig } from '../config/coreConfig.ts';
import {
  OrderDirection,
  type ConditionGroupDTO,
  type Cursor,
  type ExtraPropertyDTO,
  type ExtraPropertyType,
  type ExtraPropertyValue,
  type FileDTO,
  type FileSearchDTO,
  type ID,
  type LocationDTO,
  type OrderBy,
  type PaginationDirection,
  type TagDTO,
  type TagPaletteDTO,
} from '../dto.ts';
import Backend from '../vendor/allusion/backend/backend.ts';
import type { AllusionDB_SQL } from '../vendor/allusion/backend/schemaTypes.ts';
import type {
  ProtocolInitOptions,
  WriteRefusal,
} from '../vendor/allusion/backend/writeProtocol.ts';
import {
  getDatabaseInfo,
  getDatabaseSchema,
  getLibraryStats,
  optimizeDatabase,
  type DatabaseInfo,
  type DatabaseSchema,
  type DatabaseSchemaOptions,
  type LibraryStats,
  type OptimizeDatabaseOptions,
  type OptimizeDatabaseResult,
} from './commands/database/index.ts';
import {
  createExtraPropertyInTransaction,
  deleteExtraPropertiesInTransaction,
  normalizeUpdateGroupFileRanksInput,
  setExtraPropertyValuesInTransaction,
  updateExtraPropertyInTransaction,
  updateGroupFileRanksInTransaction,
  type ExtraPropertyCreateInput,
  type ExtraPropertyUpdateInput,
  type SetExtraPropertyValuesInput,
  type SetExtraPropertyValuesResult,
  type UpdateGroupFileRanksInput,
  type UpdateGroupFileRanksResult,
} from './commands/extraProperties/index.ts';
import {
  deleteFilesInTransaction,
  getFileDetails,
  listFiles,
  refreshFileTagCountsInTransaction,
  setFileTagsInTransaction,
  updateFileInTransaction,
  type DeleteFilesResult,
  type DryRunMutationOptions,
  type FileDetails,
  type FileListOptions,
  type FileListResult,
  type FileLookupInput,
  type FileUpdateInput,
  type RefreshFileTagCountsResult,
  type SetFileTagsResult,
} from './commands/files/index.ts';
import { setLocationTagsInTransaction } from './commands/locations/index.ts';
import {
  createSavedSearchInTransaction,
  deleteSavedSearchesInTransaction,
  normalizeSavedSearchDates,
  updateSavedSearchInTransaction,
  type SavedSearchCreateInput,
  type SavedSearchUpdateInput,
} from './commands/savedSearches/index.ts';
import {
  createTagPaletteInTransaction,
  deleteTagPalettesInTransaction,
  updateTagPaletteInTransaction,
  type TagPaletteCreateInput,
  type TagPaletteUpdateInput,
} from './commands/tagPalettes/index.ts';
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
  validateTags,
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
  type ValidateTagsOptions,
  type ValidateTagsResult,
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
    return normalizeSavedSearchDates(await this.backend.fetchSearches());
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

  /** Checks whether tag names, aliases or IDs exist and returns canonical matches with candidates. */
  async validateTags(options: ValidateTagsOptions): Promise<ValidateTagsResult> {
    this.#requireOpen();
    return validateTags(this.backend.getDatabase(), options);
  }

  /** Expands a tag into descendant subtags and tags that transitively imply it. */
  async getTagClosure(tagId: ID): Promise<TagClosureResult> {
    this.#requireOpen();
    return getTagClosure(this.backend.getDatabase(), tagId);
  }

  /** Reads database file metadata, SQLite settings, migrations and row counts. */
  async getDatabaseInfo(): Promise<DatabaseInfo> {
    this.#requireOpen();
    return getDatabaseInfo(this.backend.getDatabase(), this.config.dbPath);
  }

  /** Reads table/view columns, foreign keys, indexes and DDL metadata. */
  async getDatabaseSchema(options: DatabaseSchemaOptions = {}): Promise<DatabaseSchema> {
    this.#requireOpen();
    return getDatabaseSchema(this.backend.getDatabase(), options);
  }

  /** Reads library counts, file/tag summaries and relation orphan counts. */
  async getLibraryStats(): Promise<LibraryStats> {
    this.#requireOpen();
    return getLibraryStats(this.backend.getDatabase());
  }

  /** Lists files with typed selector filters, ordering and offset pagination. */
  async listFiles(options: FileListOptions = {}): Promise<FileListResult> {
    this.#requireOpen();
    return listFiles(this.backend.getDatabase(), options);
  }

  /** Reads one file with resolved tag names, virtual location tags and extra-property details. */
  async getFile(input: FileLookupInput): Promise<FileDetails> {
    this.#requireOpen();
    return getFileDetails(this.backend.getDatabase(), input);
  }

  /** Updates editable file fields, currently tagSorting. */
  async updateFile(fileId: ID, input: FileUpdateInput): Promise<FileDTO> {
    return this.#runGuardedMutation(
      { operation: 'updateFile', entity: 'files', ids: [fileId], count: 1 },
      (trx) => updateFileInTransaction(trx, fileId, input),
    );
  }

  /** Deletes explicit file records (not disk files) and cleans relation rows. */
  async deleteFiles(
    fileIds: readonly ID[],
    options: DryRunMutationOptions = {},
  ): Promise<DeleteFilesResult> {
    const ids = Array.isArray(fileIds) ? [...fileIds] : [];
    const dryRun =
      typeof options === 'object' && options !== null && options.dryRun === true;
    return this.#runGuardedMutation(
      {
        operation: 'deleteFiles',
        entity: 'files',
        ids,
        count: ids.length,
        ...(dryRun ? { dryRun: true } : {}),
      },
      (trx) => deleteFilesInTransaction(this.backend, trx, fileIds, options),
    );
  }

  /** Atomically replaces explicit file tags for the given explicit files. */
  async setFileTags(
    fileIds: readonly ID[],
    tagIds: readonly ID[],
    options: DryRunMutationOptions = {},
  ): Promise<SetFileTagsResult> {
    const ids = Array.isArray(fileIds) ? [...fileIds] : [];
    const dryRun =
      typeof options === 'object' && options !== null && options.dryRun === true;
    return this.#runGuardedMutation(
      {
        operation: 'setFileTags',
        entity: 'file_tags',
        ids,
        count: ids.length,
        ...(dryRun ? { dryRun: true } : {}),
      },
      (trx) => setFileTagsInTransaction(this.backend, trx, fileIds, tagIds, options),
    );
  }

  /** Recomputes persisted explicit tag counts for the given explicit files. */
  async refreshFileTagCounts(fileIds: readonly ID[]): Promise<RefreshFileTagCountsResult> {
    const ids = Array.isArray(fileIds) ? [...fileIds] : [];
    return this.#runGuardedMutation(
      {
        operation: 'refreshFileTagCounts',
        entity: 'files',
        ids,
        count: ids.length,
      },
      (trx) => refreshFileTagCountsInTransaction(this.backend, trx, ids),
    );
  }

  /** Creates an extra-property definition. */
  async createExtraProperty(input: ExtraPropertyCreateInput): Promise<ExtraPropertyDTO> {
    const ids =
      typeof input?.id === 'string' && input.id.length > 0 ? [input.id] : [];
    return this.#runGuardedMutation(
      { operation: 'createExtraProperty', entity: 'extra_properties', ids, count: 1 },
      (trx) => createExtraPropertyInTransaction(this.backend, trx, input),
    );
  }

  /** Updates an extra-property definition. */
  async updateExtraProperty(
    id: ID,
    input: ExtraPropertyUpdateInput,
  ): Promise<ExtraPropertyDTO> {
    return this.#runGuardedMutation(
      { operation: 'updateExtraProperty', entity: 'extra_properties', ids: [id], count: 1 },
      (trx) => updateExtraPropertyInTransaction(this.backend, trx, id, input),
    );
  }

  /** Deletes extra-property definitions and their stored values. */
  async deleteExtraProperties(ids: readonly ID[]): Promise<void> {
    const list = Array.isArray(ids) ? [...ids] : [];
    return this.#runGuardedMutation(
      {
        operation: 'deleteExtraProperties',
        entity: 'extra_properties',
        ids: list,
        count: list.length,
      },
      () => deleteExtraPropertiesInTransaction(this.backend, ids),
    );
  }

  /** Sets or clears one typed extra-property value on explicit files. */
  async setExtraPropertyValues(
    input: SetExtraPropertyValuesInput,
  ): Promise<SetExtraPropertyValuesResult> {
    const ids =
      Array.isArray(input?.fileIds) ? [...input.fileIds] : [];
    const dryRun = input?.dryRun === true;
    return this.#runGuardedMutation(
      {
        operation: 'setExtraPropertyValues',
        entity: 'ep_values',
        ids,
        count: ids.length,
        ...(dryRun ? { dryRun: true } : {}),
      },
      (trx) => setExtraPropertyValuesInTransaction(this.backend, trx, input),
    );
  }

  /** Updates or removes ranks for explicit files in a numeric Extra Property group. */
  async updateGroupFileRanks(
    input: UpdateGroupFileRanksInput,
  ): Promise<UpdateGroupFileRanksResult> {
    this.#requireOpen();
    const normalized = normalizeUpdateGroupFileRanksInput(input);
    if (normalized.updates.length === 0) {
      return { dryRun: normalized.dryRun, applied: !normalized.dryRun, updateCount: 0 };
    }
    const ids = normalized.updates.map(({ fileId }) => fileId);
    return this.#runGuardedMutation(
      {
        operation: 'updateGroupFileRanks',
        entity: 'ep_values',
        ids,
        count: ids.length,
        ...(normalized.dryRun ? { dryRun: true } : {}),
      },
      (trx) => updateGroupFileRanksInTransaction(this.backend, trx, normalized),
    );
  }

  /** Creates a tag palette with ordered tag items. */
  async createTagPalette(input: TagPaletteCreateInput): Promise<TagPaletteDTO> {
    const ids =
      typeof input?.id === 'string' && input.id.length > 0 ? [input.id] : [];
    return this.#runGuardedMutation(
      { operation: 'createTagPalette', entity: 'tag_palettes', ids, count: 1 },
      (trx) => createTagPaletteInTransaction(this.backend, trx, input),
    );
  }

  /** Updates a tag palette and optionally replaces its ordered tag items. */
  async updateTagPalette(
    id: ID,
    input: TagPaletteUpdateInput,
  ): Promise<TagPaletteDTO> {
    return this.#runGuardedMutation(
      { operation: 'updateTagPalette', entity: 'tag_palettes', ids: [id], count: 1 },
      (trx) => updateTagPaletteInTransaction(this.backend, trx, id, input),
    );
  }

  /** Deletes tag palettes and their palette items. */
  async deleteTagPalettes(ids: readonly ID[]): Promise<void> {
    const list = Array.isArray(ids) ? [...ids] : [];
    return this.#runGuardedMutation(
      {
        operation: 'deleteTagPalettes',
        entity: 'tag_palettes',
        ids: list,
        count: list.length,
      },
      () => deleteTagPalettesInTransaction(this.backend, ids),
    );
  }

  /** Creates a saved search with its criteria tree. */
  async createSavedSearch(input: SavedSearchCreateInput): Promise<FileSearchDTO> {
    const ids =
      typeof input?.id === 'string' && input.id.length > 0 ? [input.id] : [];
    return this.#runGuardedMutation(
      { operation: 'createSavedSearch', entity: 'searches', ids, count: 1 },
      (trx) => createSavedSearchInTransaction(this.backend, trx, input),
    );
  }

  /** Updates a saved search and optionally replaces its criteria tree. */
  async updateSavedSearch(
    id: ID,
    input: SavedSearchUpdateInput,
  ): Promise<FileSearchDTO> {
    return this.#runGuardedMutation(
      { operation: 'updateSavedSearch', entity: 'searches', ids: [id], count: 1 },
      (trx) => updateSavedSearchInTransaction(this.backend, trx, id, input),
    );
  }

  /** Deletes saved searches with their groups and criteria. */
  async deleteSavedSearches(ids: readonly ID[]): Promise<void> {
    const list = Array.isArray(ids) ? [...ids] : [];
    return this.#runGuardedMutation(
      {
        operation: 'deleteSavedSearches',
        entity: 'searches',
        ids: list,
        count: list.length,
      },
      (trx) => deleteSavedSearchesInTransaction(this.backend, trx, ids),
    );
  }

  /** Replaces tags attached to an existing location node (location_tags only). */
  async setLocationTags(nodeId: ID, tagIds: readonly ID[]): Promise<void> {
    return this.#runGuardedMutation(
      {
        operation: 'setLocationTags',
        entity: 'location_tags',
        ids: [nodeId],
        count: Array.isArray(tagIds) ? tagIds.length : 0,
      },
      (trx) => setLocationTagsInTransaction(trx, nodeId, tagIds),
    );
  }

  /** Runs SQLite optimize and optional VACUUM under write-grant ownership. */
  async optimizeDatabase(
    options: OptimizeDatabaseOptions = {},
  ): Promise<OptimizeDatabaseResult> {
    this.#requireOpen();
    const protocol = this.#requireProtocolAdapter();
    return protocol.withWriteSession({}, async () => {
      const result = await optimizeDatabase(this.backend.getDatabase(), options);
      this.#emitChange();
      return result;
    });
  }

  /** Creates a tag in the hierarchy, validating names, aliases, implications and cycles. */
  async createTag(input: TagCreateInput): Promise<TagDTO> {
    const ids = typeof input.id === 'string' && input.id.length > 0 ? [input.id] : [];
    return this.#runGuardedMutation(
      { operation: 'createTag', entity: 'tags', ids, count: 1 },
      (trx) => createTagInTransaction(this.backend, trx, input),
    );
  }

  /** Updates scalar fields and optionally replaces aliases and implied tags. */
  async updateTag(tagId: ID, input: TagUpdateInput): Promise<TagDTO> {
    return this.#runGuardedMutation(
      { operation: 'updateTag', entity: 'tags', ids: [tagId], count: 1 },
      (trx) => updateTagInTransaction(this.backend, trx, tagId, input),
    );
  }

  /** Moves a tag to a new parent and optional sibling position. */
  async moveTag(tagId: ID, input: TagMoveInput): Promise<TagDTO> {
    return this.#runGuardedMutation(
      { operation: 'moveTag', entity: 'tags', ids: [tagId], count: 1 },
      (trx) => moveTagInTransaction(this.backend, trx, tagId, input),
    );
  }

  /** Deletes a tag and its subtree, cascading related rows. */
  async deleteTag(tagId: ID): Promise<void> {
    return this.#runGuardedMutation(
      { operation: 'deleteTag', entity: 'tags', ids: [tagId], count: 1 },
      (trx) => deleteTagInTransaction(this.backend, trx, tagId),
    );
  }

  /** Merges one leaf tag into another, moving its relations and optional aliases. */
  async mergeTags(input: TagMergeInput): Promise<TagDTO> {
    return this.#runGuardedMutation(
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
    return this.#runGuardedMutation(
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
    return this.#runGuardedMutation(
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
    return this.#runGuardedMutation(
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
    return this.#runGuardedMutation(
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

  async #runGuardedMutation<T>(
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
