import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openBackendAdapter } from '../src/index.ts';
import type { BackendAdapter, CoreConfig } from '../src/index.ts';
import { ROOT_LOCATIONS_TAG_ID, ROOT_TAG_ID } from '../src/vendor/allusion/api/tag.ts';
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

async function seedContextFixture(adapter: BackendAdapter): Promise<void> {
  await adapter.createTag({ id: 'tag-nature', name: 'Nature', description: 'Outdoor scenes' });
  await adapter.createTag({ id: 'tag-weather', name: 'Weather' });
  await adapter.createTag({
    id: 'tag-bird',
    name: 'Bird',
    description: 'Flying creatures',
    aliases: ['Feathers'],
    impliedTagIds: ['tag-nature', 'tag-weather'],
  });
  await adapter.createTag({ id: 'tag-birds', name: 'Birds' });
  await adapter.createTag({ id: 'tag-bird-photo', name: 'Bird Photography' });
  await adapter.createTag({ id: 'tag-plumage', name: 'Plumage' });
  await adapter.createTag({ id: 'tag-dup-a', name: 'Dup A' });
  await adapter.createTag({ id: 'tag-dup-b', name: 'Dup B' });

  await adapter.database
    .updateTable('tags')
    .set({ name: 'Feathers' })
    .where('id', '=', 'tag-plumage')
    .execute();
  await adapter.database
    .insertInto('tagAliases')
    .values({ tagId: 'tag-weather', alias: 'bird' })
    .execute();
  await adapter.database
    .updateTable('tags')
    .set({ name: 'Dup Shared' })
    .where('id', 'in', ['tag-dup-a', 'tag-dup-b'])
    .execute();

  await insertLocation(adapter, 'loc-files', '/files');
  await insertFile(adapter, 'file-1', 'loc-files', '1.jpg', '/files/1.jpg');
  await insertFile(adapter, 'file-2', 'loc-files', '2.jpg', '/files/2.jpg');
  await insertFile(adapter, 'file-3', 'loc-files', '3.jpg', '/files/3.jpg');
  await insertFile(adapter, 'file-4', 'loc-files', '4.jpg', '/files/4.jpg');
  await adapter.database
    .insertInto('fileTags')
    .values([
      { fileId: 'file-1', tagId: 'tag-bird' },
      { fileId: 'file-1', tagId: 'tag-birds' },
      { fileId: 'file-2', tagId: 'tag-bird' },
      { fileId: 'file-2', tagId: 'tag-birds' },
      { fileId: 'file-3', tagId: 'tag-bird' },
      { fileId: 'file-3', tagId: 'tag-bird-photo' },
      { fileId: 'file-4', tagId: 'tag-bird-photo' },
      { fileId: 'file-4', tagId: 'tag-weather' },
    ])
    .execute();
}

