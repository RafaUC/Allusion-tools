import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openBackendAdapter } from '../src/index.ts';
import type { BackendAdapter, CoreConfig, TagDTO } from '../src/index.ts';
import { ROOT_LOCATIONS_TAG_ID, ROOT_TAG_ID } from '../src/vendor/allusion/api/tag.ts';
import { createAllusionFixture, type AllusionFixture } from './helpers/allusionFixture.ts';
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

async function insertLocation(
  adapter: BackendAdapter,
  id: string,
  path: string,
  parentId: string | null = null,
): Promise<void> {
  await adapter.database
    .insertInto('locationNodes')
    .values({ id, parentId, path })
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

async function tagById(adapter: BackendAdapter, id: string): Promise<TagDTO | undefined> {
  const tags = await adapter.readTags([id]);
  return tags[0];
}

test('creates, updates, moves and deletes tags with validation and one notification per commit', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    let notifications = 0;
    adapter = await openBackendAdapter(fixtureConfig(fixture), {
      notifyChange: () => {
        notifications += 1;
      },
    });

    const alpha = await adapter.createTag({
      id: 'tag-alpha',
      name: '  Nature  ',
      description: 'Outside',
      color: '#112233',
      isHeader: true,
    });
    assert.equal(alpha.id, 'tag-alpha');
    assert.equal(alpha.name, 'Nature');
    assert.equal(alpha.color, '#112233');
    assert.equal(alpha.description, 'Outside');
    assert.equal(alpha.isHidden, false);
    assert.equal(alpha.isHeader, true);
    assert.equal(alpha.isVisibleInherited, true);
    assert.equal(alpha.isFileCountDirty, true);
    assert.equal(alpha.fileCount, 0);
    assert.deepEqual(alpha.subTags, []);
    assert.deepEqual(alpha.impliedTags, []);
    assert.deepEqual(alpha.aliases, []);
    assert.ok(alpha.dateAdded instanceof Date);
    assert.equal(notifications, 1);

    const beta = await adapter.createTag({
      id: 'tag-beta',
      name: 'Birds',
      index: 0,
      aliases: ['Feathers', 'winged'],
    });
    assert.equal(notifications, 2);
    let root = await tagById(adapter, ROOT_TAG_ID);
    assert.ok(root);
    assert.deepEqual(root.subTags, ['tag-beta', 'tag-alpha']);

    const moved = await adapter.updateTag('tag-alpha', {
      name: 'Natural',
      description: 'Updated',
      isHidden: true,
      isVisibleInherited: false,
      aliases: ['  Wild ', 'wild', 'Outdoors'],
      impliedTagIds: ['tag-beta'],
    });
    assert.equal(notifications, 3);
    assert.equal(moved.name, 'Natural');
    assert.equal(moved.description, 'Updated');
    assert.equal(moved.isHidden, true);
    assert.equal(moved.isVisibleInherited, false);
    assert.equal(moved.isHeader, true);
    assert.equal(moved.color, '#112233');
    assert.deepEqual(moved.aliases.sort(), ['Outdoors', 'Wild']);
    assert.deepEqual(moved.impliedTags, ['tag-beta']);

    await assert.rejects(
      adapter.moveTag('tag-beta', { parentId: 'tag-alpha', index: 0 }),
      /write: hierarchy-cycle/,
    );
    await adapter.updateTag('tag-alpha', { impliedTagIds: [] });
    assert.equal(notifications, 4);
    const betaMoved = await adapter.moveTag('tag-beta', {
      parentId: 'tag-alpha',
      index: 0,
    });
    assert.equal(notifications, 5);
    assert.equal(betaMoved.id, 'tag-beta');
    root = await tagById(adapter, ROOT_TAG_ID);
    assert.deepEqual(root?.subTags, ['tag-alpha']);
    const alphaAfterMove = await tagById(adapter, 'tag-alpha');
    assert.deepEqual(alphaAfterMove?.subTags, ['tag-beta']);

    await assert.rejects(
      adapter.moveTag('tag-alpha', { parentId: 'tag-beta' }),
      /write: hierarchy-cycle/,
    );
    assert.equal(notifications, 5);
    await assert.rejects(
      adapter.moveTag('tag-alpha', { parentId: 'missing-parent' }),
      /write: tag-not-found/,
    );
    await assert.rejects(
      adapter.moveTag('tag-alpha', { parentId: null as unknown as string }),
      /write: invalid-input/,
    );
    await assert.rejects(
      adapter.createTag({ id: 'tag-alpha', name: 'Duplicate id' }),
      /write: tag-exists/,
    );
    await assert.rejects(
      adapter.createTag({ name: 'natural' }),
      /write: tag-name-collision/,
    );
    await assert.rejects(
      adapter.createTag({ name: 'Café', aliases: ['WILD'] }),
      /write: tag-alias-collision/,
    );
    assert.equal(notifications, 5);

    await adapter.createTag({ id: 'tag-bees', name: 'Café' });
    await assert.rejects(
      adapter.createTag({ name: 'cafe' }),
      /write: tag-name-collision/,
    );
    await assert.rejects(
      adapter.updateTag('tag-bees', { aliases: ['FEATHERS'] }),
      /write: tag-alias-collision/,
    );

    const child = await adapter.createTag({
      id: 'tag-child',
      name: 'Child',
      parentId: 'tag-beta',
    });
    assert.equal(child.id, 'tag-child');
    const grandchild = await adapter.createTag({
      id: 'tag-grandchild',
      name: 'Grandchild',
      parentId: 'tag-child',
    });
    assert.equal(grandchild.id, 'tag-grandchild');

    await adapter.deleteTag('tag-beta');
    assert.equal(await tagById(adapter, 'tag-beta'), undefined);
    assert.equal(await tagById(adapter, 'tag-child'), undefined);
    assert.equal(await tagById(adapter, 'tag-grandchild'), undefined);
    const alphaAfterDelete = await tagById(adapter, 'tag-alpha');
    assert.deepEqual(alphaAfterDelete?.subTags, []);
    assert.deepEqual(alphaAfterDelete?.impliedTags, []);
    await assert.rejects(
      adapter.deleteTag(ROOT_TAG_ID),
      /write: system-tag/,
    );
    await assert.rejects(
      adapter.updateTag(ROOT_LOCATIONS_TAG_ID, { name: 'Nope' }),
      /write: system-tag/,
    );
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('enforces implication targets, cycles and combined hierarchy cycles', async () => {
  const fixture = createAllusionFixture();
  let adapter: BackendAdapter | undefined;
  try {
    adapter = await openBackendAdapter(fixtureConfig(fixture));
    await adapter.createTag({ id: 'tag-a', name: 'A' });
    await adapter.createTag({ id: 'tag-b', name: 'B' });
    await adapter.createTag({ id: 'tag-c', name: 'C' });

    await adapter.updateTag('tag-a', { impliedTagIds: ['tag-b'] });
    await adapter.updateTag('tag-b', { impliedTagIds: ['tag-c'] });
    await assert.rejects(
      adapter.updateTag('tag-a', { impliedTagIds: ['tag-b', 'tag-c'] }),
      /write: already-implied/,
    );
    await assert.rejects(
      adapter.updateTag('tag-c', { impliedTagIds: ['tag-a'] }),
      /write: implication-cycle/,
    );
    await assert.rejects(
      adapter.updateTag('tag-a', { impliedTagIds: ['tag-a'] }),
      /write: implication-self/,
    );
    await adapter.updateTag('tag-a', { impliedTagIds: ['tag-c'] });
    let tagA = await tagById(adapter, 'tag-a');
    assert.deepEqual(tagA?.impliedTags, ['tag-c']);

    // Moving B under A would combine the hierarchy edge with A's implication to C? Add a
    // direct implication loop through hierarchy to cover the combined graph check.
    await adapter.updateTag('tag-a', { impliedTagIds: ['tag-b'] });
    await assert.rejects(
      adapter.moveTag('tag-b', { parentId: 'tag-a' }),
      /write: hierarchy-cycle/,
    );
    await adapter.updateTag('tag-a', { impliedTagIds: [] });
    const parent = await adapter.createTag({ id: 'tag-parent', name: 'Parent' });
    assert.equal(parent.id, 'tag-parent');
    await adapter.moveTag('tag-b', { parentId: 'tag-parent' });
    await assert.rejects(
      adapter.updateTag('tag-parent', { impliedTagIds: ['tag-b'] }),
      /write: implication-cycle/,
    );
    await assert.rejects(
      adapter.createTag({
        id: 'tag-bad-child',
        name: 'Bad Child',
        parentId: 'tag-parent',
        impliedTagIds: ['tag-parent'],
      }),
      /write: already-implied/,
    );
    await assert.rejects(
      adapter.updateTag('tag-a', { impliedTagIds: ['root'] }),
      /write: system-tag/,
    );
    await assert.rejects(
      adapter.updateTag('tag-a', { impliedTagIds: ['missing'] }),
      /write: tag-not-found/,
    );
    tagA = await tagById(adapter, 'tag-a');
    assert.deepEqual(tagA?.impliedTags, []);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('merges leaf tags with aliases, relations, deduplicated assignments and palette cascade', async () => {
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
      id: 'tag-source',
      name: 'Source',
      aliases: ['Moved Alias'],
      description: 'Source description',
      impliedTagIds: [],
    });
    await adapter.createTag({
      id: 'tag-target',
      name: 'Target',
      description: '',
      aliases: ['Existing'],
    });
    await adapter.createTag({ id: 'tag-other', name: 'Other' });
    await adapter.createTag({ id: 'tag-out', name: 'Out' });
    await adapter.createTag({ id: 'tag-in', name: 'In' });

    await adapter.updateTag('tag-source', { impliedTagIds: ['tag-out'] });
    await adapter.updateTag('tag-in', { impliedTagIds: ['tag-source'] });
    await adapter.updateTag('tag-target', { impliedTagIds: ['tag-out'] });

    await insertLocation(adapter, 'tag-loc', '/merge');
    await insertLocation(adapter, 'tag-merge-root', '/merge-root');
    await insertFile(adapter, 'file-a', 'tag-merge-root', 'a.jpg', '/merge-root/a.jpg');
    await insertFile(adapter, 'file-b', 'tag-merge-root', 'b.jpg', '/merge-root/b.jpg');
    await adapter.database
      .insertInto('fileTags')
      .values([
        { fileId: 'file-a', tagId: 'tag-source' },
        { fileId: 'file-a', tagId: 'tag-target' },
        { fileId: 'file-b', tagId: 'tag-source' },
      ])
      .execute();
    await adapter.database
      .insertInto('locationTags')
      .values([
        { nodeId: 'tag-loc', tagId: 'tag-source' },
        { nodeId: 'tag-loc', tagId: 'tag-target' },
        { nodeId: 'tag-merge-root', tagId: 'tag-source' },
      ])
      .execute();
    await adapter.database
      .insertInto('tagPalettes')
      .values({ id: 'palette', name: 'Palette', idx: 0 })
      .execute();
    await adapter.database
      .insertInto('tagPaletteItems')
      .values([
        { paletteId: 'palette', tagId: 'tag-source', idx: 0 },
        { paletteId: 'palette', tagId: 'tag-target', idx: 1 },
      ])
      .execute();

    await assert.rejects(
      adapter.mergeTags({ from: 'tag-source', to: 'tag-source' }),
      /write: merge-self/,
    );
    await adapter.database
      .insertInto('tagAliases')
      .values({ tagId: 'tag-other', alias: 'moved alias' })
      .execute();
    await assert.rejects(
      adapter.mergeTags({ from: 'tag-source', to: 'tag-target' }),
      /write: tag-alias-collision/,
    );
    await adapter.database
      .deleteFrom('tagAliases')
      .where('tagId', '=', 'tag-other')
      .where('alias', '=', 'moved alias')
      .execute();
    const sourceChild = await adapter.createTag({
      id: 'tag-source-child',
      name: 'Source Child',
      parentId: 'tag-source',
    });
    assert.equal(sourceChild.id, 'tag-source-child');
    await assert.rejects(
      adapter.mergeTags({ from: 'tag-source', to: 'tag-target' }),
      /write: merge-children/,
    );
    await adapter.deleteTag('tag-source-child');

    notifications = 0;
    const target = await adapter.mergeTags({
      from: 'tag-source',
      to: 'tag-target',
      addNameAsAlias: true,
    });
    assert.equal(notifications, 1);
    assert.equal(target.id, 'tag-target');
    assert.equal(target.description, '');
    assert.deepEqual([...target.aliases].sort(), ['Existing', 'Moved Alias', 'Source']);
    assert.deepEqual(target.impliedTags, ['tag-out']);
    const tagIn = await tagById(adapter, 'tag-in');
    assert.deepEqual(tagIn?.impliedTags, ['tag-target']);
    assert.equal(target.isFileCountDirty, true);
    assert.equal(await tagById(adapter, 'tag-source'), undefined);

    const fileTags = await adapter.database
      .selectFrom('fileTags')
      .select(['fileId', 'tagId'])
      .orderBy('fileId')
      .execute();
    assert.deepEqual(fileTags, [
      { fileId: 'file-a', tagId: 'tag-target' },
      { fileId: 'file-b', tagId: 'tag-target' },
    ]);
    const locationTags = await adapter.database
      .selectFrom('locationTags')
      .select(['nodeId', 'tagId'])
      .orderBy('nodeId')
      .execute();
    assert.deepEqual(locationTags, [
      { nodeId: 'tag-loc', tagId: 'tag-target' },
      { nodeId: 'tag-merge-root', tagId: 'tag-target' },
    ]);
    const implications = await adapter.database
      .selectFrom('tagImplications')
      .select(['tagId', 'impliedTagId'])
      .orderBy('tagId')
      .execute();
    assert.deepEqual(implications, [
      { tagId: 'tag-in', impliedTagId: 'tag-target' },
      { tagId: 'tag-target', impliedTagId: 'tag-out' },
    ]);
    const paletteItems = await adapter.database
      .selectFrom('tagPaletteItems')
      .select(['paletteId', 'tagId', 'idx'])
      .execute();
    assert.deepEqual(paletteItems, [{ paletteId: 'palette', tagId: 'tag-target', idx: 1 }]);
    assert.equal((await adapter.readTagPalettes()).length, 1);
    await assert.rejects(
      adapter.mergeTags({ from: 'root', to: 'tag-target' }),
      /write: system-tag/,
    );
    await assert.rejects(
      adapter.mergeTags({ from: 'tag-target', to: 'locations_root' }),
      /write: system-tag/,
    );
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('assigns and removes explicit file tags and recounts hierarchy, implication and location file sets', async () => {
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
      id: 'tag-loc',
      name: 'Location Mirror',
      parentId: ROOT_LOCATIONS_TAG_ID,
    });
    await adapter.createTag({ id: 'tag-extra', name: 'Extra' });
    await adapter.createTag({ id: 'tag-parent', name: 'Parent' });
    await adapter.createTag({ id: 'tag-child', name: 'Child', parentId: 'tag-parent' });
    await adapter.createTag({ id: 'tag-implied', name: 'Implied' });
    await adapter.updateTag('tag-parent', { impliedTagIds: ['tag-implied'] });

    await insertLocation(adapter, 'tag-loc', '/photos');
    await insertFile(adapter, 'file-1', 'tag-loc', 'a.jpg', '/photos/a.jpg');
    await insertFile(adapter, 'file-2', 'tag-loc', 'b.jpg', '/photos/b.jpg');
    notifications = 0;

    await adapter.assignTagToFiles('tag-child', ['file-1', 'file-1']);
    assert.equal(notifications, 1);
    let assigned = await adapter.database
      .selectFrom('fileTags')
      .select(['fileId', 'tagId'])
      .orderBy('fileId')
      .orderBy('tagId')
      .execute();
    assert.deepEqual(assigned, [{ fileId: 'file-1', tagId: 'tag-child' }]);
    const fileTagCounts = async (
      activeAdapter: BackendAdapter,
    ): Promise<Record<string, number>> => {
      const rows = await activeAdapter.database
        .selectFrom('files')
        .select(['id', 'tagCount'])
        .orderBy('id')
        .execute();
      return Object.fromEntries(rows.map((row) => [row.id, row.tagCount]));
    };
    assert.deepEqual(await fileTagCounts(adapter), { 'file-1': 1, 'file-2': 0 });

    await adapter.assignTagToFiles('tag-parent', ['file-2']);
    assert.equal(notifications, 2);
    assert.deepEqual(await fileTagCounts(adapter), { 'file-1': 1, 'file-2': 1 });
    await adapter.removeTagFromFiles('tag-child', ['file-1']);
    assert.equal(notifications, 3);
    assert.deepEqual(await fileTagCounts(adapter), { 'file-1': 0, 'file-2': 1 });
    await adapter.assignTagToFiles('tag-child', ['file-1']);
    assert.equal(notifications, 4);
    assert.deepEqual(await fileTagCounts(adapter), { 'file-1': 1, 'file-2': 1 });

    await assert.rejects(
      adapter.assignTagToFiles('tag-child', ['missing-file']),
      /write: file-not-found/,
    );
    await assert.rejects(
      adapter.removeTagFromFiles('tag-child', []),
      /write: invalid-input/,
    );
    await assert.rejects(
      adapter.assignTagToFiles(ROOT_TAG_ID, ['file-1']),
      /write: system-tag/,
    );
    assert.equal(notifications, 4);

    const recounted = await adapter.recountTags();
    assert.equal(recounted.updatedCount, 7);
    const counts = new Map(recounted.tags.map((tag) => [tag.id, tag.fileCount]));
    assert.equal(counts.get('tag-child'), 1);
    assert.equal(counts.get('tag-parent'), 2);
    assert.equal(counts.get('tag-implied'), 2);
    assert.equal(counts.get('tag-loc'), 2);
    assert.equal(counts.get('tag-extra'), 0);
    assert.equal(counts.get(ROOT_TAG_ID), 2);
    assert.equal(counts.get(ROOT_LOCATIONS_TAG_ID), 2);
    assert.equal(notifications, 5);

    for (const tag of await adapter.readTags()) {
      assert.equal(tag.isFileCountDirty, false);
    }

    await adapter.removeTagFromFiles('tag-parent', ['file-2']);
    assert.equal(notifications, 6);
    assert.deepEqual(await fileTagCounts(adapter), { 'file-1': 1, 'file-2': 0 });
    const dirtyOnly = await adapter.recountTags({ onlyDirty: true });
    assert.equal(dirtyOnly.updatedCount, 2);
    assert.deepEqual(
      dirtyOnly.tags.map((tag) => [tag.id, tag.fileCount]).sort(),
      [
        ['tag-implied', 1],
        ['tag-parent', 1],
      ],
    );

    const selected = await adapter.recountTags({ ids: ['tag-child', 'tag-implied'] });
    assert.deepEqual(
      selected.tags.map((tag) => [tag.id, tag.fileCount]).sort(),
      [
        ['tag-child', 1],
        ['tag-implied', 1],
      ],
    );
    const parent = await tagById(adapter, 'tag-parent');
    assert.equal(parent?.fileCount, 1);
    const child = await tagById(adapter, 'tag-child');
    assert.equal(child?.fileCount, 1);
    const extra = await tagById(adapter, 'tag-extra');
    assert.equal(extra?.fileCount, 0);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});

test('applies ordered tag plans with plan-local refs, atomic rollback and dry-run', async () => {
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
      id: 'tag-loc',
      name: 'Location Mirror',
      parentId: ROOT_LOCATIONS_TAG_ID,
    });
    await insertLocation(adapter, 'tag-loc', '/plan');
    await insertFile(adapter, 'file-plan', 'tag-loc', 'p.jpg', '/plan/p.jpg');
    notifications = 0;
    const rootBefore = await tagById(adapter, ROOT_TAG_ID);

    const plan = {
      actions: [
        { action: 'create' as const, ref: 'parent', name: 'Plan Parent' },
        {
          action: 'create' as const,
          ref: 'child',
          name: 'Plan Child',
          parentId: { ref: 'parent' },
          aliases: ['Child Alias'],
        },
        {
          action: 'update' as const,
          tag: { ref: 'parent' },
          description: 'Plan description',
        },
        {
          action: 'move' as const,
          tag: { ref: 'child' },
          parentId: { ref: 'parent' },
          index: 0,
        },
        {
          action: 'assign' as const,
          tag: { ref: 'child' },
          fileIds: ['file-plan'],
        },
        {
          action: 'recount' as const,
          ids: [{ ref: 'parent' }, { ref: 'child' }],
        },
      ],
    };

    const dryRun = await adapter.applyTagPlan({ actions: plan.actions, dryRun: true });
    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.applied, false);
    assert.equal(dryRun.actionCount, 6);
    assert.equal(dryRun.actions.length, 6);
    assert.equal(dryRun.actions[0]?.action, 'create');
    assert.equal(notifications, 0);
    assert.deepEqual((await adapter.readTags()).map((tag) => tag.id).sort(), [
      ROOT_LOCATIONS_TAG_ID,
      ROOT_TAG_ID,
      'tag-loc',
    ]);
    const rootAfterDryRun = await tagById(adapter, ROOT_TAG_ID);
    assert.deepEqual(rootAfterDryRun?.subTags, rootBefore?.subTags);
    const fileTagsAfterDryRun = await adapter.database
      .selectFrom('fileTags')
      .selectAll()
      .execute();
    assert.deepEqual(fileTagsAfterDryRun, []);

    const applied = await adapter.applyTagPlan({ actions: plan.actions });
    assert.equal(applied.dryRun, false);
    assert.equal(applied.applied, true);
    assert.equal(applied.actionCount, 6);
    assert.equal(notifications, 1);
    const parentResult = applied.actions[0];
    const childResult = applied.actions[1];
    assert.ok(parentResult && parentResult.action === 'create');
    assert.ok(childResult && childResult.action === 'create');
    const parentId = parentResult.tagId;
    const childId = childResult.tagId;
    assert.notEqual(parentId, childId);
    assert.equal(childResult.ref, 'child');

    const parent = await tagById(adapter, parentId);
    assert.equal(parent?.name, 'Plan Parent');
    assert.equal(parent?.description, 'Plan description');
    assert.deepEqual(parent?.subTags, [childId]);
    const child = await tagById(adapter, childId);
    assert.equal(child?.name, 'Plan Child');
    assert.deepEqual(child?.aliases, ['Child Alias']);
    assert.equal(child?.fileCount, 1);
    assert.equal(child?.isFileCountDirty, false);
    assert.equal(parent?.fileCount, 1);
    assert.equal(parent?.isFileCountDirty, false);
    const rootAfterApply = await tagById(adapter, ROOT_TAG_ID);
    assert.ok(rootAfterApply?.subTags.includes(parentId));
    const fileTags = await adapter.database
      .selectFrom('fileTags')
      .select(['fileId', 'tagId'])
      .execute();
    assert.deepEqual(fileTags, [{ fileId: 'file-plan', tagId: childId }]);

    await assert.rejects(
      adapter.applyTagPlan({
        actions: [
          { action: 'create', ref: 'dup', name: 'First Dup' },
          { action: 'create', ref: 'dup', name: 'Second Dup' },
        ],
      }),
      /write: duplicate-ref/,
    );
    await assert.rejects(
      adapter.applyTagPlan({
        actions: [
          { action: 'update', tag: { ref: 'late' }, description: 'Too early' },
          { action: 'create', ref: 'late', name: 'Late Tag' },
        ],
      }),
      /write: unknown-ref/,
    );
    await assert.rejects(
      adapter.applyTagPlan({
        actions: [
          { action: 'create', name: 'Atomic Created' },
          { action: 'update', tag: 'missing-tag', description: 'Fails' },
        ],
      }),
      /write: tag-not-found/,
    );
    assert.equal(notifications, 1);
    assert.equal(
      (await adapter.readTags()).some((tag) => tag.name === 'Atomic Created'),
      false,
    );

    await adapter.applyTagPlan({
      actions: [
        { action: 'create', ref: 'leaf', name: 'Plan Leaf' },
        { action: 'create', name: 'Plan Target', id: 'tag-plan-target' },
        { action: 'assign', tag: { ref: 'leaf' }, fileIds: ['file-plan'] },
        {
          action: 'merge',
          from: { ref: 'leaf' },
          to: 'tag-plan-target',
          addNameAsAlias: true,
        },
        { action: 'delete', tag: childId },
      ],
    });
    assert.equal(notifications, 2);
    const target = await tagById(adapter, 'tag-plan-target');
    assert.deepEqual(target?.aliases, ['Plan Leaf']);
    assert.deepEqual(target?.impliedTags, []);
    assert.equal(await tagById(adapter, childId), undefined);
    const movedFileTags = await adapter.database
      .selectFrom('fileTags')
      .select(['fileId', 'tagId'])
      .execute();
    assert.deepEqual(movedFileTags, [{ fileId: 'file-plan', tagId: 'tag-plan-target' }]);
  } finally {
    await adapter?.close();
    fixture.cleanup();
  }
});


