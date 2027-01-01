import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ROOT_TAG_ID, openBackendAdapter } from '@allusion-tools/core';
import type { BackendAdapter, CoreConfig } from '@allusion-tools/core';

import {
  createAllusionFixture,
  type AllusionFixture,
} from '../../core/test/helpers/allusionFixture.ts';
import { createCoreToolDefinitions } from '../src/mcp/coreTools.ts';
import { createMcpProtocol, type McpProtocol } from '../src/mcp/protocol.ts';
import { createToolRegistry } from '../src/mcp/tools.ts';

interface ToolOutcome {
  text: string;
  isError: boolean;
  value: unknown;
}

function fixtureConfig(fixture: AllusionFixture, readOnly = false): CoreConfig {
  return {
    dbPath: fixture.dbPath,
    layout: 'explicit',
    profile: null,
    readOnly,
    dbPathSource: 'option:dbPath',
    readOnlySource: 'option:readOnly',
    configFile: null,
  };
}

function protocolFor(adapter: BackendAdapter): McpProtocol {
  return createMcpProtocol(createToolRegistry(createCoreToolDefinitions(adapter)));
}

async function callTool(
  protocol: McpProtocol,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolOutcome> {
  const response = await protocol.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.ok(response !== null && !Array.isArray(response), `no response for ${name}`);
  assert.equal(response.error, undefined, `unexpected RPC error for ${name}`);
  const result = response.result as {
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  assert.equal(result.content[0]?.type, 'text');
  const text = result.content[0]?.text ?? '';
  const isError = result.isError === true;
  let value: unknown = text;
  if (!isError) {
    value = JSON.parse(text);
  }
  return { text, isError, value };
}

async function insertLocation(
  adapter: BackendAdapter,
  id: string,
  path: string,
): Promise<void> {
  await adapter.database
    .insertInto('locationNodes')
    .values({ id, parentId: null, path })
    .execute();
  await adapter.database
    .insertInto('locations')
    .values({ nodeId: id, dateAdded: 1, idx: 0, isWatchingFiles: 1 })
    .execute();
}

async function insertFile(
  adapter: BackendAdapter,
  id: string,
  locationId: string,
  name: string,
  absolutePath: string,
): Promise<void> {
  await adapter.database
    .insertInto('files')
    .values({
      id,
      ino: `ino-${id}`,
      locationId,
      relativePath: name,
      absolutePath,
      tagSorting: 'insertion',
      dateAdded: 1,
      dateModified: 1,
      dateModifiedOs: 1,
      dateLastIndexed: 1,
      name,
      extension: 'jpg',
      size: 1,
      width: 1,
      height: 1,
      dateCreated: 1,
    })
    .execute();
}

test('read tools expose core results through MCP', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    const protocol = protocolFor(adapter);

    await adapter.createTag({
      id: 'tag-nature',
      name: 'Nature',
      description: 'Outdoors',
      aliases: ['wild'],
    });
    await insertLocation(adapter, 'loc-1', '/photos');
    await insertFile(adapter, 'file-a', 'loc-1', 'alpha.jpg', '/photos/alpha.jpg');
    await adapter.assignTagToFiles('tag-nature', ['file-a']);

    const info = await callTool(protocol, 'get_database_info');
    assert.equal(info.isError, false);
    assert.equal((info.value as { dbPath: string }).dbPath, fixture.dbPath);
    assert.equal((info.value as { exists: boolean }).exists, true);

    const schema = await callTool(protocol, 'get_database_schema', { tables: ['tags'] });
    const schemaValue = schema.value as {
      availableTables: string[];
      tables: Record<string, { columns: unknown[] }>;
    };
    assert.ok(schemaValue.availableTables.includes('tags'));
    assert.ok((schemaValue.tables.tags?.columns.length ?? 0) > 0);

    const stats = await callTool(protocol, 'get_library_stats');
    assert.equal((stats.value as { files: { total: number } }).files.total, 1);

    const tags = await callTool(protocol, 'list_tags', { ids: ['tag-nature'] });
    const tagList = tags.value as {
      total: number;
      tags: Array<{ id: string; dateAdded: string }>;
    };
    assert.equal(tagList.total, 1);
    assert.equal(tagList.tags[0]?.id, 'tag-nature');
    assert.equal(typeof tagList.tags[0]?.dateAdded, 'string');

    const tree = await callTool(protocol, 'get_tag_tree', {
      rootId: ROOT_TAG_ID,
      maxDepth: 1,
    });
    assert.equal((tree.value as { root: { id: string } }).root.id, ROOT_TAG_ID);

    const context = await callTool(protocol, 'get_tag_context', { tag: 'tag-nature' });
    const contextValue = context.value as {
      matchedCount: number;
      matches: Array<{ tag: { name: string } }>;
    };
    assert.equal(contextValue.matchedCount, 1);
    assert.equal(contextValue.matches[0]?.tag.name, 'Nature');

    const overview = await callTool(protocol, 'get_tag_overview', { maxDepth: 1 });
    assert.ok(Array.isArray((overview.value as { entries: unknown[] }).entries));

    const batch = await callTool(protocol, 'get_tags_context', {
      tags: ['tag-nature', 'missing-tag'],
    });
    const batchValue = batch.value as {
      found: unknown[];
      missing: Array<{ query: string }>;
    };
    assert.equal(batchValue.found.length, 1);
    assert.equal(batchValue.missing[0]?.query, 'missing-tag');

    const validation = await callTool(protocol, 'validate_tags', {
      tags: ['tag-nature', 'wild', 'missing-tag'],
    });
    const validationValue = validation.value as {
      totalQueries: number;
      existingCount: number;
      missingCount: number;
      results: Array<{
        query: string;
        exists: boolean;
        matches: Array<{ id: string; matchedBy: string; matchedValue: string }>;
        candidates: Array<{ id: string }>;
      }>;
    };
    assert.equal(validationValue.totalQueries, 3);
    assert.equal(validationValue.existingCount, 2);
    assert.equal(validationValue.missingCount, 1);
    assert.deepEqual(validationValue.results[1]?.matches[0], {
      id: 'tag-nature',
      name: 'Nature',
      path: ['Root', 'Nature'],
      matchedBy: 'alias',
      matchedValue: 'wild',
    });
    assert.equal(validationValue.results[2]?.exists, false);

    const closure = await callTool(protocol, 'get_tag_closure', { tagId: 'tag-nature' });
    assert.ok((closure.value as { tagIds: string[] }).tagIds.includes('tag-nature'));

    const files = await callTool(protocol, 'list_files', { fileIds: ['file-a'] });
    const fileList = files.value as {
      total: number;
      files: Array<{ id: string; tags: string[]; tagCount: number }>;
    };
    assert.equal(fileList.total, 1);
    assert.equal(fileList.files[0]?.id, 'file-a');
    assert.ok(fileList.files[0]?.tags.includes('tag-nature'));
    assert.ok(fileList.files[0]?.tags.includes('loc-1'));
    assert.equal(fileList.files[0]?.tagCount, 1);
    const sortedFiles = await callTool(protocol, 'list_files', {
      orderBy: 'tagCount',
      order: 'desc',
    });
    assert.equal((sortedFiles.value as { total: number }).total, 1);

    const criteriaFiles = await callTool(protocol, 'list_files', {
      criteria: {
        conjunction: 'and',
        children: [
          {
            key: 'tags',
            operator: 'contains',
            valueType: 'array',
            value: ['tag-nature'],
          },
        ],
      },
    });
    assert.equal((criteriaFiles.value as { total: number }).total, 1);

    const file = await callTool(protocol, 'get_file', { id: 'file-a' });
    const fileValue = file.value as {
      file: { id: string };
      tagDetails: Array<{ id: string; name: string }>;
    };
    assert.equal(fileValue.file.id, 'file-a');
    assert.deepEqual(fileValue.tagDetails, [{ id: 'tag-nature', name: 'Nature' }]);

    const locations = await callTool(protocol, 'list_locations');
    assert.equal((locations.value as unknown[]).length, 1);
    assert.deepEqual((await callTool(protocol, 'list_extra_properties')).value, []);
    assert.deepEqual((await callTool(protocol, 'list_tag_palettes')).value, []);
    assert.deepEqual((await callTool(protocol, 'list_saved_searches')).value, []);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('tag mutation tools enforce core invariants and support dry runs', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    const protocol = protocolFor(adapter);
    await insertLocation(adapter, 'loc-1', '/photos');
    await insertFile(adapter, 'file-a', 'loc-1', 'alpha.jpg', '/photos/alpha.jpg');
    await insertFile(adapter, 'file-b', 'loc-1', 'beta.jpg', '/photos/beta.jpg');

    const parent = await callTool(protocol, 'create_tag', {
      id: 'tag-parent',
      name: 'Parent',
    });
    assert.equal((parent.value as { id: string }).id, 'tag-parent');

    await callTool(protocol, 'create_tag', { id: 'tag-child', name: 'Child' });
    await callTool(protocol, 'create_tag', { id: 'tag-extra', name: 'Extra' });

    const updated = await callTool(protocol, 'update_tag', {
      tagId: 'tag-child',
      input: { description: 'Updated child', aliases: ['kid'] },
    });
    const updatedTag = updated.value as { description: string; aliases: string[] };
    assert.equal(updatedTag.description, 'Updated child');
    assert.deepEqual(updatedTag.aliases, ['kid']);

    const moved = await callTool(protocol, 'move_tag', {
      tagId: 'tag-child',
      input: { parentId: 'tag-parent', index: 0 },
    });
    assert.equal((moved.value as { id: string }).id, 'tag-child');
    const childContext = await callTool(protocol, 'get_tag_context', { tag: 'tag-child' });
    assert.equal(
      (childContext.value as { matches: Array<{ parent: { id: string } }> }).matches[0]?.parent.id,
      'tag-parent',
    );

    const assigned = await callTool(protocol, 'assign_tag_to_files', {
      tagId: 'tag-child',
      fileIds: ['file-a'],
    });
    assert.equal(assigned.value, null);
    let file = await callTool(protocol, 'get_file', { id: 'file-a' });
    assert.deepEqual(
      (file.value as { tagDetails: Array<{ id: string }> }).tagDetails.map((tag) => tag.id),
      ['tag-child'],
    );

    const removed = await callTool(protocol, 'remove_tag_from_files', {
      tagId: 'tag-child',
      fileIds: ['file-a'],
    });
    assert.equal(removed.value, null);

    const replaceDryRun = await callTool(protocol, 'set_file_tags', {
      fileIds: ['file-a'],
      tagIds: ['tag-extra'],
      options: { dryRun: true },
    });
    assert.equal((replaceDryRun.value as { dryRun: boolean }).dryRun, true);
    assert.equal((replaceDryRun.value as { applied: boolean }).applied, false);
    file = await callTool(protocol, 'get_file', { id: 'file-a' });
    assert.deepEqual((file.value as { tagDetails: unknown[] }).tagDetails, []);

    const replaced = await callTool(protocol, 'set_file_tags', {
      fileIds: ['file-a'],
      tagIds: ['tag-extra'],
    });
    assert.equal((replaced.value as { applied: boolean }).applied, true);
    file = await callTool(protocol, 'get_file', { id: 'file-a' });
    assert.deepEqual(
      (file.value as { tagDetails: Array<{ id: string }> }).tagDetails.map((tag) => tag.id),
      ['tag-extra'],
    );
    assert.equal((file.value as { file: { tagCount: number } }).file.tagCount, 1);
    const refreshedCounts = await callTool(protocol, 'refresh_file_tag_counts', {
      fileIds: ['file-a'],
    });
    assert.deepEqual(refreshedCounts.value, {
      fileIds: ['file-a'],
      updatedCount: 1,
    });

    await callTool(protocol, 'create_tag', { id: 'tag-merge', name: 'Merge Me' });
    const merged = await callTool(protocol, 'merge_tags', {
      from: 'tag-merge',
      to: 'tag-extra',
      addNameAsAlias: true,
    });
    assert.equal((merged.value as { id: string }).id, 'tag-extra');
    assert.ok((merged.value as { aliases: string[] }).aliases.includes('Merge Me'));

    const systemDelete = await callTool(protocol, 'delete_tag', { tagId: ROOT_TAG_ID });
    assert.equal(systemDelete.isError, true);
    assert.match(systemDelete.text, /system-tag/);

    const invalidPlan = await callTool(protocol, 'apply_tag_plan', {
      actions: [{ action: 'update', tag: { ref: 'missing' }, description: 'Invalid' }],
      dryRun: true,
    });
    assert.equal(invalidPlan.isError, true, 'unknown plan ref should fail');

    const validPlan = [
      { action: 'create', ref: 'parent', id: 'tag-plan-parent', name: 'Plan Parent' },
      {
        action: 'create',
        ref: 'fresh',
        id: 'tag-plan',
        name: 'Plan Created',
        parentId: { ref: 'parent' },
      },
      { action: 'update', tag: { ref: 'fresh' }, description: 'From plan' },
    ];
    const dryRun = await callTool(protocol, 'apply_tag_plan', {
      actions: validPlan,
      dryRun: true,
    });
    assert.equal((dryRun.value as { dryRun: boolean }).dryRun, true);
    assert.equal((dryRun.value as { applied: boolean }).applied, false);
    const afterDryRun = await callTool(protocol, 'list_tags', { ids: ['tag-plan'] });
    assert.equal((afterDryRun.value as { total: number }).total, 0);

    const applied = await callTool(protocol, 'apply_tag_plan', { actions: validPlan });
    assert.equal((applied.value as { applied: boolean }).applied, true);
    const planTag = await callTool(protocol, 'list_tags', { ids: ['tag-plan'] });
    const planTagValue = planTag.value as {
      tags: Array<{ description: string; parentId: string }>;
    };
    assert.equal(planTagValue.tags[0]?.description, 'From plan');
    assert.equal(planTagValue.tags[0]?.parentId, 'tag-plan-parent');

    const recounted = await callTool(protocol, 'recount_tags', { ids: ['tag-extra'] });
    assert.equal((recounted.value as { updatedCount: number }).updatedCount, 1);

    assert.equal((await callTool(protocol, 'delete_tag', { tagId: 'tag-plan' })).value, null);
    const afterDelete = await callTool(protocol, 'list_tags', { ids: ['tag-plan'] });
    assert.equal((afterDelete.value as { total: number }).total, 0);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('domain mutation tools cover properties, palettes, searches, files and locations', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    const protocol = protocolFor(adapter);
    await insertLocation(adapter, 'loc-1', '/photos');
    await insertFile(adapter, 'file-a', 'loc-1', 'alpha.jpg', '/photos/alpha.jpg');
    await insertFile(adapter, 'file-b', 'loc-1', 'beta.jpg', '/photos/beta.jpg');
    await callTool(protocol, 'create_tag', { id: 'tag-red', name: 'Red' });
    await callTool(protocol, 'create_tag', { id: 'tag-blue', name: 'Blue' });

    const property = await callTool(protocol, 'create_extra_property', {
      id: 'ep-rating',
      name: 'Rating',
      type: 'number',
    });
    assert.equal((property.value as { name: string }).name, 'Rating');
    const updatedProperty = await callTool(protocol, 'update_extra_property', {
      id: 'ep-rating',
      input: { name: 'Score' },
    });
    assert.equal((updatedProperty.value as { name: string }).name, 'Score');

    const dryRunValue = await callTool(protocol, 'set_extra_property_values', {
      fileIds: ['file-a'],
      extraPropertyId: 'ep-rating',
      value: 5,
      dryRun: true,
    });
    assert.equal((dryRunValue.value as { dryRun: boolean }).dryRun, true);
    assert.equal((dryRunValue.value as { applied: boolean }).applied, false);
    const appliedValue = await callTool(protocol, 'set_extra_property_values', {
      fileIds: ['file-a', 'file-b'],
      extraPropertyId: 'ep-rating',
      value: 5,
    });
    assert.equal((appliedValue.value as { changed: number }).changed, 2);
    const wrongType = await callTool(protocol, 'set_extra_property_values', {
      fileIds: ['file-a'],
      extraPropertyId: 'ep-rating',
      value: 'not-a-number',
    });
    assert.equal(wrongType.isError, true);
    const fileWithValue = await callTool(protocol, 'get_file', { id: 'file-a' });
    const extraDetails = (
      fileWithValue.value as {
        extraPropertyDetails: Array<{ id: string; name: string; value: number }>;
      }
    ).extraPropertyDetails;
    assert.deepEqual(extraDetails, [
      { id: 'ep-rating', name: 'Score', type: 'number', value: 5 },
    ]);
    assert.equal(
      (await callTool(protocol, 'delete_extra_properties', { ids: ['ep-rating'] })).value,
      null,
    );
    assert.deepEqual((await callTool(protocol, 'list_extra_properties')).value, []);

    const group = await callTool(protocol, 'create_extra_property', {
      id: 'ep-group',
      name: 'Group Order',
      type: 'number',
      isGroup: true,
    });
    assert.equal((group.value as { isGroup: boolean }).isGroup, true);
    const dryRunRanks = await callTool(protocol, 'update_group_file_ranks', {
      groupId: 'ep-group',
      updates: [{ fileId: 'file-a', rank: 3 }],
      dryRun: true,
    });
    assert.equal((dryRunRanks.value as { applied: boolean }).applied, false);
    const invalidCollision = await callTool(protocol, 'update_group_file_ranks', {
      groupId: 'ep-group',
      updates: [{ fileId: 'file-a', rank: 3 }],
      collisionMode: 'invalid',
    });
    assert.equal(invalidCollision.isError, true);
    const appliedRanks = await callTool(protocol, 'update_group_file_ranks', {
      groupId: 'ep-group',
      updates: [{ fileId: 'file-a', rank: 3 }, { fileId: 'file-b', rank: 1.5 }],
      collisionMode: 'insert',
    });
    assert.deepEqual(appliedRanks.value, {
      dryRun: false,
      applied: true,
      updateCount: 2,
    });
    const fileWithGroupRank = await callTool(protocol, 'get_file', { id: 'file-a' });
    assert.deepEqual(
      (
        fileWithGroupRank.value as {
          extraPropertyDetails: Array<{ id: string; value: number }>;
        }
      ).extraPropertyDetails,
      [{ id: 'ep-group', name: 'Group Order', type: 'number', value: 3 }],
    );
    assert.equal(
      (await callTool(protocol, 'update_group_file_ranks', {
        groupId: 'ep-group',
        updates: [{ fileId: 'file-a', rank: null }],
      })).isError,
      false,
    );

    const palette = await callTool(protocol, 'create_tag_palette', {
      id: 'palette-1',
      name: 'Palette',
      tags: ['tag-red', 'tag-blue', 'tag-red'],
    });
    assert.deepEqual((palette.value as { tags: string[] }).tags, [
      'tag-red',
      'tag-blue',
      'tag-red',
    ]);
    const updatedPalette = await callTool(protocol, 'update_tag_palette', {
      id: 'palette-1',
      input: { name: 'Palette 2', tags: ['tag-blue'] },
    });
    assert.equal((updatedPalette.value as { name: string }).name, 'Palette 2');
    assert.deepEqual((await callTool(protocol, 'list_tag_palettes')).value, [
      updatedPalette.value,
    ]);
    assert.equal(
      (await callTool(protocol, 'delete_tag_palettes', { ids: ['palette-1'] })).value,
      null,
    );

    const search = await callTool(protocol, 'create_saved_search', {
      id: 'search-1',
      name: 'JPEGs',
      rootGroup: {
        id: 'group-root',
        name: 'Root',
        conjunction: 'and',
        children: [
          {
            id: 'criteria-ext',
            key: 'extension',
            valueType: 'string',
            operator: 'equals',
            value: 'jpg',
          },
        ],
      },
    });
    assert.equal((search.value as { id: string }).id, 'search-1');
    const updatedSearch = await callTool(protocol, 'update_saved_search', {
      id: 'search-1',
      input: { name: 'Photos' },
    });
    assert.equal((updatedSearch.value as { name: string }).name, 'Photos');
    assert.equal((await callTool(protocol, 'list_saved_searches')).value instanceof Array, true);
    assert.equal(
      (await callTool(protocol, 'delete_saved_searches', { ids: ['search-1'] })).value,
      null,
    );

    const updatedFile = await callTool(protocol, 'update_file', {
      fileId: 'file-a',
      input: { tagSorting: 'hierarchy' },
    });
    assert.equal((updatedFile.value as { tagSorting: string }).tagSorting, 'hierarchy');

    const deletePreview = await callTool(protocol, 'delete_files', {
      fileIds: ['file-b'],
      options: { dryRun: true },
    });
    assert.equal((deletePreview.value as { dryRun: boolean }).dryRun, true);
    assert.equal((deletePreview.value as { applied: boolean }).applied, false);
    const afterPreview = await callTool(protocol, 'list_files', { fileIds: ['file-b'] });
    assert.equal((afterPreview.value as { total: number }).total, 1);
    const deleted = await callTool(protocol, 'delete_files', { fileIds: ['file-b'] });
    assert.deepEqual((deleted.value as { deletedFileIds: string[] }).deletedFileIds, ['file-b']);

    assert.equal(
      (await callTool(protocol, 'set_location_tags', {
        nodeId: 'loc-1',
        tagIds: ['tag-red'],
      })).value,
      null,
    );
    const locations = await callTool(protocol, 'list_locations');
    assert.deepEqual((locations.value as Array<{ tags: string[] }>)[0]?.tags, ['tag-red']);

    const optimized = await callTool(protocol, 'optimize_database', {});
    assert.deepEqual(optimized.value, { optimized: true, vacuumed: false });
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('read-only and legacy adapters refuse mutations through MCP', async () => {
  const readOnlyFixture = createAllusionFixture();
  let readOnlyAdapter: BackendAdapter | undefined;
  try {
    readOnlyAdapter = await openBackendAdapter(fixtureConfig(readOnlyFixture, true));
    const protocol = protocolFor(readOnlyAdapter);
    assert.equal(
      (await callTool(protocol, 'get_database_info')).isError,
      false,
    );
    const blocked = await callTool(protocol, 'create_tag', { name: 'Blocked' });
    assert.equal(blocked.isError, true);
    assert.match(blocked.text, /read-only|refused/i);
  } finally {
    await readOnlyAdapter?.close();
    readOnlyFixture.cleanup();
  }

  const legacyFixture = createAllusionFixture({ writeGrant: false });
  let legacyAdapter: BackendAdapter | undefined;
  try {
    legacyAdapter = await openBackendAdapter(fixtureConfig(legacyFixture));
    const protocol = protocolFor(legacyAdapter);
    const blocked = await callTool(protocol, 'create_tag', { name: 'Legacy Blocked' });
    assert.equal(blocked.isError, true);
    assert.match(blocked.text, /legacy-database|refused/i);
  } finally {
    await legacyAdapter?.close();
    legacyFixture.cleanup();
  }
});