test('lists tags, reads bounded trees and overviews, and expands implied closures', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });
    await adapter.createTag({
      id: 'tag-nature',
      name: 'Nature',
      description: 'Outdoor scenes',
      aliases: ['Wild', 'Outdoors'],
    });
    await adapter.createTag({
      id: 'tag-wallpapers',
      name: 'Wallpapers',
      parentId: 'tag-nature',
    });
    await adapter.createTag({
      id: 'tag-birds',
      name: 'Birds',
      parentId: 'tag-nature',
    });
    await adapter.createTag({ id: 'tag-owls', name: 'Owls', parentId: 'tag-birds' });
    await adapter.createTag({ id: 'tag-color', name: 'Color' });
    await adapter.createTag({ id: 'tag-hue', name: 'Hue' });
    await adapter.createTag({
      id: 'tag-landscape',
      name: 'Landscape',
      description: 'Wide vistas',
    });
    await adapter.createTag({
      id: 'tag-loc',
      name: 'Locations Mirror',
      parentId: ROOT_LOCATIONS_TAG_ID,
    });
    await adapter.createTag({ id: 'tag-parent', name: 'Parent' });
    await adapter.createTag({ id: 'tag-c1', name: 'Child One', parentId: 'tag-parent' });
    await adapter.createTag({ id: 'tag-c2', name: 'Child Two', parentId: 'tag-parent' });
    await adapter.createTag({ id: 'tag-c3', name: 'Child Three', parentId: 'tag-parent' });
    await adapter.updateTag('tag-color', { impliedTagIds: ['tag-wallpapers'] });
    await adapter.updateTag('tag-hue', { impliedTagIds: ['tag-color'] });
    notifications = 0;

    const listed = await adapter.listTags();
    assert.equal(listed.offset, 0);
    assert.equal(listed.truncated, false);
    assert.equal(listed.tags.length, 14);
    const lowerNames = listed.tags.map((tag) => tag.name.toLowerCase());
    assert.deepEqual(lowerNames, [...lowerNames].sort());
    const natureListed = listed.tags.find((tag) => tag.id === 'tag-nature');
    assert.deepEqual(natureListed?.path, [
      { id: ROOT_TAG_ID, name: 'Root' },
      { id: 'tag-nature', name: 'Nature' },
    ]);

    const noSystems = await adapter.listTags({ includeSystem: false });
    assert.equal(noSystems.tags.length, 12);
    assert.equal(noSystems.tags.some((tag) => tag.id === ROOT_TAG_ID), false);
    assert.equal(noSystems.tags.some((tag) => tag.id === ROOT_LOCATIONS_TAG_ID), false);

    const children = await adapter.listTags({ parentId: 'tag-nature' });
    assert.deepEqual(children.tags.map((tag) => tag.id), ['tag-birds', 'tag-wallpapers']);
    const underRoot = await adapter.listTags({ underTagId: ROOT_TAG_ID, maxDepth: 2 });
    const depths = new Map(underRoot.tags.map((tag) => [tag.id, tag.depth]));
    assert.equal(depths.get(ROOT_TAG_ID), 0);
    assert.equal(depths.get('tag-nature'), 1);
    assert.equal(depths.get('tag-birds'), 2);
    assert.equal(depths.has('tag-owls'), false);
    assert.equal(depths.get('tag-c1'), 2);

    const aliasFiltered = await adapter.listTags({ nameContains: 'outd' });
    assert.deepEqual(aliasFiltered.tags.map((tag) => tag.id), ['tag-nature']);
    const descriptionFiltered = await adapter.listTags({ descriptionContains: 'vista' });
    assert.deepEqual(descriptionFiltered.tags.map((tag) => tag.id), ['tag-landscape']);
    const paged = await adapter.listTags({ limit: 2, offset: 1 });
    assert.equal(paged.total, 14);
    assert.equal(paged.truncated, true);
    assert.equal(paged.offset, 1);
    assert.deepEqual(paged.tags.map((tag) => tag.id), listed.tags.slice(1, 3).map((tag) => tag.id));
    await assert.rejects(
      adapter.listTags({ parentId: 'tag-nature', underTagId: 'tag-nature' }),
      /read: invalid-input/,
    );

    const tree = await adapter.getTagTree();
    assert.equal(tree.maxDepth, 100);
    assert.equal(tree.truncated, false);
    assert.deepEqual(tree.root.subTags.map((node) => node.id), [
      'tag-nature',
      'tag-color',
      'tag-hue',
      'tag-landscape',
      'tag-parent',
    ]);
    const natureNode = tree.root.subTags.find((node) => node.id === 'tag-nature');
    assert.deepEqual(natureNode?.subTags.map((node) => node.id), [
      'tag-wallpapers',
      'tag-birds',
    ]);
    const birdsNode = natureNode?.subTags.find((node) => node.id === 'tag-birds');
    assert.deepEqual(birdsNode?.subTags.map((node) => node.id), ['tag-owls']);

    const shallowTree = await adapter.getTagTree({ maxDepth: 1 });
    assert.equal(shallowTree.truncated, true);
    const shallowNature = shallowTree.root.subTags.find((node) => node.id === 'tag-nature');
    assert.equal(shallowNature?.childrenTruncated, true);
    assert.deepEqual(shallowNature?.subTags, []);
    const shallowColor = shallowTree.root.subTags.find((node) => node.id === 'tag-color');
    assert.equal(shallowColor?.childrenTruncated, undefined);
    await assert.rejects(adapter.getTagTree({ rootId: 'missing' }), /read: tag-not-found/);

    const overview = await adapter.getTagOverview({
      maxSiblingsPerParent: 2,
      maxDepth: 3,
      maxResults: 10,
      aliasLimit: 1,
      descriptionLength: 5,
    });
    assert.equal(overview.rootId, ROOT_TAG_ID);
    const overviewNature = overview.entries.find((entry) => entry.id === 'tag-nature');
    assert.equal(overviewNature?.path, 'Root/Nature');
    assert.equal(overviewNature?.depth, 1);
    assert.equal(overviewNature?.description, 'Ou...');
    assert.deepEqual(overviewNature?.aliases, ['Outdoors']);
    assert.equal(overviewNature?.childCount, 2);
    const overviewParent = overview.entries.find((entry) => entry.id === 'tag-parent');
    assert.equal(overviewParent?.childrenSkipped, true);
    assert.equal(
      overview.entries.some((entry) => ['tag-c1', 'tag-c2', 'tag-c3'].includes(entry.id)),
      false,
    );
    assert.deepEqual(overview.skippedLargeGroups, [
      { id: 'tag-parent', path: 'Root/Parent', childCount: 3, depth: 1 },
    ]);
    const overviewOwl = overview.entries.find((entry) => entry.id === 'tag-owls');
    assert.equal(overviewOwl?.depth, 3);

    const locationOverview = await adapter.getTagOverview({ rootId: ROOT_LOCATIONS_TAG_ID });
    assert.equal(
      locationOverview.entries.some((entry) => entry.id === 'tag-loc' && entry.depth === 1),
      true,
    );
    const limitedOverview = await adapter.getTagOverview({ maxResults: 1 });
    assert.equal(limitedOverview.entries.length, 1);
    assert.equal(limitedOverview.truncated, true);
    assert.ok(limitedOverview.totalEntries > 1);
    await assert.rejects(
      adapter.getTagOverview({ rootId: 'missing' }),
      /read: tag-not-found/,
    );

    assert.deepEqual(await adapter.getTagClosure('tag-wallpapers'), {
      tagId: 'tag-wallpapers',
      tagIds: ['tag-wallpapers', 'tag-color', 'tag-hue'],
    });
    assert.deepEqual(await adapter.getTagClosure('tag-birds'), {
      tagId: 'tag-birds',
      tagIds: ['tag-birds', 'tag-owls'],
    });
    assert.deepEqual(await adapter.getTagClosure('tag-nature'), {
      tagId: 'tag-nature',
      tagIds: [
        'tag-nature',
        'tag-wallpapers',
        'tag-birds',
        'tag-color',
        'tag-owls',
        'tag-hue',
      ],
    });
    await assert.rejects(adapter.getTagClosure('missing'), /read: tag-not-found/);
    assert.equal(notifications, 0);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('returns every name or alias match plus candidates, co-occurrence and collisions', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });
    await seedContextFixture(adapter);
    notifications = 0;

    const context = await adapter.getTagContext('tag-bird', {
      cooccurrenceLimit: 10,
      candidateLimit: 10,
    });
    assert.equal(context.matchedCount, 1);
    const entry = context.matches[0];
    assert.equal(entry?.tag.id, 'tag-bird');
    assert.equal(entry?.tag.name, 'Bird');
    assert.deepEqual(entry?.tag.path, [
      { id: ROOT_TAG_ID, name: 'Root' },
      { id: 'tag-bird', name: 'Bird' },
    ]);
    assert.equal(entry?.tag.depth, 1);
    assert.equal(entry?.tag.parentId, ROOT_TAG_ID);
    assert.deepEqual(entry?.tag.impliedTags, ['tag-nature', 'tag-weather']);
    assert.deepEqual(entry?.tag.impliedByTags, []);
    assert.deepEqual(entry?.tag.aliases, ['Feathers']);
    assert.equal(entry?.parent?.id, ROOT_TAG_ID);
    assert.deepEqual(entry?.ancestors, [{ id: ROOT_TAG_ID, name: 'Root' }]);
    assert.equal(
      entry?.siblings.some((sibling) => sibling.id === 'tag-birds'),
      true,
    );
    assert.deepEqual(entry?.children, []);
    assert.deepEqual(
      entry?.cooccurringTags.map((tag) => [tag.id, tag.sharedFiles]),
      [
        ['tag-birds', 2],
        ['tag-bird-photo', 1],
      ],
    );
    assert.deepEqual(
      entry?.candidates.map((candidate) => [candidate.id, candidate.score]),
      [
        ['tag-weather', 95],
        ['tag-birds', 92],
        ['tag-plumage', 92],
        ['tag-bird-photo', 56],
      ],
    );
    const weatherCandidate = entry?.candidates.find(
      (candidate) => candidate.id === 'tag-weather',
    );
    assert.ok(weatherCandidate?.reasons.some((reason) => reason.includes('matches alias')));
    const birdsCandidate = entry?.candidates.find((candidate) => candidate.id === 'tag-birds');
    assert.ok(
      birdsCandidate?.reasons.includes('singular/plural variant') &&
        birdsCandidate.reasons.includes('2 shared file(s)'),
    );
    const plumageCandidate = entry?.candidates.find(
      (candidate) => candidate.id === 'tag-plumage',
    );
    assert.ok(
      plumageCandidate?.reasons.includes('matches one of the source aliases'),
    );
    const photoCandidate = entry?.candidates.find(
      (candidate) => candidate.id === 'tag-bird-photo',
    );
    assert.ok(
      photoCandidate?.reasons.includes('shared token(s): bird') &&
        photoCandidate.reasons.includes('1 shared file(s)'),
    );
    assert.deepEqual(entry?.aliasCollisions, [
      { alias: 'Feathers', tagIds: ['tag-plumage'] },
    ]);

    const limited = await adapter.getTagContext('tag-bird', {
      cooccurrenceLimit: 1,
      candidateLimit: 1,
    });
    assert.deepEqual(
      limited.matches[0]?.cooccurringTags.map((tag) => tag.id),
      ['tag-birds'],
    );
    assert.deepEqual(
      limited.matches[0]?.candidates.map((candidate) => candidate.id),
      ['tag-weather'],
    );

    const nameCollision = await adapter.getTagContext('Dup Shared');
    assert.equal(nameCollision.matchedCount, 2);
    assert.deepEqual(
      nameCollision.matches.map((match) => match.tag.id),
      ['tag-dup-a', 'tag-dup-b'],
    );
    const normalizedCollision = await adapter.getTagContext('dup shared');
    assert.deepEqual(
      normalizedCollision.matches.map((match) => match.tag.id),
      ['tag-dup-a', 'tag-dup-b'],
    );
    const aliasCollision = await adapter.getTagContext('feathers');
    assert.equal(aliasCollision.matchedCount, 2);
    assert.deepEqual(
      aliasCollision.matches.map((match) => match.tag.id).sort(),
      ['tag-bird', 'tag-plumage'],
    );
    await assert.rejects(adapter.getTagContext('missing'), /read: tag-not-found/);
    await assert.rejects(
      adapter.getTagContext(42 as never),
      /read: invalid-input/,
    );
    assert.equal(notifications, 0);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('returns compact batch context with collisions, missing candidates and budgets', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    await seedContextFixture(adapter);

    const batch = await adapter.getTagsContext({
      tags: ['Bird', 'Feathers', 'Dup Shared', 'Wild Nature', 'bird', 'Bird'],
      maxTags: 10,
      descriptionLength: 20,
      childLimit: 2,
      relationLimit: 1,
      aliasLimit: 2,
      candidateLimit: 2,
    });
    assert.equal(batch.deduplicatedCount, 2);
    assert.equal(batch.totalQueries, 4);
    assert.equal(batch.missingCount, 1);
    assert.equal(batch.truncated, false);
    assert.equal(batch.missing[0]?.query, 'Wild Nature');
    assert.equal(batch.missing[0]?.reason, 'not_found');
    assert.deepEqual(
      batch.missing[0]?.candidates.map((candidate) => candidate.id),
      ['tag-nature'],
    );
    assert.equal(batch.found.some((entry) => entry.id === 'tag-bird' && entry.query === 'Bird'), true);
    assert.equal(batch.found.some((entry) => entry.id === 'tag-weather' && entry.query === 'Bird'), true);
    assert.equal(batch.found.some((entry) => entry.id === 'tag-bird' && entry.query === 'Feathers'), true);
    assert.equal(batch.found.some((entry) => entry.id === 'tag-plumage' && entry.query === 'Feathers'), true);
    assert.equal(batch.found.some((entry) => entry.id === 'tag-dup-a' && entry.query === 'Dup Shared'), true);
    assert.equal(batch.found.some((entry) => entry.id === 'tag-dup-b' && entry.query === 'Dup Shared'), true);
    assert.equal(batch.foundCount, 6);

    const birdEntry = batch.found.find((entry) => entry.id === 'tag-bird' && entry.query === 'Bird');
    assert.ok(birdEntry);
    assert.deepEqual(birdEntry.path, ['Root', 'Bird']);
    assert.equal(birdEntry.depth, 1);
    assert.deepEqual(birdEntry.parent, {
      id: ROOT_TAG_ID,
      name: 'Root',
      path: ['Root'],
    });
    assert.deepEqual(birdEntry.aliases, ['Feathers']);
    assert.deepEqual(birdEntry.impliedTagIds, ['tag-nature']);
    assert.deepEqual(birdEntry.impliedTags, ['Nature']);
    assert.equal(birdEntry.impliedTagsTruncated, true);
    assert.deepEqual(birdEntry.impliedTagDetails, [
      { name: 'Nature', description: 'Outdoor scenes' },
    ]);
    assert.equal(birdEntry.fileCount, 0);

    const budget = await adapter.getTagsContext({
      tags: ['Bird', 'Feathers', 'Dup Shared', 'Wild Nature'],
      descriptionLength: 200,
      totalCharBudget: 700,
    });
    assert.equal(budget.truncated, true);
    assert.ok(JSON.stringify(budget).length <= 700);
    await assert.rejects(
      adapter.getTagsContext({ tags: 'Bird' as never }),
      /read: invalid-input/,
    );
    await assert.rejects(
      adapter.getTagsContext({ tags: [42 as never] }),
      /read: invalid-input/,
    );
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('validates tag names, aliases and ids with canonical matches and missing candidates', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    await seedContextFixture(adapter);

    const validation = await adapter.validateTags({
      tags: ['Bird', 'Feathers', 'tag-bird', 'Wild Nature', 'bird', 'Bird', '   '],
      candidateLimit: 2,
    });
    assert.equal(validation.totalQueries, 4);
    assert.equal(validation.deduplicatedCount, 2);
    assert.equal(validation.existingCount, 3);
    assert.equal(validation.missingCount, 1);
    assert.deepEqual(
      validation.results.map((entry) => [entry.query, entry.exists]),
      [
        ['Bird', true],
        ['Feathers', true],
        ['tag-bird', true],
        ['Wild Nature', false],
      ],
    );

    const bird = validation.results[0];
    assert.deepEqual(
      bird?.matches.map((match) => [match.id, match.name, match.matchedBy, match.matchedValue]),
      [
        ['tag-bird', 'Bird', 'name', 'Bird'],
        ['tag-weather', 'Weather', 'alias', 'bird'],
      ],
    );
    assert.deepEqual(bird?.matches[0]?.path, ['Root', 'Bird']);

    const feathers = validation.results[1];
    assert.deepEqual(
      feathers?.matches.map((match) => [match.id, match.matchedBy, match.matchedValue]),
      [
        ['tag-bird', 'alias', 'Feathers'],
        ['tag-plumage', 'name', 'Feathers'],
      ],
    );

    const byId = validation.results[2];
    assert.deepEqual(
      byId?.matches.map((match) => [match.id, match.matchedBy, match.matchedValue]),
      [['tag-bird', 'id', 'tag-bird']],
    );

    const missing = validation.results[3];
    assert.deepEqual(missing?.matches, []);
    assert.deepEqual(
      missing?.candidates.map((candidate) => candidate.id),
      ['tag-nature'],
    );

    const noCandidates = await adapter.validateTags({
      tags: ['Wild Nature'],
      candidateLimit: 0,
    });
    assert.deepEqual(noCandidates.results[0]?.candidates, []);

    const empty = await adapter.validateTags({ tags: [] });
    assert.deepEqual(empty, {
      results: [],
      totalQueries: 0,
      existingCount: 0,
      missingCount: 0,
      deduplicatedCount: 0,
    });
    await assert.rejects(
      adapter.validateTags({ tags: 'Bird' as never }),
      /read: invalid-input/,
    );
    await assert.rejects(
      adapter.validateTags({ tags: [42 as never] }),
      /read: invalid-input/,
    );
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('tag queries work read-only and reject closed adapters', async () => {
  const fixture = createAllusionFixture();
  let writer: BackendAdapter | undefined;
  let reader: BackendAdapter | undefined;
  try {
    writer = await openBackendAdapter(fixtureConfig(fixture));
    await seedContextFixture(writer);
    await writer.close();
    writer = undefined;

    reader = await openBackendAdapter(fixtureConfig(fixture, true));
    assert.equal((await reader.listTags({ includeSystem: false })).total, 8);
    assert.equal((await reader.getTagTree()).root.id, ROOT_TAG_ID);
    assert.equal((await reader.getTagContext('tag-bird')).matchedCount, 1);
    assert.equal((await reader.getTagOverview()).entries.length > 0, true);
    assert.equal((await reader.getTagsContext({ tags: ['tag-bird'] })).foundCount >= 1, true);
    const validated = await reader.validateTags({ tags: ['Bird', 'missing'] });
    assert.equal(validated.existingCount, 1);
    assert.equal(validated.missingCount, 1);
    assert.deepEqual(await reader.getTagClosure('tag-bird'), {
      tagId: 'tag-bird',
      tagIds: ['tag-bird'],
    });
    await reader.close();
    await assert.rejects(reader.listTags(), /backend: closed/);
    await assert.rejects(reader.getTagTree(), /backend: closed/);
    await assert.rejects(reader.getTagContext('tag-bird'), /backend: closed/);
    await assert.rejects(reader.getTagOverview(), /backend: closed/);
    await assert.rejects(reader.getTagsContext({ tags: ['tag-bird'] }), /backend: closed/);
    await assert.rejects(reader.validateTags({ tags: ['tag-bird'] }), /backend: closed/);
    await assert.rejects(reader.getTagClosure('tag-bird'), /backend: closed/);
  } finally {
    await writer?.close();
    await reader?.close();
    fixture.cleanup();
  }
});
