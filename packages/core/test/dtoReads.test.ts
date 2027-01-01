import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  OrderDirection,
  SUPPORTED_MIGRATIONS,
  inspectDatabase,
  openBackendAdapter,
} from '../src/index.ts';
import type {
  BackendAdapter,
  ConditionGroupDTO,
  CoreConfig,
  FileDTO,
  SearchCriteria,
} from '../src/index.ts';
import { createAllusionFixture, type AllusionFixture } from './helpers/allusionFixture.ts';
import { seedReadFixture } from './helpers/readFixture.ts';
import { SecondConnection } from './helpers/secondConnection.ts';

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

function dateValueOf(criteria: SearchCriteria): Date {
  assert.equal(criteria.valueType, 'date');
  const value = criteria.value;
  assert.ok(value instanceof Date);
  return value;
}

test('reads Allusion domain objects as typed DTOs with real Date values', async () => {
  const fixture = createAllusionFixture();
  seedReadFixture(fixture);
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));

    const tags = await adapter.readTags();
    assert.equal(tags.length, 5);
    const nature = tags.find((tag) => tag.id === 'tag-nature');
    assert.ok(nature);
    assert.equal(nature.name, 'Nature');
    assert.ok(nature.dateAdded instanceof Date);
    assert.equal(nature.dateAdded.toISOString(), '2024-01-02T03:04:05.000Z');
    assert.equal(nature.color, '#4caf50');
    assert.equal(nature.isHidden, true);
    assert.equal(nature.isVisibleInherited, true);
    assert.equal(nature.isHeader, false);
    assert.equal(nature.isFileCountDirty, false);
    assert.equal(nature.description, 'Outdoor scenes');
    assert.equal(nature.fileCount, 1);
    assert.deepEqual(nature.subTags, ['tag-wallpapers', 'tag-birds']);
    assert.deepEqual(nature.impliedTags, ['tag-wallpapers']);
    assert.deepEqual([...nature.aliases].sort(), ['Outdoors', 'Wild']);
    assert.deepEqual(
      (await adapter.readTags(['tag-birds'])).map((tag) => tag.id),
      ['tag-birds'],
    );
    assert.deepEqual(await adapter.readTags([]), []);

    const files = await adapter.readFiles();
    assert.deepEqual(
      files.map((file) => file.id),
      ['file-1', 'file-2'],
    );
    const firstFile = files[0];
    assert.ok(firstFile);
    assert.ok(firstFile.dateAdded instanceof Date);
    assert.ok(firstFile.dateModified instanceof Date);
    assert.ok(firstFile.dateModifiedOS instanceof Date);
    assert.ok(firstFile.dateLastIndexed instanceof Date);
    assert.ok(firstFile.dateCreated instanceof Date);
    assert.equal(firstFile.dateAdded.toISOString(), '2024-02-01T10:00:00.000Z');
    assert.equal(firstFile.dateModified.toISOString(), '2024-02-02T10:00:00.000Z');
    assert.equal(firstFile.dateModifiedOS.toISOString(), '2024-02-03T10:00:00.000Z');
    assert.equal(firstFile.dateLastIndexed.toISOString(), '2024-02-04T10:00:00.000Z');
    assert.equal(firstFile.dateCreated.toISOString(), '2024-01-20T10:00:00.000Z');
    assert.equal(firstFile.absolutePath, '/photos/img10.jpg');
    assert.equal(firstFile.extension, 'jpg');
    assert.equal(firstFile.size, 2048);
    assert.equal(firstFile.width, 1920);
    assert.equal(firstFile.height, 1080);
    assert.equal(firstFile.tagSorting, 'insertion');
    assert.equal(firstFile.tagCount, 1);
    assert.deepEqual([...firstFile.tags].sort(), ['tag-birds', 'tag-nature']);
    assert.deepEqual(firstFile.extraProperties, { 'ep-camera': 'Canon', 'ep-rating': 5 });
    assert.deepEqual(files[1]?.extraProperties, { 'ep-rating': 3 });

    const naturalNames = await adapter.readFiles({
      order: 'name',
      useNaturalOrdering: true,
    });
    assert.deepEqual(
      naturalNames.map((file) => file.id),
      ['file-2', 'file-1'],
    );
    const lexicalNames = await adapter.readFiles({ order: 'name' });
    assert.deepEqual(
      lexicalNames.map((file) => file.id),
      ['file-1', 'file-2'],
    );
    const largestFirst = await adapter.readFiles({
      order: 'size',
      direction: OrderDirection.Desc,
      limit: 1,
    });
    assert.deepEqual(
      largestFirst.map((file) => file.id),
      ['file-1'],
    );

    const criteria: ConditionGroupDTO<FileDTO> = {
      conjunction: 'and',
      children: [
        {
          key: 'name',
          operator: 'equals',
          value: 'img2.jpg',
          valueType: 'string',
        },
      ],
    };
    assert.deepEqual(
      (await adapter.searchFiles(criteria)).map((file) => file.id),
      ['file-2'],
    );
    assert.deepEqual(
      (await adapter.searchFiles(undefined, { limit: 1 })).map((file) => file.id),
      ['file-1'],
    );
    assert.deepEqual(
      (await adapter.readFilesByIds(['file-2'])).map((file) => file.id),
      ['file-2'],
    );
    assert.deepEqual(await adapter.readFilesByIds([]), []);

    const locations = await adapter.readLocations();
    assert.equal(locations.length, 1);
    const rootLocation = locations[0];
    assert.ok(rootLocation);
    assert.ok(rootLocation.dateAdded instanceof Date);
    assert.equal(rootLocation.dateAdded.toISOString(), '2024-01-10T08:00:00.000Z');
    assert.equal(rootLocation.path, '/photos');
    assert.equal(rootLocation.index, 0);
    assert.equal(rootLocation.isWatchingFiles, true);
    assert.deepEqual(rootLocation.tags, ['tag-nature']);
    const yearLocation = rootLocation.subLocations.find((location) => location.id === 'loc-2024');
    assert.ok(yearLocation);
    assert.equal(yearLocation.isExcluded, false);
    assert.deepEqual(yearLocation.tags, ['tag-wallpapers']);
    const summerLocation = yearLocation.subLocations.find(
      (location) => location.id === 'loc-2024-summer',
    );
    assert.ok(summerLocation);
    assert.equal(summerLocation.isExcluded, false);
    assert.deepEqual(summerLocation.tags, ['tag-birds']);
    const winterLocation = yearLocation.subLocations.find(
      (location) => location.id === 'loc-2024-winter',
    );
    assert.ok(winterLocation);
    assert.equal(winterLocation.isExcluded, true);
    assert.deepEqual(winterLocation.tags, []);

    const searches = await adapter.readSearches();
    assert.equal(searches.length, 1);
    const search = searches[0];
    assert.ok(search);
    assert.equal(search.name, 'Camera picks');
    assert.equal(search.index, 0);
    const rootGroup = search.rootGroup;
    assert.equal(rootGroup.id, 'search-root');
    assert.equal('parentGroupId' in rootGroup, false);
    assert.equal(rootGroup.children.length, 2);
    const rootDate = rootGroup.children[0];
    assert.ok(rootDate && !('children' in rootDate));
    assert.equal(rootDate.key, 'dateModified');
    assert.equal(
      dateValueOf(rootDate).toISOString(),
      '2024-02-01T10:00:00.000Z',
    );
    const childGroup = rootGroup.children[1];
    assert.ok(childGroup && 'children' in childGroup);
    assert.equal('parentGroupId' in childGroup, false);
    assert.equal(childGroup.conjunction, 'or');
    const stringCriteria = childGroup.children[0];
    assert.ok(stringCriteria && !('children' in stringCriteria));
    assert.equal(stringCriteria.valueType, 'string');
    assert.equal(stringCriteria.value, 'jpg');
    const childDate = childGroup.children[1];
    assert.ok(childDate && !('children' in childDate));
    assert.equal(childDate.key, 'dateCreated');
    assert.equal(
      dateValueOf(childDate).toISOString(),
      '2024-02-01T00:00:00.000Z',
    );

    const extraProperties = await adapter.readExtraProperties();
    assert.deepEqual(
      extraProperties.map((property) => [property.id, property.type, property.name]),
      [
        ['ep-camera', 'text', 'Camera'],
        ['ep-rating', 'number', 'Rating'],
      ],
    );
    assert.ok(extraProperties.every((property) => property.dateAdded instanceof Date));
    assert.equal(
      extraProperties[0]?.dateAdded.toISOString(),
      '2024-01-05T00:00:00.000Z',
    );

    const palettes = await adapter.readTagPalettes();
    assert.deepEqual(palettes, [
      {
        id: 'palette-1',
        name: 'Favorites',
        index: 0,
        tags: ['tag-wallpapers', 'tag-nature'],
      },
      {
        id: 'palette-2',
        name: 'Recent',
        index: 1,
        tags: ['tag-birds'],
      },
    ]);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('reads work in read-only mode including file aggregate queries', async () => {
  const fixture = createAllusionFixture();
  seedReadFixture(fixture);
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture, true));
    assert.equal(adapter.config.readOnly, true);

    const tags = await adapter.readTags(['tag-nature']);
    assert.equal(tags.length, 1);
    assert.equal(tags[0]?.name, 'Nature');
    assert.ok(tags[0]?.dateAdded instanceof Date);

    const files = await adapter.readFiles({ limit: 1 });
    assert.equal(files.length, 1);
    assert.equal(files[0]?.id, 'file-1');
    assert.ok(files[0]?.dateAdded instanceof Date);
    assert.deepEqual(files[0]?.extraProperties, { 'ep-camera': 'Canon', 'ep-rating': 5 });

    const searches = await adapter.readSearches();
    const criteria = searches[0]?.rootGroup.children[0];
    assert.ok(criteria && !('children' in criteria));
    assert.ok(dateValueOf(criteria) instanceof Date);

    const locations = await adapter.readLocations();
    assert.ok(locations[0]?.dateAdded instanceof Date);
    assert.equal((await adapter.readExtraProperties()).length, 2);
    assert.equal((await adapter.readTagPalettes()).length, 2);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('file reads resolve tags and extra properties per page from current rows', async () => {
  const fixture = createAllusionFixture();
  seedReadFixture(fixture);
  const external = new SecondConnection(fixture.dbPath);
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture, true));
    const before = await adapter.readFiles();
    assert.deepEqual([...(before[0]?.tags ?? [])].sort(), ['tag-birds', 'tag-nature']);
    external.replaceFileTag('file-1', 'tag-birds', 'tag-wallpapers');
    const after = await adapter.readFiles();
    assert.deepEqual([...(after[0]?.tags ?? [])].sort(), ['tag-nature', 'tag-wallpapers']);
    assert.deepEqual(after[0]?.extraProperties, { 'ep-camera': 'Canon', 'ep-rating': 5 });
  } finally {
    await adapter?.close();
    external.close();
    fixture.cleanup();
  }
});

