/** Core-native MCP tool definitions bound directly to BackendAdapter methods. */

import { serializeForJson } from '@allusion-tools/core';
import type {
  ApplyTagPlanInput,
  BackendAdapter,
  DatabaseSchemaOptions,
  DryRunMutationOptions,
  ExtraPropertyCreateInput,
  ExtraPropertyUpdateInput,
  FileListOptions,
  FileLookupInput,
  FileUpdateInput,
  ID,
  ListTagsOptions,
  OptimizeDatabaseOptions,
  RecountTagsOptions,
  SavedSearchCreateInput,
  SavedSearchUpdateInput,
  SetExtraPropertyValuesInput,
  UpdateGroupFileRanksInput,
  TagContextOptions,
  TagCreateInput,
  TagMergeInput,
  TagMoveInput,
  TagOverviewOptions,
  TagPaletteCreateInput,
  TagPaletteUpdateInput,
  TagQueryRef,
  TagTreeOptions,
  TagsContextOptions,
  TagUpdateInput,
  ValidateTagsOptions,
} from '@allusion-tools/core';

import type { ToolArguments, ToolDefinition, ToolHandler } from './tools.ts';

export interface CoreToolDefinition extends ToolDefinition {
  adapterMethod: string;
}

function objectSchema(
  properties: Record<string, unknown>,
  required: readonly string[] = [],
): Record<string, unknown> {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required: [...required] } : {}),
    additionalProperties: false,
  };
}

function emptySchema(): Record<string, unknown> {
  return objectSchema({});
}

const ID_SCHEMA = { type: 'string', minLength: 1, description: 'Allusion entity ID.' };

const DRY_RUN_OPTIONS_SCHEMA = objectSchema({
  dryRun: { type: 'boolean', description: 'Validate and roll back instead of committing.' },
});

const TAG_QUERY_REF_SCHEMA = {
  description: 'Tag ID, or an object selecting by id or name/alias.',
  anyOf: [
    { type: 'string', minLength: 1 },
    objectSchema({
      id: ID_SCHEMA,
      name: { type: 'string', minLength: 1 },
    }),
  ],
};

const TAG_PLAN_REF_SCHEMA = {
  description: 'Tag ID or plan-local { ref } label.',
  anyOf: [
    { type: 'string', minLength: 1 },
    objectSchema({ ref: { type: 'string', minLength: 1 } }, ['ref']),
  ],
};

const ID_LIST_SCHEMA = {
  type: 'array',
  items: { type: 'string', minLength: 1 },
};

const TAG_MUTABLE_PROPERTIES = {
  name: { type: 'string', description: 'Tag display name.' },
  aliases: { type: 'array', items: { type: 'string' }, description: 'Replacement alias list.' },
  impliedTagIds: {
    type: 'array',
    items: { type: 'string', minLength: 1 },
    description: 'Replacement implied-tag ID list.',
  },
  color: { type: 'string' },
  description: { type: 'string' },
  isHidden: { type: 'boolean' },
  isHeader: { type: 'boolean' },
  isVisibleInherited: { type: 'boolean' },
};

const TAG_UPDATE_INPUT_SCHEMA = objectSchema(TAG_MUTABLE_PROPERTIES);

const FILE_ORDER_FIELDS = [
  'id',
  'ino',
  'locationId',
  'relativePath',
  'absolutePath',
  'directoryPath',
  'tagSorting',
  'tagCount',
  'name',
  'extension',
  'size',
  'width',
  'height',
  'dateAdded',
  'dateModified',
  'dateModifiedOS',
  'dateModifiedOs',
  'dateLastIndexed',
  'dateCreated',
  'random',
];

function input<T>(value: unknown): T {
  return value as T;
}

async function runVoid(action: () => Promise<void>): Promise<null> {
  await action();
  return null;
}

function coreTool(
  adapterMethod: string,
  name: string,
  description: string,
  inputSchema: Record<string, unknown>,
  handler: ToolHandler,
): CoreToolDefinition {
  return { adapterMethod, name, description, inputSchema, handler };
}

