import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openBackendAdapter } from '../src/index.ts';
import type { BackendAdapter, CoreConfig } from '../src/index.ts';
import { ROOT_TAG_ID, ROOT_LOCATIONS_TAG_ID } from '../src/vendor/allusion/api/tag.ts';
import { createAllusionFixture, type AllusionFixture } from './helpers/allusionFixture.ts';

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
  extension: string,
  size: number,
  dateAdded: number,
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
      dateAdded,
      dateModified: dateAdded + 1000,
      dateModifiedOs: dateAdded + 2000,
      dateLastIndexed: dateAdded + 3000,
      name,
      extension: extension as never,
      size,
      width: 10,
      height: 20,
      dateCreated: dateAdded - 1000,
    })
    .execute();
}

async function setupFiles(adapter: BackendAdapter): Promise<void> {
  await adapter.createTag({
    id: 'loc-photos',
    name: 'Photos Location',
    parentId: ROOT_LOCATIONS_TAG_ID,
  });
  await adapter.createTag({ id: 'tag-blue', name: 'Blue' });
  await adapter.createTag({ id: 'tag-red', name: 'Red' });
  await insertLocation(adapter, 'loc-photos', '/photos');
  await insertLocation(adapter, 'loc-other', '/other');
  await insertFile(
    adapter,
    'file-a',
    'loc-photos',
    'alpha.jpg',
    '/photos/alpha.jpg',
    'jpg',
    300,
    1000,
  );
  await insertFile(
    adapter,
    'file-b',
    'loc-photos',
    'beta.png',
    '/photos/beta.png',
    'png',
    100,
    2000,
  );
  await insertFile(
    adapter,
    'file-c',
    'loc-other',
    'gamma.jpg',
    '/other/gamma.jpg',
    'jpg',
    10,
    3000,
  );
  await adapter.database
    .insertInto('fileTags')
    .values([
      { fileId: 'file-a', tagId: 'tag-blue' },
      { fileId: 'file-a', tagId: 'tag-red' },
      { fileId: 'file-b', tagId: 'tag-red' },
    ])
    .execute();
  await adapter.database
    .insertInto('extraProperties')
    .values([
      { id: 'ep-camera', type: 'text', name: 'Camera', dateAdded: 1 },
      { id: 'ep-rating', type: 'number', name: 'Rating', dateAdded: 1 },
    ])
    .execute();
  await adapter.database
    .insertInto('epValues')
    .values([
      {
        fileId: 'file-a',
        epId: 'ep-camera',
        textValue: 'Canon',
        numberValue: null,
      },
      {
        fileId: 'file-a',
        epId: 'ep-rating',
        textValue: null,
        numberValue: 5,
      },
      {
        fileId: 'file-b',
        epId: 'ep-rating',
        textValue: null,
        numberValue: 3,
      },
    ])
    .execute();
  await adapter.database
    .updateTable('files')
    .set({ tagCount: 2 })
    .where('id', '=', 'file-a')
    .execute();
  await adapter.database
    .updateTable('files')
    .set({ tagCount: 1 })
    .where('id', '=', 'file-b')
    .execute();
}