test('refuses tag mutations on legacy databases, read-only adapters and closed adapters', async () => {
  const legacyFixture = createAllusionFixture({ writeGrant: false });
  let legacy: BackendAdapter | undefined;
  try {
    legacy = await openBackendAdapter(fixtureConfig(legacyFixture));
    await assert.rejects(legacy.createTag({ name: 'Legacy' }), /write: legacy-database/);
  } finally {
    await legacy?.close();
    legacyFixture.cleanup();
  }

  const readOnlyFixture = createAllusionFixture();
  let readOnly: BackendAdapter | undefined;
  try {
    readOnly = await openBackendAdapter(fixtureConfig(readOnlyFixture, true));
    await assert.rejects(
      readOnly.createTag({ name: 'Read Only' }),
      /write: read-only/,
    );
  } finally {
    await readOnly?.close();
    readOnlyFixture.cleanup();
  }

  const closedFixture = createAllusionFixture();
  let closed: BackendAdapter | undefined;
  try {
    closed = await openBackendAdapter(fixtureConfig(closedFixture));
    await closed.close();
    await assert.rejects(closed.createTag({ name: 'Closed' }), /backend: closed/);
    await assert.rejects(closed.applyTagPlan({ actions: [] }), /backend: closed/);
  } finally {
    await closed?.close();
    closedFixture.cleanup();
  }
});