/** Builds every MCP tool bound to the given core adapter. */
export function createCoreToolDefinitions(adapter: BackendAdapter): CoreToolDefinition[] {
  return [
    // Diagnostics and statistics
    coreTool(
      'getDatabaseInfo',
      'get_database_info',
      'Read database metadata, SQLite settings, migrations and table row counts.',
      emptySchema(),
      async () => serializeForJson(await adapter.getDatabaseInfo()),
    ),
    coreTool(
      'getDatabaseSchema',
      'get_database_schema',
      'Read table, column, foreign-key, index and DDL metadata.',
      objectSchema({
        tables: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional table names to include.',
        },
      }),
      async (args) =>
        serializeForJson(await adapter.getDatabaseSchema(input<DatabaseSchemaOptions>(args))),
    ),
    coreTool(
      'getLibraryStats',
      'get_library_stats',
      'Read library counts, file/tag summaries and relation orphan counts.',
      emptySchema(),
      async () => serializeForJson(await adapter.getLibraryStats()),
    ),

    // Tag exploration
    coreTool(
      'listTags',
      'list_tags',
      'List tags with hierarchy paths, filters and offset pagination.',
      objectSchema({
        ids: { ...ID_LIST_SCHEMA, description: 'Optional tag IDs to include.' },
        nameContains: { type: 'string' },
        descriptionContains: { type: 'string' },
        parentId: ID_SCHEMA,
        underTagId: ID_SCHEMA,
        maxDepth: { type: 'integer', minimum: 0 },
        includeSystem: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1 },
        offset: { type: 'integer', minimum: 0 },
      }),
      async (args) => serializeForJson(await adapter.listTags(input<ListTagsOptions>(args))),
    ),
    coreTool(
      'getTagTree',
      'get_tag_tree',
      'Read a depth-bounded nested tag tree.',
      objectSchema({
        rootId: ID_SCHEMA,
        maxDepth: { type: 'integer', minimum: 0 },
      }),
      async (args) => serializeForJson(await adapter.getTagTree(input<TagTreeOptions>(args))),
    ),
    coreTool(
      'getTagContext',
      'get_tag_context',
      'Read a tag with its path, parent, siblings, children, co-occurring tags, candidates and alias collisions.',
      objectSchema(
        {
          tag: TAG_QUERY_REF_SCHEMA,
          options: objectSchema({
            cooccurrenceLimit: { type: 'integer', minimum: 0 },
            candidateLimit: { type: 'integer', minimum: 0 },
          }),
        },
        ['tag'],
      ),
      async (args) =>
        serializeForJson(
          await adapter.getTagContext(
            args.tag as unknown as TagQueryRef,
            (args.options ?? {}) as TagContextOptions,
          ),
        ),
    ),
    coreTool(
      'getTagOverview',
      'get_tag_overview',
      'Read a bounded category guide from the tag hierarchy.',
      objectSchema({
        rootId: ID_SCHEMA,
        maxDepth: { type: 'integer', minimum: 0 },
        maxSiblingsPerParent: { type: 'integer', minimum: 0 },
        maxResults: { type: 'integer', minimum: 1 },
        includeSystem: { type: 'boolean' },
        aliasLimit: { type: 'integer', minimum: 0 },
        descriptionLength: { type: 'integer', minimum: 0 },
      }),
      async (args) =>
        serializeForJson(await adapter.getTagOverview(input<TagOverviewOptions>(args))),
    ),
    coreTool(
      'getTagsContext',
      'get_tags_context',
      'Resolve a batch of tag references to compact budgeted context entries and missing-query hints.',
      objectSchema(
        {
          tags: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            description: 'Tag IDs, names or aliases to resolve.',
          },
          maxTags: { type: 'integer', minimum: 1 },
          descriptionLength: { type: 'integer', minimum: 0 },
          childLimit: { type: 'integer', minimum: 0 },
          relationLimit: { type: 'integer', minimum: 0 },
          aliasLimit: { type: 'integer', minimum: 0 },
          candidateLimit: { type: 'integer', minimum: 0 },
          totalCharBudget: { type: 'integer', minimum: 1 },
        },
        ['tags'],
      ),
      async (args) =>
        serializeForJson(await adapter.getTagsContext(input<TagsContextOptions>(args))),
    ),
    coreTool(
      'validateTags',
      'validate_tags',
      'Check whether tag names, aliases or IDs exist in the library; returns canonical matches and candidate hints for missing queries.',
      objectSchema(
        {
          tags: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            description: 'Tag names, aliases or IDs to validate.',
          },
          candidateLimit: {
            type: 'integer',
            minimum: 0,
            description: 'Maximum near-match candidates per missing query (default 3).',
          },
        },
        ['tags'],
      ),
      async (args) => serializeForJson(await adapter.validateTags(input<ValidateTagsOptions>(args))),
    ),
    coreTool(
      'getTagClosure',
      'get_tag_closure',
      'Expand a tag into descendant subtags and transitively implying tags.',
      objectSchema({ tagId: ID_SCHEMA }, ['tagId']),
      async (args) => serializeForJson(await adapter.getTagClosure(args.tagId as ID)),
    ),

    // Files
    coreTool(
      'listFiles',
      'list_files',
      'List files with selector filters, criteria trees, ordering and offset pagination.',
      objectSchema({
        fileIds: { ...ID_LIST_SCHEMA, description: 'Explicit file IDs.' },
        nameContains: { type: 'string' },
        pathContains: { type: 'string' },
        extension: { type: 'string' },
        locationId: ID_SCHEMA,
        directoryPath: { type: 'string' },
        tagIds: { ...ID_LIST_SCHEMA, description: 'Explicit tag IDs to match.' },
        tagMode: { type: 'string', enum: ['any', 'all'] },
        untagged: { type: 'boolean' },
        criteria: {
          type: 'object',
          description:
            'FileCriteria tree: a condition with key/operator/valueType/value or a group with conjunction and children.',
        },
        orderBy: { type: 'string', enum: FILE_ORDER_FIELDS },
        order: { type: 'string', enum: ['asc', 'desc'] },
        limit: { type: 'integer', minimum: 1 },
        offset: { type: 'integer', minimum: 0 },
        includeExtraProperties: { type: 'boolean' },
      }),
      async (args) => serializeForJson(await adapter.listFiles(input<FileListOptions>(args))),
    ),
    coreTool(
      'getFile',
      'get_file',
      'Read one file by ID or absolute path with resolved tags, virtual location tags and extra-property details.',
      objectSchema({
        id: ID_SCHEMA,
        absolutePath: { type: 'string', minLength: 1 },
      }),
      async (args) => serializeForJson(await adapter.getFile(input<FileLookupInput>(args))),
    ),

    // Locations and metadata reads
    coreTool(
      'readLocations',
      'list_locations',
      'Read the location tree with root and sub-locations.',
      emptySchema(),
      async () => serializeForJson(await adapter.readLocations()),
    ),
    coreTool(
      'readExtraProperties',
      'list_extra_properties',
      'Read extra-property definitions.',
      emptySchema(),
      async () => serializeForJson(await adapter.readExtraProperties()),
    ),
    coreTool(
      'readTagPalettes',
      'list_tag_palettes',
      'Read tag palettes and their ordered tag items.',
      emptySchema(),
      async () => serializeForJson(await adapter.readTagPalettes()),
    ),
    coreTool(
      'readSearches',
      'list_saved_searches',
      'Read saved searches with normalized date criteria.',
      emptySchema(),
      async () => serializeForJson(await adapter.readSearches()),
    ),

    // Tag mutations
    coreTool(
      'createTag',
      'create_tag',
      'Create a tag in the hierarchy with optional aliases, implications, description and display fields.',
      objectSchema(
        {
          id: ID_SCHEMA,
          ...TAG_MUTABLE_PROPERTIES,
          parentId: ID_SCHEMA,
          index: { type: 'integer' },
        },
        ['name'],
      ),
      async (args) => serializeForJson(await adapter.createTag(input<TagCreateInput>(args))),
    ),
    coreTool(
      'updateTag',
      'update_tag',
      'Update scalar fields and optionally replace aliases and implied tags.',
      objectSchema(
        {
          tagId: ID_SCHEMA,
          input: TAG_UPDATE_INPUT_SCHEMA,
        },
        ['tagId', 'input'],
      ),
      async (args) =>
        serializeForJson(
          await adapter.updateTag(args.tagId as ID, input<TagUpdateInput>(args.input)),
        ),
    ),
    coreTool(
      'moveTag',
      'move_tag',
      'Move a tag to a new parent and optional sibling position.',
      objectSchema(
        {
          tagId: ID_SCHEMA,
          input: objectSchema(
            {
              parentId: ID_SCHEMA,
              index: { type: 'integer' },
            },
            ['parentId'],
          ),
        },
        ['tagId', 'input'],
      ),
      async (args) =>
        serializeForJson(
          await adapter.moveTag(args.tagId as ID, input<TagMoveInput>(args.input)),
        ),
    ),
    coreTool(
      'deleteTag',
      'delete_tag',
      'Delete a tag and its subtree, cascading related rows.',
      objectSchema({ tagId: ID_SCHEMA }, ['tagId']),
      async (args) => runVoid(() => adapter.deleteTag(args.tagId as ID)),
    ),
    coreTool(
      'mergeTags',
      'merge_tags',
      'Merge one leaf tag into another, moving relations and optionally adding its name as an alias.',
      objectSchema(
        {
          from: ID_SCHEMA,
          to: ID_SCHEMA,
          addNameAsAlias: { type: 'boolean' },
        },
        ['from', 'to'],
      ),
      async (args) => serializeForJson(await adapter.mergeTags(input<TagMergeInput>(args))),
    ),
    coreTool(
      'assignTagToFiles',
      'assign_tag_to_files',
      'Assign one tag to explicit files.',
      objectSchema(
        {
          tagId: ID_SCHEMA,
          fileIds: { ...ID_LIST_SCHEMA, description: 'Explicit file IDs.' },
        },
        ['tagId', 'fileIds'],
      ),
      async (args) =>
        runVoid(() => adapter.assignTagToFiles(args.tagId as ID, input<ID[]>(args.fileIds))),
    ),
    coreTool(
      'removeTagFromFiles',
      'remove_tag_from_files',
      'Remove one tag from explicit files.',
      objectSchema(
        {
          tagId: ID_SCHEMA,
          fileIds: { ...ID_LIST_SCHEMA, description: 'Explicit file IDs.' },
        },
        ['tagId', 'fileIds'],
      ),
      async (args) =>
        runVoid(() => adapter.removeTagFromFiles(args.tagId as ID, input<ID[]>(args.fileIds))),
    ),
    coreTool(
      'setFileTags',
      'set_file_tags',
      'Atomically replace explicit file tags for the given explicit files.',
      objectSchema(
        {
          fileIds: { ...ID_LIST_SCHEMA, description: 'Explicit file IDs.' },
          tagIds: { ...ID_LIST_SCHEMA, description: 'Replacement tag IDs.' },
          options: DRY_RUN_OPTIONS_SCHEMA,
        },
        ['fileIds', 'tagIds'],
      ),
      async (args) =>
        serializeForJson(
          await adapter.setFileTags(
            input<ID[]>(args.fileIds),
            input<ID[]>(args.tagIds),
            input<DryRunMutationOptions>(args.options ?? {}),
          ),
        ),
    ),
    coreTool(
      'refreshFileTagCounts',
      'refresh_file_tag_counts',
      'Recompute persisted explicit tag counts for explicit files.',
      objectSchema(
        {
          fileIds: { ...ID_LIST_SCHEMA, description: 'Explicit file IDs.' },
        },
        ['fileIds'],
      ),
      async (args) =>
        serializeForJson(
          await adapter.refreshFileTagCounts(input<ID[]>(args.fileIds)),
        ),
    ),
    coreTool(
      'recountTags',
      'recount_tags',
      'Recompute cached tag file counts and clear dirty flags.',
      objectSchema({
        ids: { ...ID_LIST_SCHEMA, description: 'Optional tag IDs to update.' },
        onlyDirty: { type: 'boolean' },
      }),
      async (args) => serializeForJson(await adapter.recountTags(input<RecountTagsOptions>(args))),
    ),
    coreTool(
      'applyTagPlan',
      'apply_tag_plan',
      'Apply ordered tag actions in one guarded transaction, optionally rolling back as a dry run.',
      objectSchema(
        {
          actions: {
            type: 'array',
            description: 'Ordered TagPlanAction entries.',
            items: objectSchema(
              {
                action: {
                  type: 'string',
                  enum: [
                    'create',
                    'update',
                    'move',
                    'delete',
                    'merge',
                    'assign',
                    'remove',
                    'recount',
                  ],
                },
                ref: { type: 'string' },
                id: ID_SCHEMA,
                name: { type: 'string' },
                parentId: TAG_PLAN_REF_SCHEMA,
                index: { type: 'integer' },
                aliases: { type: 'array', items: { type: 'string' } },
                impliedTagIds: { type: 'array', items: TAG_PLAN_REF_SCHEMA },
                color: { type: 'string' },
                description: { type: 'string' },
                isHidden: { type: 'boolean' },
                isHeader: { type: 'boolean' },
                isVisibleInherited: { type: 'boolean' },
                tag: TAG_PLAN_REF_SCHEMA,
                from: TAG_PLAN_REF_SCHEMA,
                to: TAG_PLAN_REF_SCHEMA,
                addNameAsAlias: { type: 'boolean' },
                fileIds: { ...ID_LIST_SCHEMA, description: 'Explicit file IDs.' },
                ids: { type: 'array', items: TAG_PLAN_REF_SCHEMA },
                onlyDirty: { type: 'boolean' },
              },
              ['action'],
            ),
          },
          dryRun: { type: 'boolean' },
        },
        ['actions'],
      ),
      async (args) => serializeForJson(await adapter.applyTagPlan(input<ApplyTagPlanInput>(args))),
    ),

    // File mutations
    coreTool(
      'updateFile',
      'update_file',
      'Update editable file fields, currently tagSorting.',
      objectSchema(
        {
          fileId: ID_SCHEMA,
          input: objectSchema({
            tagSorting: { type: 'string', enum: ['insertion', 'hierarchy'] },
          }),
        },
        ['fileId', 'input'],
      ),
      async (args) =>
        serializeForJson(
          await adapter.updateFile(args.fileId as ID, input<FileUpdateInput>(args.input)),
        ),
    ),
    coreTool(
      'deleteFiles',
      'delete_files',
      'Delete explicit file records and clean relation rows, optionally as a dry run.',
      objectSchema(
        {
          fileIds: { ...ID_LIST_SCHEMA, description: 'Explicit file IDs.' },
          options: DRY_RUN_OPTIONS_SCHEMA,
        },
        ['fileIds'],
      ),
      async (args) =>
        serializeForJson(
          await adapter.deleteFiles(
            input<ID[]>(args.fileIds),
            input<DryRunMutationOptions>(args.options ?? {}),
          ),
        ),
    ),

    // Extra properties
    coreTool(
      'createExtraProperty',
      'create_extra_property',
      'Create an extra-property definition.',
      objectSchema(
        {
          id: ID_SCHEMA,
          name: { type: 'string', minLength: 1 },
          type: { type: 'string', enum: ['text', 'number'] },
          isGroup: { type: 'boolean', description: 'Expose a numeric property as a file group.' },
        },
        ['name', 'type'],
      ),
      async (args) =>
        serializeForJson(await adapter.createExtraProperty(input<ExtraPropertyCreateInput>(args))),
    ),
    coreTool(
      'updateExtraProperty',
      'update_extra_property',
      'Update an extra-property definition.',
      objectSchema(
        {
          id: ID_SCHEMA,
          input: objectSchema({
            name: { type: 'string', minLength: 1 },
            type: { type: 'string', enum: ['text', 'number'] },
            isGroup: { type: 'boolean', description: 'Expose a numeric property as a file group.' },
          }),
        },
        ['id', 'input'],
      ),
      async (args) =>
        serializeForJson(
          await adapter.updateExtraProperty(
            args.id as ID,
            input<ExtraPropertyUpdateInput>(args.input),
          ),
        ),
    ),
    coreTool(
      'deleteExtraProperties',
      'delete_extra_properties',
      'Delete extra-property definitions and their stored values.',
      objectSchema(
        {
          ids: { ...ID_LIST_SCHEMA, description: 'Extra-property IDs.' },
        },
        ['ids'],
      ),
      async (args) => runVoid(() => adapter.deleteExtraProperties(input<ID[]>(args.ids))),
    ),
    coreTool(
      'setExtraPropertyValues',
      'set_extra_property_values',
      'Set or clear one typed extra-property value on explicit files, optionally as a dry run.',
      objectSchema(
        {
          fileIds: { ...ID_LIST_SCHEMA, description: 'Explicit file IDs.' },
          extraPropertyId: ID_SCHEMA,
          value: {
            type: ['string', 'number', 'null'],
            description: 'Typed value; null clears the property from the files.',
          },
          dryRun: { type: 'boolean' },
        },
        ['fileIds', 'extraPropertyId', 'value'],
      ),
      async (args) =>
        serializeForJson(
          await adapter.setExtraPropertyValues(input<SetExtraPropertyValuesInput>(args)),
        ),
    ),
    coreTool(
      'updateGroupFileRanks',
      'update_group_file_ranks',
      'Update or remove ranks for explicit files in a numeric Extra Property group, with decimal collision handling.',
      objectSchema(
        {
          groupId: ID_SCHEMA,
          updates: {
            type: 'array',
            items: objectSchema(
              {
                fileId: ID_SCHEMA,
                rank: {
                  type: ['number', 'null'],
                  description: 'Finite rank value; null removes the file from this group.',
                },
              },
              ['fileId', 'rank'],
            ),
          },
          collisionMode: {
            type: 'string',
            enum: ['insert', 'preserve'],
            description:
              'Decimal rank collision handling: insert dropped files before existing members or preserve explicit ranks.',
          },
          dryRun: { type: 'boolean', description: 'Validate and roll back instead of committing.' },
        },
        ['groupId', 'updates'],
      ),
      async (args) =>
        serializeForJson(await adapter.updateGroupFileRanks(input<UpdateGroupFileRanksInput>(args))),
    ),

    // Tag palettes
    coreTool(
      'createTagPalette',
      'create_tag_palette',
      'Create a tag palette with ordered tag IDs.',
      objectSchema(
        {
          id: ID_SCHEMA,
          name: { type: 'string', minLength: 1 },
          index: { type: 'integer' },
          tags: { ...ID_LIST_SCHEMA, description: 'Ordered tag IDs; duplicates allowed.' },
        },
        ['name'],
      ),
      async (args) =>
        serializeForJson(await adapter.createTagPalette(input<TagPaletteCreateInput>(args))),
    ),
    coreTool(
      'updateTagPalette',
      'update_tag_palette',
      'Update a tag palette and optionally replace its ordered tag items.',
      objectSchema(
        {
          id: ID_SCHEMA,
          input: objectSchema({
            name: { type: 'string', minLength: 1 },
            index: { type: 'integer' },
            tags: { ...ID_LIST_SCHEMA, description: 'Replacement ordered tag IDs.' },
          }),
        },
        ['id', 'input'],
      ),
      async (args) =>
        serializeForJson(
          await adapter.updateTagPalette(args.id as ID, input<TagPaletteUpdateInput>(args.input)),
        ),
    ),
    coreTool(
      'deleteTagPalettes',
      'delete_tag_palettes',
      'Delete tag palettes and their palette items.',
      objectSchema({ ids: ID_LIST_SCHEMA }, ['ids']),
      async (args) => runVoid(() => adapter.deleteTagPalettes(input<ID[]>(args.ids))),
    ),

    // Saved searches
    coreTool(
      'createSavedSearch',
      'create_saved_search',
      'Create a saved search with its criteria tree.',
      objectSchema(
        {
          id: ID_SCHEMA,
          name: { type: 'string', minLength: 1 },
          index: { type: 'integer' },
          rootGroup: {
            type: 'object',
            description: 'SearchGroupDTO criteria tree.',
          },
        },
        ['name', 'rootGroup'],
      ),
      async (args) =>
        serializeForJson(await adapter.createSavedSearch(input<SavedSearchCreateInput>(args))),
    ),
    coreTool(
      'updateSavedSearch',
      'update_saved_search',
      'Update a saved search and optionally replace its criteria tree.',
      objectSchema(
        {
          id: ID_SCHEMA,
          input: objectSchema({
            name: { type: 'string', minLength: 1 },
            index: { type: 'integer' },
            rootGroup: { type: 'object', description: 'Replacement SearchGroupDTO tree.' },
          }),
        },
        ['id', 'input'],
      ),
      async (args) =>
        serializeForJson(
          await adapter.updateSavedSearch(args.id as ID, input<SavedSearchUpdateInput>(args.input)),
        ),
    ),
    coreTool(
      'deleteSavedSearches',
      'delete_saved_searches',
      'Delete saved searches with their groups and criteria.',
      objectSchema({ ids: ID_LIST_SCHEMA }, ['ids']),
      async (args) => runVoid(() => adapter.deleteSavedSearches(input<ID[]>(args.ids))),
    ),

    // Location tags and maintenance
    coreTool(
      'setLocationTags',
      'set_location_tags',
      'Replace tags attached to an existing location node.',
      objectSchema(
        {
          nodeId: ID_SCHEMA,
          tagIds: { ...ID_LIST_SCHEMA, description: 'Replacement tag IDs.' },
        },
        ['nodeId', 'tagIds'],
      ),
      async (args) =>
        runVoid(() =>
          adapter.setLocationTags(args.nodeId as ID, input<ID[]>(args.tagIds)),
        ),
    ),
    coreTool(
      'optimizeDatabase',
      'optimize_database',
      'Run SQLite optimize and optionally VACUUM under the guarded write path.',
      objectSchema({ vacuum: { type: 'boolean' } }),
      async (args) =>
        serializeForJson(await adapter.optimizeDatabase(input<OptimizeDatabaseOptions>(args))),
    ),
  ];
}