test('reads do not re-run compatibility inspection on newer databases', async () => {
  const fixture = createAllusionFixture({
    migrations: [...SUPPORTED_MIGRATIONS, '999_future_feature'],
  });
  seedReadFixture(fixture);
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    assert.equal((await inspectDatabase(adapter)).status, 'newer');
    assert.equal((await adapter.readFiles()).length, 2);
    assert.equal((await adapter.readTags()).length, 5);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('validates limits and rejects reads after close', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    for (const limit of [0, -1, 1.5, Number.NaN]) {
      await assert.rejects(adapter.readFiles({ limit }), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, `read: invalid-limit: ${String(limit)}`);
        return true;
      });
    }
    await assert.rejects(
      adapter.searchFiles(undefined, { limit: -2 }),
      /read: invalid-limit: -2/,
    );

    await adapter.close();
    const closedAdapter = adapter;
    const calls: Array<() => Promise<unknown>> = [
      () => closedAdapter.readTags(),
      () => closedAdapter.readTags([]),
      () => closedAdapter.readFiles(),
      () => closedAdapter.searchFiles(undefined),
      () => closedAdapter.readFilesByIds([]),
      () => closedAdapter.readLocations(),
      () => closedAdapter.readSearches(),
      () => closedAdapter.readExtraProperties(),
      () => closedAdapter.readTagPalettes(),
    ];
    for (const call of calls) {
      await assert.rejects(call(), /backend: closed/);
    }
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});
