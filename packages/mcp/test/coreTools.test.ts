import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BackendAdapter } from '@allusion-tools/core';

import { createCoreToolDefinitions } from '../src/mcp/coreTools.ts';

const EXPECTED_BINDINGS: ReadonlyArray<readonly [string, string]> = [
  ['get_database_info', 'getDatabaseInfo'],
  ['get_database_schema', 'getDatabaseSchema'],
  ['get_library_stats', 'getLibraryStats'],
  ['list_tags', 'listTags'],
  ['get_tag_tree', 'getTagTree'],
  ['get_tag_context', 'getTagContext'],
  ['get_tag_overview', 'getTagOverview'],
  ['get_tags_context', 'getTagsContext'],
  ['validate_tags', 'validateTags'],
  ['get_tag_closure', 'getTagClosure'],
  ['list_files', 'listFiles'],
  ['get_file', 'getFile'],
  ['list_locations', 'readLocations'],
  ['list_extra_properties', 'readExtraProperties'],
  ['list_tag_palettes', 'readTagPalettes'],
  ['list_saved_searches', 'readSearches'],
  ['create_tag', 'createTag'],
  ['update_tag', 'updateTag'],
  ['move_tag', 'moveTag'],
  ['delete_tag', 'deleteTag'],
  ['merge_tags', 'mergeTags'],
  ['assign_tag_to_files', 'assignTagToFiles'],
  ['remove_tag_from_files', 'removeTagFromFiles'],
  ['set_file_tags', 'setFileTags'],
  ['refresh_file_tag_counts', 'refreshFileTagCounts'],
  ['recount_tags', 'recountTags'],
  ['apply_tag_plan', 'applyTagPlan'],
  ['update_file', 'updateFile'],
  ['delete_files', 'deleteFiles'],
  ['create_extra_property', 'createExtraProperty'],
  ['update_extra_property', 'updateExtraProperty'],
  ['delete_extra_properties', 'deleteExtraProperties'],
  ['set_extra_property_values', 'setExtraPropertyValues'],
  ['update_group_file_ranks', 'updateGroupFileRanks'],
  ['create_tag_palette', 'createTagPalette'],
  ['update_tag_palette', 'updateTagPalette'],
  ['delete_tag_palettes', 'deleteTagPalettes'],
  ['create_saved_search', 'createSavedSearch'],
  ['update_saved_search', 'updateSavedSearch'],
  ['delete_saved_searches', 'deleteSavedSearches'],
  ['set_location_tags', 'setLocationTags'],
  ['optimize_database', 'optimizeDatabase'],
];

function definitions() {
  return createCoreToolDefinitions({} as BackendAdapter);
}

test('registers the complete core-native tool catalog', () => {
  const tools = definitions();
  assert.deepEqual(
    tools.map((tool) => [tool.name, tool.adapterMethod]),
    EXPECTED_BINDINGS,
  );
  assert.equal(tools.length, 42);
  assert.equal(new Set(tools.map((tool) => tool.name)).size, tools.length);

  const adapterPrototype = BackendAdapter.prototype as unknown as Record<string, unknown>;
  for (const tool of tools) {
    assert.equal(
      typeof adapterPrototype[tool.adapterMethod],
      'function',
      `${tool.name} binds missing adapter method ${tool.adapterMethod}`,
    );
  }

  const names = new Set(tools.map((tool) => tool.name));
  for (const excluded of [
    'query_sql',
    'execute_sql',
    'backup_db',
    'add_location',
    'update_location',
    'delete_location',
    'upsert_tag',
  ]) {
    assert.equal(names.has(excluded), false, `unexpected tool ${excluded}`);
  }
});

test('tool schemas are object schemas with valid required fields', () => {
  for (const tool of definitions()) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 0);
    assert.equal(tool.inputSchema.type, 'object', `${tool.name} schema type`);
    assert.equal(typeof tool.inputSchema.properties, 'object');

    const properties = tool.inputSchema.properties as Record<string, unknown>;
    const required = tool.inputSchema.required;
    if (required !== undefined) {
      assert.ok(Array.isArray(required), `${tool.name} required must be an array`);
      for (const rawField of required as unknown[]) {
        assert.equal(typeof rawField, 'string');
        const field = String(rawField);
        assert.ok(field in properties, `${tool.name} required field ${field} missing`);
      }
    }
  }
});

test('representative schemas require the core input fields', () => {
  const byName = new Map(definitions().map((tool) => [tool.name, tool]));

  assert.deepEqual(byName.get('create_tag')?.inputSchema.required, ['name']);
  assert.deepEqual(byName.get('update_tag')?.inputSchema.required, ['tagId', 'input']);
  assert.deepEqual(byName.get('apply_tag_plan')?.inputSchema.required, ['actions']);
  assert.deepEqual(byName.get('get_tag_closure')?.inputSchema.required, ['tagId']);
  assert.deepEqual(byName.get('validate_tags')?.inputSchema.required, ['tags']);
  assert.deepEqual(byName.get('set_extra_property_values')?.inputSchema.required, [
    'fileIds',
    'extraPropertyId',
    'value',
  ]);
  assert.deepEqual(byName.get('update_group_file_ranks')?.inputSchema.required, [
    'groupId',
    'updates',
  ]);
  assert.deepEqual(byName.get('create_saved_search')?.inputSchema.required, [
    'name',
    'rootGroup',
  ]);
  assert.equal(byName.get('list_tags')?.inputSchema.required, undefined);
  assert.equal(byName.get('get_database_info')?.inputSchema.required, undefined);

  const createProperties = byName.get('create_tag')?.inputSchema.properties as Record<
    string,
    unknown
  >;
  for (const field of [
    'id',
    'name',
    'parentId',
    'index',
    'aliases',
    'impliedTagIds',
    'color',
    'description',
    'isHidden',
    'isHeader',
    'isVisibleInherited',
  ]) {
    assert.ok(field in createProperties, `create_tag missing ${field}`);
  }

  const createExtraPropertyProperties = byName.get('create_extra_property')?.inputSchema
    .properties as Record<string, unknown>;
  assert.ok('isGroup' in createExtraPropertyProperties);
  const rankProperties = byName.get('update_group_file_ranks')?.inputSchema
    .properties as Record<string, unknown>;
  assert.ok('dryRun' in rankProperties);
  assert.deepEqual(rankProperties.collisionMode, {
    type: 'string',
    enum: ['insert', 'preserve'],
    description:
      'Decimal rank collision handling: insert dropped files before existing members or preserve explicit ranks.',
  });
  assert.deepEqual(byName.get('refresh_file_tag_counts')?.inputSchema.required, ['fileIds']);
  const listFilesProperties = byName.get('list_files')?.inputSchema.properties as Record<
    string,
    unknown
  >;
  assert.ok(
    (listFilesProperties.orderBy as { enum: string[] }).enum.includes('tagCount'),
  );
  const updatesSchema = rankProperties.updates as {
    items: { properties: Record<string, unknown>; required: string[] };
  };
  assert.deepEqual(updatesSchema.items.required, ['fileId', 'rank']);
  assert.ok('fileId' in updatesSchema.items.properties);
  assert.ok('rank' in updatesSchema.items.properties);
});