test('reads database info, schema, stats and runs guarded maintenance', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });
    await setupFiles(adapter);
    notifications = 0;

    const info = await adapter.getDatabaseInfo();
    assert.equal(info.dbPath, fixture.dbPath);
    assert.equal(info.exists, true);
    assert.ok(info.sizeBytes > 0);
    assert.equal(typeof info.sqliteVersion, 'string');
    assert.equal(info.foreignKeysEnabled, true);
    assert.equal(info.journalMode, 'wal');
    assert.equal(info.pageSize, 4096);
    assert.deepEqual(
      info.migrations.map((migration) => migration.name),
      [
        '000_initial',
        '001_migrateJSON',
        '002_files_add_generated_directory_path',
        '003_tag_palettes',
        '004_write_grant',
        '005_extra_property_groups',
        '006_ep_values_cleanup_and_file_tag_count',
      ],
    );
    assert.equal(info.tableCounts.files, 3);
    assert.equal(info.tableCounts.tags, 5);
    assert.equal(info.tableCounts.extra_properties, 2);
    assert.ok(info.tables.includes('files'));

    const schema = await adapter.getDatabaseSchema();
    assert.ok(schema.availableTables.includes('files'));
    assert.ok(schema.tables.files);
    const filesTable = schema.tables.files;
    assert.ok(filesTable);
    assert.match(filesTable.ddl ?? '', /CREATE TABLE files/i);
    const directoryColumn = filesTable.columns.find(
      (column) => column.name === 'directory_path',
    );
    assert.equal(directoryColumn?.generated, true);
    assert.ok(
      filesTable.foreignKeys.some(
        (foreignKey) => foreignKey.from === 'location_id' && foreignKey.table === 'locations',
      ),
    );
    assert.ok(
      filesTable.indexes.some((index) => index.name === 'idx_files_directory_path'),
    );
    const filteredSchema = await adapter.getDatabaseSchema({ tables: ['tags'] });
    assert.deepEqual(Object.keys(filteredSchema.tables), ['tags']);
    await assert.rejects(
      adapter.getDatabaseSchema({ tables: ['missing_table'] }),
      /read: table-not-found/,
    );

    const stats = await adapter.getLibraryStats();
    assert.equal(stats.counts.files, 3);
    assert.equal(stats.files.total, 3);
    assert.equal(stats.files.untagged, 1);
    assert.deepEqual(stats.files.byExtension, [
      { extension: 'jpg', count: 2 },
      { extension: 'png', count: 1 },
    ]);
    assert.deepEqual(stats.files.largestFiles[0], {
      id: 'file-a',
      name: 'alpha.jpg',
      size: 300,
    });
    assert.equal(stats.tags.total, 5);
    assert.equal(stats.tags.topByExplicitFiles[0]?.id, 'tag-red');
    assert.equal(stats.tags.topByExplicitFiles[0]?.explicitFileCount, 2);
    assert.equal(Object.values(stats.orphans).every((count) => count === 0), true);
    assert.equal(notifications, 0);

    const optimized = await adapter.optimizeDatabase();
    assert.deepEqual(optimized, { optimized: true, vacuumed: false });
    assert.equal(notifications, 1);
    const vacuumed = await adapter.optimizeDatabase({ vacuum: true });
    assert.deepEqual(vacuumed, { optimized: true, vacuumed: true });
    assert.equal(notifications, 2);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('lists and reads files with selector filters, details and mutations', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });
    await setupFiles(adapter);
    notifications = 0;

    const defaultList = await adapter.listFiles();
    assert.equal(defaultList.total, 3);
    assert.equal(defaultList.returned, 3);
    assert.equal(defaultList.limit, 50);
    assert.equal(defaultList.offset, 0);
    assert.deepEqual(
      defaultList.files.map((file) => file.id),
      ['file-c', 'file-a', 'file-b'],
    );
    const fileA = defaultList.files.find((file) => file.id === 'file-a');
    assert.deepEqual(fileA?.tags, ['loc-photos', 'tag-blue', 'tag-red']);
    assert.equal(fileA?.tagCount, 2);
    assert.equal(defaultList.files.find((file) => file.id === 'file-b')?.tagCount, 1);
    assert.equal(defaultList.files.find((file) => file.id === 'file-c')?.tagCount, 0);
    assert.deepEqual(fileA?.extraProperties, { 'ep-camera': 'Canon', 'ep-rating': 5 });

    const byIds = await adapter.listFiles({ fileIds: ['file-b', 'file-a'] });
    assert.deepEqual(byIds.files.map((file) => file.id), ['file-a', 'file-b']);
    const emptyIds = await adapter.listFiles({ fileIds: [] });
    assert.equal(emptyIds.total, 0);
    assert.deepEqual(emptyIds.files, []);
    assert.deepEqual(
      (await adapter.listFiles({ nameContains: 'ALPHA' })).files.map((file) => file.id),
      ['file-a'],
    );
    assert.deepEqual(
      (await adapter.listFiles({ pathContains: '/photos' })).files.map((file) => file.id),
      ['file-a', 'file-b'],
    );
    assert.deepEqual(
      (await adapter.listFiles({ extension: 'PNG' })).files.map((file) => file.id),
      ['file-b'],
    );
    assert.deepEqual(
      (await adapter.listFiles({ locationId: 'loc-other' })).files.map((file) => file.id),
      ['file-c'],
    );
    assert.deepEqual(
      (await adapter.listFiles({ directoryPath: '/photos' })).files.map((file) => file.id),
      ['file-a', 'file-b'],
    );
    assert.deepEqual(
      (await adapter.listFiles({ untagged: true })).files.map((file) => file.id),
      ['file-c'],
    );
    assert.deepEqual(
      (await adapter.listFiles({ tagIds: ['tag-blue'] })).files.map((file) => file.id),
      ['file-a'],
    );
    assert.deepEqual(
      (await adapter.listFiles({ tagIds: ['loc-photos'] })).files.map((file) => file.id),
      ['file-a', 'file-b'],
    );
    assert.deepEqual(
      (
        await adapter.listFiles({
          tagIds: ['tag-blue', 'tag-red'],
          tagMode: 'all',
        })
      ).files.map((file) => file.id),
      ['file-a'],
    );
    assert.deepEqual(
      (
        await adapter.listFiles({
          tagIds: ['tag-blue', 'tag-red'],
          tagMode: 'any',
        })
      ).files.map((file) => file.id),
      ['file-a', 'file-b'],
    );
    const criteriaList = await adapter.listFiles({
      criteria: {
        conjunction: 'and',
        children: [
          { key: 'name', operator: 'contains', value: 'alpha', valueType: 'string' },
        ],
      },
    });
    assert.deepEqual(criteriaList.files.map((file) => file.id), ['file-a']);
    const numberCriteria = await adapter.listFiles({
      criteria: {
        conjunction: 'and',
        children: [
          { key: 'size', operator: 'greaterThan', value: 200, valueType: 'number' },
          {
            key: 'extraProperties',
            operator: 'existsInFile',
            value: ['ep-camera', null],
            valueType: 'indexSignature',
          },
        ],
      },
    });
    assert.deepEqual(numberCriteria.files.map((file) => file.id), ['file-a']);
    const tagCriteria = await adapter.listFiles({
      criteria: {
        conjunction: 'and',
        children: [
          {
            key: 'tags',
            operator: 'containsRecursively',
            value: ['tag-blue'],
            valueType: 'array',
          },
        ],
      },
    });
    assert.deepEqual(tagCriteria.files.map((file) => file.id), ['file-a']);

    const paged = await adapter.listFiles({ limit: 1, offset: 1 });
    assert.equal(paged.total, 3);
    assert.equal(paged.returned, 1);
    assert.equal(paged.offset, 1);
    assert.deepEqual(paged.files.map((file) => file.id), ['file-a']);
    const ordered = await adapter.listFiles({ orderBy: 'size', order: 'desc' });
    assert.deepEqual(ordered.files.map((file) => file.id), ['file-a', 'file-b', 'file-c']);
    const byTagCount = await adapter.listFiles({ orderBy: 'tagCount', order: 'desc' });
    assert.deepEqual(byTagCount.files.map((file) => file.id), ['file-a', 'file-b', 'file-c']);
    const tagCountCriteria = await adapter.listFiles({
      criteria: {
        conjunction: 'and',
        children: [
          { key: 'tagCount', operator: 'greaterThanOrEquals', value: 1, valueType: 'number' },
        ],
      },
    });
    assert.deepEqual(tagCountCriteria.files.map((file) => file.id), ['file-a', 'file-b']);
    const noExtra = await adapter.listFiles({
      fileIds: ['file-a'],
      includeExtraProperties: false,
    });
    assert.equal('extraProperties' in (noExtra.files[0] as object), false);
    await assert.rejects(
      adapter.listFiles({ orderBy: 'notAField' as never }),
      /read: invalid-input/,
    );

    const details = await adapter.getFile({ id: 'file-a' });
    assert.equal(details.file.id, 'file-a');
    assert.deepEqual(details.tagDetails, [
      { id: 'tag-blue', name: 'Blue' },
      { id: 'tag-red', name: 'Red' },
    ]);
    assert.deepEqual(details.virtualLocationTags, [
      { id: 'loc-photos', path: '/photos' },
    ]);
    assert.deepEqual(details.extraPropertyDetails, [
      { id: 'ep-camera', name: 'Camera', type: 'text', value: 'Canon' },
      { id: 'ep-rating', name: 'Rating', type: 'number', value: 5 },
    ]);
    const byPath = await adapter.getFile({ absolutePath: '/photos/beta.png' });
    assert.equal(byPath.file.id, 'file-b');
    await assert.rejects(adapter.getFile({ id: 'missing-file' }), /read: file-not-found/);
    await assert.rejects(adapter.getFile({}), /read: invalid-input/);
    assert.equal(notifications, 0);

    const updated = await adapter.updateFile('file-a', { tagSorting: 'hierarchy' });
    assert.equal(updated.id, 'file-a');
    assert.equal(updated.tagSorting, 'hierarchy');
    assert.equal(notifications, 1);
    await assert.rejects(
      adapter.updateFile('file-a', { tagSorting: 'invalid' as never }),
      /write: invalid-input/,
    );
    await assert.rejects(
      adapter.updateFile('missing-file', { tagSorting: 'hierarchy' }),
      /write: file-not-found/,
    );
    assert.equal(notifications, 1);

    const drySet = await adapter.setFileTags(['file-a', 'file-b'], ['tag-blue'], {
      dryRun: true,
    });
    assert.equal(drySet.dryRun, true);
    assert.equal(drySet.applied, false);
    assert.equal(drySet.cleared, 3);
    assert.equal(drySet.added, 2);
    assert.deepEqual(drySet.dirtyTagIds.sort(), ['tag-blue', 'tag-red']);
    assert.equal(notifications, 1);
    const beforeApply = await adapter.database
      .selectFrom('fileTags')
      .select(['fileId', 'tagId'])
      .orderBy('fileId')
      .orderBy('tagId')
      .execute();
    assert.deepEqual(beforeApply, [
      { fileId: 'file-a', tagId: 'tag-blue' },
      { fileId: 'file-a', tagId: 'tag-red' },
      { fileId: 'file-b', tagId: 'tag-red' },
    ]);

    const appliedSet = await adapter.setFileTags(['file-a', 'file-b'], ['tag-blue']);
    assert.equal(appliedSet.applied, true);
    assert.equal(appliedSet.dryRun, false);
    assert.equal(notifications, 2);
    const afterApply = await adapter.database
      .selectFrom('fileTags')
      .select(['fileId', 'tagId'])
      .orderBy('fileId')
      .execute();
    assert.deepEqual(afterApply, [
      { fileId: 'file-a', tagId: 'tag-blue' },
      { fileId: 'file-b', tagId: 'tag-blue' },
    ]);
    const countsAfterApply = await adapter.database
      .selectFrom('files')
      .select(['id', 'tagCount'])
      .orderBy('id')
      .execute();
    assert.deepEqual(countsAfterApply, [
      { id: 'file-a', tagCount: 1 },
      { id: 'file-b', tagCount: 1 },
      { id: 'file-c', tagCount: 0 },
    ]);
    await assert.rejects(
      adapter.setFileTags(['file-a'], [ROOT_TAG_ID]),
      /write: system-tag/,
    );
    await assert.rejects(
      adapter.setFileTags(['file-a'], ['missing-tag']),
      /write: tag-not-found/,
    );
    await assert.rejects(adapter.setFileTags([], ['tag-blue']), /write: invalid-input/);
    assert.equal(notifications, 2);

    const dryDelete = await adapter.deleteFiles(['file-c'], { dryRun: true });
    assert.equal(dryDelete.dryRun, true);
    assert.equal(dryDelete.applied, false);
    assert.equal(dryDelete.deletedFileIds.length, 1);
    assert.equal(
      (await adapter.listFiles({ fileIds: ['file-c'] })).total,
      1,
    );
    assert.equal(notifications, 2);
    const deleted = await adapter.deleteFiles(['file-a']);
    assert.equal(deleted.applied, true);
    assert.deepEqual(deleted.dirtyTagIds, ['tag-blue']);
    assert.equal(notifications, 3);
    await assert.rejects(adapter.getFile({ id: 'file-a' }), /read: file-not-found/);
    const remainingEpValues = await adapter.database
      .selectFrom('epValues')
      .select('epId')
      .execute();
    assert.equal(
      remainingEpValues.some((row) => row.epId === 'ep-camera'),
      false,
    );
    await assert.rejects(adapter.deleteFiles([]), /write: invalid-input/);
    await assert.rejects(adapter.deleteFiles(['missing-file']), /write: file-not-found/);
    assert.equal(notifications, 3);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('manages extra-property definitions and typed values on explicit files', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });
    await setupFiles(adapter);
    notifications = 0;

    const created = await adapter.createExtraProperty({
      id: 'ep-created',
      name: '  Created  ',
      type: 'text',
    });
    assert.equal(created.id, 'ep-created');
    assert.equal(created.name, 'Created');
    assert.equal(created.type, 'text');
    assert.ok(created.dateAdded instanceof Date);
    assert.equal(notifications, 1);
    const auto = await adapter.createExtraProperty({ name: 'Auto', type: 'number' });
    assert.ok(auto.id.length > 0);
    assert.equal(notifications, 2);
    await assert.rejects(
      adapter.createExtraProperty({ id: 'ep-created', name: 'Dup', type: 'text' }),
      /write: extra-property-exists/,
    );
    await assert.rejects(
      adapter.createExtraProperty({ name: 'Bad', type: 'date' as never }),
      /write: invalid-input/,
    );
    assert.equal(notifications, 2);

    const updated = await adapter.updateExtraProperty('ep-created', {
      name: 'Updated Name',
    });
    assert.equal(updated.name, 'Updated Name');
    assert.equal(updated.type, 'text');
    assert.equal(updated.dateAdded.getTime(), created.dateAdded.getTime());
    assert.equal(notifications, 3);
    const changedType = await adapter.updateExtraProperty('ep-created', {
      type: 'number',
    });
    assert.equal(changedType.type, 'number');
    await assert.rejects(
      adapter.updateExtraProperty('ep-created', { name: ' ' }),
      /write: invalid-input/,
    );
    await assert.rejects(
      adapter.updateExtraProperty('missing-ep', { name: 'Nope' }),
      /write: extra-property-not-found/,
    );
    assert.equal(notifications, 4);

    const setValue = await adapter.setExtraPropertyValues({
      fileIds: ['file-a', 'file-b'],
      extraPropertyId: 'ep-camera',
      value: 'Nikon',
    });
    assert.equal(setValue.applied, true);
    assert.equal(setValue.dryRun, false);
    assert.equal(setValue.changed, 2);
    assert.equal(notifications, 5);
    assert.equal(
      (await adapter.getFile({ id: 'file-a' })).extraPropertyDetails.find(
        (property) => property.id === 'ep-camera',
      )?.value,
      'Nikon',
    );
    await assert.rejects(
      adapter.updateExtraProperty('ep-camera', { type: 'number' }),
      /write: extra-property-type-in-use/,
    );
    await assert.rejects(
      adapter.setExtraPropertyValues({
        fileIds: ['file-a'],
        extraPropertyId: 'ep-camera',
        value: 12,
      }),
      /write: invalid-input/,
    );
    await assert.rejects(
      adapter.setExtraPropertyValues({
        fileIds: ['missing-file'],
        extraPropertyId: 'ep-camera',
        value: 'Canon',
      }),
      /write: file-not-found/,
    );
    await assert.rejects(
      adapter.setExtraPropertyValues({
        fileIds: ['file-a'],
        extraPropertyId: 'missing-ep',
        value: 'Canon',
      }),
      /write: extra-property-not-found/,
    );
    assert.equal(notifications, 5);

    const dryClear = await adapter.setExtraPropertyValues({
      fileIds: ['file-a'],
      extraPropertyId: 'ep-camera',
      value: null,
      dryRun: true,
    });
    assert.equal(dryClear.dryRun, true);
    assert.equal(dryClear.applied, false);
    assert.equal(dryClear.changed, 1);
    assert.equal(
      (await adapter.getFile({ id: 'file-a' })).extraPropertyDetails.find(
        (property) => property.id === 'ep-camera',
      )?.value,
      'Nikon',
    );
    assert.equal(notifications, 5);
    const cleared = await adapter.setExtraPropertyValues({
      fileIds: ['file-a'],
      extraPropertyId: 'ep-camera',
      value: null,
    });
    assert.equal(cleared.changed, 1);
    assert.equal(notifications, 6);
    assert.equal(
      (await adapter.getFile({ id: 'file-a' })).extraPropertyDetails.find(
        (property) => property.id === 'ep-camera',
      ),
      undefined,
    );

    await adapter.deleteExtraProperties(['ep-created']);
    assert.equal(notifications, 7);
    assert.equal(
      (await adapter.readExtraProperties()).some((property) => property.id === 'ep-created'),
      false,
    );
    await assert.rejects(
      adapter.deleteExtraProperties(['ep-created']),
      /write: extra-property-not-found/,
    );
    await assert.rejects(adapter.deleteExtraProperties([]), /write: invalid-input/);
    assert.equal(notifications, 7);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('updates numeric file-group ranks atomically with dry-run and removal', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });
    await setupFiles(adapter);
    notifications = 0;

    const group = await adapter.createExtraProperty({
      id: 'ep-group',
      name: 'Group',
      type: 'number',
      isGroup: true,
    });
    assert.equal(group.isGroup, true);
    const textProperty = await adapter.createExtraProperty({
      id: 'ep-text-group',
      name: 'Text Group',
      type: 'text',
      isGroup: true,
    });
    assert.equal(textProperty.isGroup, false);
    assert.equal(notifications, 2);
    const disabledGroup = await adapter.updateExtraProperty(group.id, { isGroup: false });
    assert.equal(disabledGroup.isGroup, false);
    const enabledGroup = await adapter.updateExtraProperty(group.id, { isGroup: true });
    assert.equal(enabledGroup.isGroup, true);
    assert.equal(notifications, 4);

    await assert.rejects(
      adapter.updateGroupFileRanks({
        groupId: 'ep-text-group',
        updates: [{ fileId: 'file-a', rank: 1 }],
      }),
      /write: extra-property-not-group/,
    );
    await assert.rejects(
      adapter.updateGroupFileRanks({
        groupId: group.id,
        updates: [
          { fileId: 'file-a', rank: 1 },
          { fileId: 'file-a', rank: 2 },
        ],
      }),
      /write: invalid-input/,
    );
    await assert.rejects(
      adapter.updateGroupFileRanks({
        groupId: group.id,
        updates: [{ fileId: 'file-a', rank: Number.POSITIVE_INFINITY }],
      }),
      /write: invalid-input/,
    );
    await assert.rejects(
      adapter.updateGroupFileRanks({
        groupId: group.id,
        updates: [{ fileId: 'file-a', rank: 1 }],
        collisionMode: 'invalid' as never,
      }),
      /write: invalid-input/,
    );
    assert.equal(notifications, 4);

    const initial = await adapter.updateGroupFileRanks({
      groupId: group.id,
      updates: [
        { fileId: 'file-a', rank: 2 },
        { fileId: 'file-b', rank: 2 },
      ],
    });
    assert.deepEqual(initial, { dryRun: false, applied: true, updateCount: 2 });
    const firstRanks = await adapter.database
      .selectFrom('epValues')
      .select(['fileId', 'numberValue'])
      .where('epId', '=', group.id)
      .orderBy('numberValue')
      .execute();
    assert.deepEqual(firstRanks, [
      { fileId: 'file-a', numberValue: 1 },
      { fileId: 'file-b', numberValue: 2 },
    ]);
    assert.equal(notifications, 5);

    const zeroRank = await adapter.updateGroupFileRanks({
      groupId: group.id,
      updates: [{ fileId: 'file-a', rank: 0 }],
      dryRun: true,
    });
    assert.deepEqual(zeroRank, { dryRun: true, applied: false, updateCount: 1 });

    const dryRun = await adapter.updateGroupFileRanks({
      groupId: group.id,
      updates: [{ fileId: 'file-a', rank: 7 }],
      dryRun: true,
    });
    assert.deepEqual(dryRun, { dryRun: true, applied: false, updateCount: 1 });
    assert.deepEqual(
      await adapter.database
        .selectFrom('epValues')
        .select(['fileId', 'numberValue'])
        .where('epId', '=', group.id)
        .orderBy('numberValue')
        .execute(),
      firstRanks,
    );
    assert.equal(notifications, 5);

    await adapter.updateGroupFileRanks({
      groupId: group.id,
      updates: [{ fileId: 'file-a', rank: null }],
    });
    const remaining = await adapter.database
      .selectFrom('epValues')
      .select(['fileId', 'numberValue'])
      .where('epId', '=', group.id)
      .execute();
    assert.deepEqual(remaining, [{ fileId: 'file-b', numberValue: 1 }]);
    assert.equal(notifications, 6);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('recomputes persisted file tag counts for explicit files', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });
    await setupFiles(adapter);
    notifications = 0;

    await adapter.database
      .insertInto('fileTags')
      .values({ fileId: 'file-c', tagId: 'tag-blue' })
      .execute();
    const refreshed = await adapter.refreshFileTagCounts(['file-c']);
    assert.deepEqual(refreshed, { fileIds: ['file-c'], updatedCount: 1 });
    assert.equal(notifications, 1);
    assert.equal(
      (await adapter.listFiles({ fileIds: ['file-c'] })).files[0]?.tagCount,
      1,
    );
    await assert.rejects(
      adapter.refreshFileTagCounts(['missing-file']),
      /write: file-not-found/,
    );
    assert.equal(notifications, 1);
    await assert.rejects(
      adapter.refreshFileTagCounts(['']),
      /write: invalid-input/,
    );
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('resolves decimal file-group rank collisions with collisionMode', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    await setupFiles(adapter);
    await adapter.createExtraProperty({
      id: 'ep-decimal-group',
      name: 'Decimal Group',
      type: 'number',
      isGroup: true,
    });
    await adapter.updateGroupFileRanks({
      groupId: 'ep-decimal-group',
      updates: [
        { fileId: 'file-a', rank: 0.5 },
        { fileId: 'file-b', rank: 2.5 },
      ],
    });
    await adapter.updateGroupFileRanks({
      groupId: 'ep-decimal-group',
      updates: [{ fileId: 'file-c', rank: 2.5 }],
      collisionMode: 'preserve',
    });
    const preserved = await adapter.database
      .selectFrom('epValues')
      .select(['fileId', 'numberValue'])
      .where('epId', '=', 'ep-decimal-group')
      .orderBy('fileId')
      .execute();
    assert.deepEqual(preserved, [
      { fileId: 'file-a', numberValue: 0.5 },
      { fileId: 'file-b', numberValue: 3 },
      { fileId: 'file-c', numberValue: 2.5 },
    ]);

    await adapter.updateGroupFileRanks({
      groupId: 'ep-decimal-group',
      updates: [
        { fileId: 'file-b', rank: null },
        { fileId: 'file-c', rank: null },
      ],
    });
    await adapter.updateGroupFileRanks({
      groupId: 'ep-decimal-group',
      updates: [{ fileId: 'file-b', rank: 2.5 }],
    });
    await adapter.updateGroupFileRanks({
      groupId: 'ep-decimal-group',
      updates: [{ fileId: 'file-c', rank: 2.5 }],
      collisionMode: 'insert',
    });
    const inserted = await adapter.database
      .selectFrom('epValues')
      .select(['fileId', 'numberValue'])
      .where('epId', '=', 'ep-decimal-group')
      .orderBy('fileId')
      .execute();
    assert.deepEqual(inserted, [
      { fileId: 'file-a', numberValue: 0.5 },
      { fileId: 'file-b', numberValue: 2.5 },
      { fileId: 'file-c', numberValue: 1.5 },
    ]);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('manages tag palettes with ordered duplicate tag items', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });
    await adapter.createTag({ id: 'tag-a', name: 'A' });
    await adapter.createTag({ id: 'tag-b', name: 'B' });
    notifications = 0;

    const palette = await adapter.createTagPalette({
      id: 'palette-1',
      name: '  Favorites ',
      index: 2,
      tags: ['tag-a', 'tag-a', 'tag-b'],
    });
    assert.deepEqual(palette, {
      id: 'palette-1',
      name: 'Favorites',
      index: 2,
      tags: ['tag-a', 'tag-a', 'tag-b'],
    });
    assert.equal(notifications, 1);
    await assert.rejects(
      adapter.createTagPalette({ id: 'palette-1', name: 'Dup' }),
      /write: tag-palette-exists/,
    );
    await assert.rejects(
      adapter.createTagPalette({ name: 'Bad', tags: ['missing-tag'] }),
      /write: tag-not-found/,
    );
    await assert.rejects(
      adapter.createTagPalette({ name: 'Bad', index: 1.5 }),
      /write: invalid-input/,
    );
    assert.equal(notifications, 1);

    const updated = await adapter.updateTagPalette('palette-1', {
      name: 'New Name',
      tags: ['tag-b'],
    });
    assert.deepEqual(updated, {
      id: 'palette-1',
      name: 'New Name',
      index: 2,
      tags: ['tag-b'],
    });
    assert.equal(notifications, 2);
    const renamed = await adapter.updateTagPalette('palette-1', { index: 0 });
    assert.deepEqual(renamed.tags, ['tag-b']);
    assert.equal(renamed.index, 0);
    assert.equal(notifications, 3);
    await assert.rejects(
      adapter.updateTagPalette('missing-palette', { name: 'Nope' }),
      /write: tag-palette-not-found/,
    );
    assert.deepEqual(
      (await adapter.readTagPalettes()).map((entry) => entry.id),
      ['palette-1'],
    );

    await adapter.deleteTagPalettes(['palette-1']);
    assert.equal(notifications, 4);
    assert.deepEqual(await adapter.readTagPalettes(), []);
    const items = await adapter.database.selectFrom('tagPaletteItems').selectAll().execute();
    assert.deepEqual(items, []);
    await assert.rejects(
      adapter.deleteTagPalettes(['palette-1']),
      /write: tag-palette-not-found/,
    );
    await assert.rejects(adapter.deleteTagPalettes([]), /write: invalid-input/);
    assert.equal(notifications, 4);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('manages saved searches with nested criteria, dates and cascade cleanup', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });
    const date = new Date('2024-05-06T07:08:09.000Z');
    const search = await adapter.createSavedSearch({
      id: 'search-new',
      name: '  Picks ',
      index: 1,
      rootGroup: {
        id: 'group-root',
        name: 'Root',
        conjunction: 'and',
        children: [
          {
            id: 'criteria-date',
            key: 'dateModified',
            valueType: 'date',
            operator: 'greaterThanOrEquals',
            value: date,
          },
          {
            id: 'group-child',
            name: 'Child',
            conjunction: 'or',
            children: [
              {
                id: 'criteria-string',
                key: 'extension',
                valueType: 'string',
                operator: 'equals',
                value: 'jpg',
              },
            ],
          },
        ],
      },
    });
    assert.equal(search.id, 'search-new');
    assert.equal(search.name, 'Picks');
    assert.equal(search.index, 1);
    assert.equal(search.rootGroup.id, 'group-root');
    assert.equal(search.rootGroup.children.length, 2);
    const dateCriterion = search.rootGroup.children[0];
    assert.ok(dateCriterion && !('children' in dateCriterion));
    assert.equal(dateCriterion.valueType, 'date');
    assert.ok(dateCriterion.value instanceof Date);
    assert.equal(dateCriterion.value.toISOString(), date.toISOString());
    assert.equal(notifications, 1);
    await assert.rejects(
      adapter.createSavedSearch({
        id: 'search-new',
        name: 'Dup',
        rootGroup: { id: 'g', name: 'G', conjunction: 'and', children: [] },
      }),
      /write: saved-search-exists/,
    );
    await assert.rejects(
      adapter.createSavedSearch({ name: 'No tree' } as never),
      /write: invalid-input/,
    );
    await assert.rejects(
      adapter.createSavedSearch({
        name: 'Bad tree',
        rootGroup: {
          id: 'g',
          name: 'G',
          conjunction: 'and',
          children: [
            {
              id: 'c',
              key: 'extension',
              valueType: 'string',
              operator: 'equals',
              value: 42,
            },
          ],
        },
      }),
      /write: invalid-input/,
    );
    assert.equal(notifications, 1);

    const renamed = await adapter.updateSavedSearch('search-new', {
      name: 'Renamed',
      index: 3,
    });
    assert.equal(renamed.name, 'Renamed');
    assert.equal(renamed.index, 3);
    assert.equal(renamed.rootGroup.id, 'group-root');
    assert.equal(
      (renamed.rootGroup.children[0] as { value: Date }).value.toISOString(),
      date.toISOString(),
    );
    assert.equal(notifications, 2);
    const replaced = await adapter.updateSavedSearch('search-new', {
      rootGroup: {
        id: 'new-root',
        name: 'New Root',
        conjunction: 'or',
        children: [
          {
            id: 'new-criteria',
            key: 'size',
            valueType: 'number',
            operator: 'smallerThan',
            value: 100,
          },
        ],
      },
    });
    assert.equal(replaced.rootGroup.id, 'new-root');
    assert.equal(replaced.rootGroup.children.length, 1);
    assert.equal(notifications, 3);
    await assert.rejects(
      adapter.updateSavedSearch('missing-search', { name: 'Nope' }),
      /write: saved-search-not-found/,
    );
    const storedGroups = await adapter.database
      .selectFrom('searchGroups')
      .select('id')
      .where('savedSearchId', '=', 'search-new')
      .execute();
    assert.deepEqual(storedGroups.map((row) => row.id), ['new-root']);

    await adapter.deleteSavedSearches(['search-new']);
    assert.equal(notifications, 4);
    assert.deepEqual(await adapter.readSearches(), []);
    assert.deepEqual(
      await adapter.database.selectFrom('searchGroups').select('id').execute(),
      [],
    );
    assert.deepEqual(
      await adapter.database.selectFrom('searchCriteria').select('id').execute(),
      [],
    );
    await assert.rejects(
      adapter.deleteSavedSearches(['search-new']),
      /write: saved-search-not-found/,
    );
    await assert.rejects(adapter.deleteSavedSearches([]), /write: invalid-input/);
    assert.equal(notifications, 4);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('replaces location_tags without touching the location hierarchy', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });
    await adapter.createTag({ id: 'tag-a', name: 'A' });
    await adapter.createTag({ id: 'tag-b', name: 'B' });
    await insertLocation(adapter, 'loc-parent', '/photos');
    await adapter.database
      .insertInto('locationNodes')
      .values({ id: 'loc-child', parentId: 'loc-parent', path: 'sub' })
      .execute();
    await adapter.database
      .insertInto('subLocations')
      .values({ nodeId: 'loc-child', isExcluded: 0 })
      .execute();
    notifications = 0;

    await adapter.setLocationTags('loc-parent', ['tag-a', 'tag-b', 'tag-a']);
    assert.equal(notifications, 1);
    let locations = await adapter.readLocations();
    assert.deepEqual(locations[0]?.tags, ['tag-a', 'tag-b']);
    assert.equal(locations[0]?.subLocations[0]?.id, 'loc-child');
    const nodeRows = await adapter.database
      .selectFrom('locationNodes')
      .select(['id', 'parentId', 'path'])
      .orderBy('id')
      .execute();
    assert.deepEqual(nodeRows, [
      { id: 'loc-child', parentId: 'loc-parent', path: 'sub' },
      { id: 'loc-parent', parentId: null, path: '/photos' },
    ]);

    await adapter.setLocationTags('loc-child', ['tag-b']);
    await adapter.setLocationTags('loc-parent', []);
    locations = await adapter.readLocations();
    assert.deepEqual(locations[0]?.tags, []);
    assert.deepEqual(locations[0]?.subLocations[0]?.tags, ['tag-b']);
    assert.equal(notifications, 3);
    await assert.rejects(
      adapter.setLocationTags('missing-node', ['tag-a']),
      /write: location-not-found/,
    );
    await assert.rejects(
      adapter.setLocationTags('loc-parent', ['missing-tag']),
      /write: tag-not-found/,
    );
    await assert.rejects(
      adapter.setLocationTags('loc-parent', [ROOT_TAG_ID]),
      /write: system-tag/,
    );
    assert.equal(notifications, 3);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('domain interfaces respect read-only and closed adapters', async () => {
  const fixture = createAllusionFixture();
  let writer: BackendAdapter | undefined;
  let reader: BackendAdapter | undefined;
  try {
    writer = await openBackendAdapter(fixtureConfig(fixture));
    await setupFiles(writer);
    await writer.close();
    writer = undefined;

    reader = await openBackendAdapter(fixtureConfig(fixture, true));
    assert.equal((await reader.getDatabaseInfo()).tableCounts.files, 3);
    assert.equal((await reader.listFiles()).total, 3);
    assert.equal((await reader.getFile({ id: 'file-a' })).file.id, 'file-a');
    await assert.rejects(
      reader.createExtraProperty({ name: 'Read Only', type: 'text' }),
      /write: read-only/,
    );
    await assert.rejects(
      reader.optimizeDatabase(),
      /write: read-only/,
    );
    await reader.close();
    await assert.rejects(reader.getDatabaseInfo(), /backend: closed/);
    await assert.rejects(reader.listFiles(), /backend: closed/);
    await assert.rejects(reader.getFile({ id: 'file-a' }), /backend: closed/);
    await assert.rejects(
      reader.updateFile('file-a', { tagSorting: 'hierarchy' }),
      /backend: closed/,
    );
  } finally {
    await writer?.close();
    await reader?.close();
    fixture.cleanup();
  }
});
