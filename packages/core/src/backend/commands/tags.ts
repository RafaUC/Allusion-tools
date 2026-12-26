import type { Kysely, Selectable } from 'kysely';

import { generateId, type ID } from '../../vendor/allusion/api/id.ts';
import {
  ROOT_LOCATIONS_TAG_ID,
  ROOT_TAG_ID,
  type TagDTO,
} from '../../vendor/allusion/api/tag.ts';
import type { FileDTO } from '../../vendor/allusion/api/file.ts';
import type { ConditionGroupDTO } from '../../vendor/allusion/api/data-storage-search.ts';
import type Backend from '../../vendor/allusion/backend/backend.ts';
import type { AllusionDB_SQL, Tags } from '../../vendor/allusion/backend/schemaTypes.ts';

const SYSTEM_TAG_IDS = new Set<ID>([ROOT_TAG_ID, ROOT_LOCATIONS_TAG_ID]);

export interface TagCreateInput {
  id?: ID;
  name: string;
  parentId?: ID;
  index?: number;
  aliases?: readonly string[];
  impliedTagIds?: readonly ID[];
  color?: string;
  description?: string;
  isHidden?: boolean;
  isHeader?: boolean;
  isVisibleInherited?: boolean;
}

export interface TagUpdateInput {
  name?: string;
  aliases?: readonly string[];
  impliedTagIds?: readonly ID[];
  color?: string;
  description?: string;
  isHidden?: boolean;
  isHeader?: boolean;
  isVisibleInherited?: boolean;
}

export interface TagMoveInput {
  parentId: ID;
  index?: number;
}

export interface TagMergeInput {
  from: ID;
  to: ID;
  addNameAsAlias?: boolean;
}

export interface RecountTagsOptions {
  ids?: readonly ID[];
  onlyDirty?: boolean;
}

export interface RecountTagResult {
  id: ID;
  name: string;
  fileCount: number;
}

export interface RecountTagsResult {
  updatedCount: number;
  tags: RecountTagResult[];
}

export type TagPlanRef = ID | { ref: string };

export interface TagPlanCreateAction extends Omit<TagCreateInput, 'parentId' | 'impliedTagIds'> {
  action: 'create';
  ref?: string;
  parentId?: TagPlanRef;
  impliedTagIds?: readonly TagPlanRef[];
}

export interface TagPlanUpdateAction extends Omit<TagUpdateInput, 'impliedTagIds'> {
  action: 'update';
  tag: TagPlanRef;
  impliedTagIds?: readonly TagPlanRef[];
}

export interface TagPlanMoveAction {
  action: 'move';
  tag: TagPlanRef;
  parentId: TagPlanRef;
  index?: number;
}

export interface TagPlanDeleteAction {
  action: 'delete';
  tag: TagPlanRef;
}

export interface TagPlanMergeAction {
  action: 'merge';
  from: TagPlanRef;
  to: TagPlanRef;
  addNameAsAlias?: boolean;
}

export interface TagPlanAssignAction {
  action: 'assign';
  tag: TagPlanRef;
  fileIds: readonly ID[];
}

export interface TagPlanRemoveAction {
  action: 'remove';
  tag: TagPlanRef;
  fileIds: readonly ID[];
}

export interface TagPlanRecountAction {
  action: 'recount';
  ids?: readonly TagPlanRef[];
  onlyDirty?: boolean;
}

export type TagPlanAction =
  | TagPlanCreateAction
  | TagPlanUpdateAction
  | TagPlanMoveAction
  | TagPlanDeleteAction
  | TagPlanMergeAction
  | TagPlanAssignAction
  | TagPlanRemoveAction
  | TagPlanRecountAction;

export interface ApplyTagPlanInput {
  actions: readonly TagPlanAction[];
  dryRun?: boolean;
}

export type TagPlanActionResult =
  | { index: number; action: 'create'; tagId: ID; ref?: string; tag: TagDTO }
  | { index: number; action: 'update'; tagId: ID; tag: TagDTO }
  | { index: number; action: 'move'; tagId: ID; parentId: ID; tag: TagDTO }
  | { index: number; action: 'delete'; tagId: ID }
  | { index: number; action: 'merge'; fromId: ID; toId: ID; tag: TagDTO }
  | { index: number; action: 'assign' | 'remove'; tagId: ID; fileIds: ID[] }
  | { index: number; action: 'recount'; updatedCount: number; tags: RecountTagResult[] };

export interface TagPlanResult {
  dryRun: boolean;
  applied: boolean;
  actionCount: number;
  actions: TagPlanActionResult[];
}

type TagRow = Selectable<Tags>;

interface TagState {
  tags: Map<ID, TagRow>;
  parentByChild: Map<ID, ID>;
  childrenByParent: Map<ID, ID[]>;
  impliedByTag: Map<ID, ID[]>;
  impliedByTarget: Map<ID, ID[]>;
  implications: Array<{ tagId: ID; impliedTagId: ID }>;
  aliasesByTag: Map<ID, string[]>;
}

function tagError(code: string, detail?: string): Error {
  return new Error(detail ? `write: ${code}: ${detail}` : `write: ${code}`);
}

function normalizeBase(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw tagError('invalid-input', `${field} must be a non-empty string`);
  }
  return value;
}

function assertId(value: unknown, field: string): ID {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw tagError('invalid-input', `${field} must be a valid tag id`);
  }
  return value;
}

function assertBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw tagError('invalid-input', `${field} must be a boolean`);
  }
  return value;
}

function assertString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw tagError('invalid-input', `${field} must be a string`);
  }
  return value;
}

function cleanName(value: unknown, field = 'name'): string {
  const raw = assertNonEmptyString(value, field).trim();
  if (raw.length === 0) {
    throw tagError('invalid-input', `${field} must be a non-empty string`);
  }
  return raw;
}

function cleanAliases(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw tagError('invalid-input', 'aliases must be an array of strings');
  }
  const aliases: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw tagError('invalid-input', 'aliases must be strings');
    }
    const alias = entry.trim();
    if (alias.length === 0) {
      continue;
    }
    const key = normalizeBase(alias);
    if (!seen.has(key)) {
      seen.add(key);
      aliases.push(alias);
    }
  }
  return aliases;
}

function cleanImpliedIds(value: unknown): ID[] {
  if (!Array.isArray(value)) {
    throw tagError('invalid-input', 'impliedTagIds must be an array of tag ids');
  }
  return value.map((entry, index) => assertId(entry, `impliedTagIds[${index}]`));
}

function cleanFileIds(value: unknown): ID[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw tagError('invalid-input', 'fileIds must be a non-empty array of file ids');
  }
  const fileIds: ID[] = [];
  const seen = new Set<ID>();
  for (const [index, entry] of value.entries()) {
    const id = assertId(entry, `fileIds[${index}]`);
    if (!seen.has(id)) {
      seen.add(id);
      fileIds.push(id);
    }
  }
  return fileIds;
}

function pushToMap(map: Map<ID, ID[]>, key: ID, value: ID): void {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
}

async function loadTagState(trx: Kysely<AllusionDB_SQL>): Promise<TagState> {
  const [tagRows, subTagRows, implicationRows, aliasRows] = await Promise.all([
    trx
      .selectFrom('tags')
      .select([
        'id',
        'name',
        'dateAdded',
        'color',
        'isHidden',
        'isVisibleInherited',
        'isHeader',
        'description',
        'fileCount',
        'isFileCountDirty',
      ])
      .execute(),
    trx
      .selectFrom('subTags')
      .select(['tagId', 'subTagId', 'idx'])
      .orderBy('tagId')
      .orderBy('idx')
      .execute(),
    trx
      .selectFrom('tagImplications')
      .select(['tagId', 'impliedTagId'])
      .execute(),
    trx
      .selectFrom('tagAliases')
      .select(['tagId', 'alias'])
      .execute(),
  ]);

  const tags = new Map<ID, TagRow>();
  const parentByChild = new Map<ID, ID>();
  const childrenByParent = new Map<ID, ID[]>();
  const impliedByTag = new Map<ID, ID[]>();
  const impliedByTarget = new Map<ID, ID[]>();
  const aliasesByTag = new Map<ID, string[]>();

  for (const row of tagRows) {
    tags.set(row.id, row as TagRow);
  }
  for (const row of subTagRows) {
    parentByChild.set(row.subTagId, row.tagId);
    pushToMap(childrenByParent, row.tagId, row.subTagId);
  }
  for (const row of implicationRows) {
    pushToMap(impliedByTag, row.tagId, row.impliedTagId);
    pushToMap(impliedByTarget, row.impliedTagId, row.tagId);
  }
  for (const row of aliasRows) {
    pushToMap(aliasesByTag, row.tagId, row.alias);
  }

  return {
    tags,
    parentByChild,
    childrenByParent,
    impliedByTag,
    impliedByTarget,
    implications: implicationRows.map((row) => ({
      tagId: row.tagId,
      impliedTagId: row.impliedTagId,
    })),
    aliasesByTag,
  };
}

function assertNoTagTermCollisions(
  state: TagState,
  candidates: readonly { kind: 'name' | 'alias'; value: string }[],
  excludeTagIds: ReadonlySet<ID>,
): void {
  const existing = new Map<string, { tagId: ID; term: string }>();
  for (const tag of state.tags.values()) {
    if (excludeTagIds.has(tag.id)) {
      continue;
    }
    const terms = [tag.name, ...(state.aliasesByTag.get(tag.id) ?? [])];
    for (const term of terms) {
      const key = normalizeBase(term);
      if (key.length > 0 && !existing.has(key)) {
        existing.set(key, { tagId: tag.id, term });
      }
    }
  }

  for (const candidate of candidates) {
    const key = normalizeBase(candidate.value);
    const collision = existing.get(key);
    if (collision !== undefined) {
      const code =
        candidate.kind === 'name' ? 'tag-name-collision' : 'tag-alias-collision';
      throw tagError(
        code,
        `"${candidate.value}" conflicts with tag "${collision.tagId}" (${collision.term})`,
      );
    }
  }
}

function assertMutableTag(state: TagState, tagId: ID): TagRow {
  if (SYSTEM_TAG_IDS.has(tagId)) {
    throw tagError('system-tag', tagId);
  }
  const tag = state.tags.get(tagId);
  if (tag === undefined) {
    throw tagError('tag-not-found', tagId);
  }
  return tag;
}

function addEdge(adjacency: Map<ID, Set<ID>>, from: ID, to: ID): void {
  let targets = adjacency.get(from);
  if (targets === undefined) {
    targets = new Set();
    adjacency.set(from, targets);
  }
  targets.add(to);
}

function buildCombinedAdjacency(
  state: TagState,
  options: { omitImplicationsFrom?: ID; omitHierarchyChild?: ID } = {},
): Map<ID, Set<ID>> {
  const adjacency = new Map<ID, Set<ID>>();
  for (const [childId, parentId] of state.parentByChild) {
    if (childId !== options.omitHierarchyChild) {
      addEdge(adjacency, childId, parentId);
    }
  }
  for (const row of state.implications) {
    if (row.tagId !== options.omitImplicationsFrom) {
      addEdge(adjacency, row.tagId, row.impliedTagId);
    }
  }
  return adjacency;
}

function hasPath(adjacency: Map<ID, Set<ID>>, from: ID, to: ID): boolean {
  if (from === to) {
    return true;
  }
  const visited = new Set<ID>();
  const queue: ID[] = [from];
  let head = 0;
  while (head < queue.length) {
    const current = queue[head] as ID;
    head += 1;
    for (const next of adjacency.get(current) ?? []) {
      if (next === to) {
        return true;
      }
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

function assertAcyclicGraph(adjacency: Map<ID, Set<ID>>, code: string): void {
  const nodes = new Set<ID>();
  for (const [from, targets] of adjacency) {
    nodes.add(from);
    for (const target of targets) {
      nodes.add(target);
    }
  }
  const indegree = new Map<ID, number>();
  for (const node of nodes) {
    indegree.set(node, 0);
  }
  for (const targets of adjacency.values()) {
    for (const target of targets) {
      indegree.set(target, (indegree.get(target) ?? 0) + 1);
    }
  }
  const queue: ID[] = [];
  for (const [node, degree] of indegree) {
    if (degree === 0) {
      queue.push(node);
    }
  }
  let head = 0;
  let processed = 0;
  while (head < queue.length) {
    const node = queue[head] as ID;
    head += 1;
    processed += 1;
    for (const target of adjacency.get(node) ?? []) {
      const next = (indegree.get(target) ?? 0) - 1;
      indegree.set(target, next);
      if (next === 0) {
        queue.push(target);
      }
    }
  }
  if (processed !== nodes.size) {
    throw tagError(code, 'combined hierarchy and implication relations would cycle');
  }
}

function validateReplacementImplications(
  state: TagState,
  tagId: ID,
  impliedTagIds: readonly ID[],
): void {
  const adjacency = buildCombinedAdjacency(state, { omitImplicationsFrom: tagId });
  for (const targetId of impliedTagIds) {
    if (targetId === tagId) {
      throw tagError('implication-self', tagId);
    }
    if (SYSTEM_TAG_IDS.has(targetId)) {
      throw tagError('system-tag', targetId);
    }
    if (!state.tags.has(targetId)) {
      throw tagError('tag-not-found', targetId);
    }
    if (hasPath(adjacency, tagId, targetId)) {
      throw tagError(
        'already-implied',
        `tag "${tagId}" already implies "${targetId}"`,
      );
    }
    if (hasPath(adjacency, targetId, tagId)) {
      throw tagError(
        'implication-cycle',
        `implying "${targetId}" from "${tagId}" would create a cycle`,
      );
    }
    addEdge(adjacency, tagId, targetId);
  }
  assertAcyclicGraph(adjacency, 'implication-cycle');
}

function nextPlacementPosition(index: unknown, siblingCount: number): number {
  if (index === undefined) {
    return siblingCount;
  }
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
    throw tagError('invalid-index', String(index));
  }
  return Math.min(index, siblingCount);
}

async function placeTagInHierarchy(
  trx: Kysely<AllusionDB_SQL>,
  childId: ID,
  parentId: ID,
  index: number | undefined,
): Promise<void> {
  await trx.deleteFrom('subTags').where('subTagId', '=', childId).execute();
  const siblings = await trx
    .selectFrom('subTags')
    .select(['subTagId', 'idx'])
    .where('tagId', '=', parentId)
    .where('subTagId', '!=', childId)
    .orderBy('idx')
    .execute();
  const position = nextPlacementPosition(index, siblings.length);
  const orderedIds = siblings.map((row) => row.subTagId);
  orderedIds.splice(position, 0, childId);

  for (const [positionIndex, siblingId] of orderedIds.entries()) {
    if (siblingId === childId) {
      continue;
    }
    const sibling = siblings.find((row) => row.subTagId === siblingId);
    if (sibling !== undefined && sibling.idx !== positionIndex) {
      await trx
        .updateTable('subTags')
        .set({ idx: positionIndex })
        .where('tagId', '=', parentId)
        .where('subTagId', '=', siblingId)
        .execute();
    }
  }

  await trx
    .insertInto('subTags')
    .values({ tagId: parentId, subTagId: childId, idx: position })
    .execute();
}

async function markRelatedTagsDirty(
  trx: Kysely<AllusionDB_SQL>,
  seedIds: readonly ID[],
): Promise<void> {
  const state = await loadTagState(trx);
  const affected = new Set<ID>();
  const queue = seedIds.filter((id) => state.tags.has(id));
  let head = 0;
  while (head < queue.length) {
    const id = queue[head] as ID;
    head += 1;
    if (affected.has(id)) {
      continue;
    }
    affected.add(id);
    const parentId = state.parentByChild.get(id);
    if (parentId !== undefined && !affected.has(parentId)) {
      queue.push(parentId);
    }
    for (const impliedId of state.impliedByTag.get(id) ?? []) {
      if (!affected.has(impliedId)) {
        queue.push(impliedId);
      }
    }
    for (const implyingId of state.impliedByTarget.get(id) ?? []) {
      if (!affected.has(implyingId)) {
        queue.push(implyingId);
      }
    }
  }

  const dirtyIds = Array.from(affected).filter(
    (id) => !SYSTEM_TAG_IDS.has(id) && state.tags.has(id),
  );
  if (dirtyIds.length > 0) {
    await trx
      .updateTable('tags')
      .set({ isFileCountDirty: 1 })
      .where('id', 'in', dirtyIds)
      .execute();
  }
}

async function fetchTagDto(
  backend: Backend,
  tagId: ID,
): Promise<TagDTO> {
  const tags = await backend.fetchTags([tagId]);
  const tag = tags[0];
  if (tag === undefined) {
    throw tagError('tag-not-found', tagId);
  }
  return tag;
}

export async function createTagInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  input: TagCreateInput,
): Promise<TagDTO> {
  const name = cleanName(input.name);
  const tagId = input.id === undefined ? generateId() : assertId(input.id, 'id');
  const aliases = input.aliases === undefined ? [] : cleanAliases(input.aliases);
  const impliedTagIds =
    input.impliedTagIds === undefined ? [] : cleanImpliedIds(input.impliedTagIds);
  const parentId =
    input.parentId === undefined
      ? ROOT_TAG_ID
      : assertId(input.parentId, 'parentId');

  if (input.color !== undefined) {
    assertString(input.color, 'color');
  }
  if (input.description !== undefined) {
    assertString(input.description, 'description');
  }
  if (input.isHidden !== undefined) {
    assertBoolean(input.isHidden, 'isHidden');
  }
  if (input.isHeader !== undefined) {
    assertBoolean(input.isHeader, 'isHeader');
  }
  if (input.isVisibleInherited !== undefined) {
    assertBoolean(input.isVisibleInherited, 'isVisibleInherited');
  }

  const state = await loadTagState(trx);
  if (state.tags.has(tagId) || SYSTEM_TAG_IDS.has(tagId)) {
    throw tagError('tag-exists', tagId);
  }
  if (tagId === parentId) {
    throw tagError('hierarchy-cycle', tagId);
  }
  if (!state.tags.has(parentId)) {
    throw tagError('tag-not-found', `parent "${parentId}"`);
  }
  assertNoTagTermCollisions(
    state,
    [
      { kind: 'name', value: name },
      ...aliases.map((alias) => ({ kind: 'alias' as const, value: alias })),
    ],
    new Set(),
  );

  const adjacency = buildCombinedAdjacency(state);
  addEdge(adjacency, tagId, parentId);
  const validatedImplied: ID[] = [];
  for (const targetId of impliedTagIds) {
    if (targetId === tagId) {
      throw tagError('implication-self', tagId);
    }
    if (SYSTEM_TAG_IDS.has(targetId)) {
      throw tagError('system-tag', targetId);
    }
    if (!state.tags.has(targetId)) {
      throw tagError('tag-not-found', targetId);
    }
    if (hasPath(adjacency, tagId, targetId)) {
      throw tagError(
        'already-implied',
        `tag "${tagId}" already implies "${targetId}"`,
      );
    }
    if (hasPath(adjacency, targetId, tagId)) {
      throw tagError(
        'implication-cycle',
        `implying "${targetId}" from "${tagId}" would create a cycle`,
      );
    }
    addEdge(adjacency, tagId, targetId);
    validatedImplied.push(targetId);
  }
  assertAcyclicGraph(adjacency, 'implication-cycle');

  const tag: TagDTO = {
    id: tagId,
    name,
    dateAdded: new Date(),
    color: input.color ?? 'inherit',
    subTags: [],
    impliedTags: validatedImplied,
    isHidden: input.isHidden ?? false,
    isVisibleInherited: input.isVisibleInherited ?? true,
    isHeader: input.isHeader ?? false,
    aliases,
    description: input.description ?? '',
    fileCount: 0,
    isFileCountDirty: true,
  };

  await backend.upsertTag(tag);
  await placeTagInHierarchy(trx, tagId, parentId, input.index);
  await markRelatedTagsDirty(trx, [tagId]);
  return fetchTagDto(backend, tagId);
}

export async function updateTagInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  tagId: ID,
  input: TagUpdateInput,
): Promise<TagDTO> {
  const safeTagId = assertId(tagId, 'tagId');
  if (input.name !== undefined) {
    assertString(input.name, 'name');
  }
  if (input.color !== undefined) {
    assertString(input.color, 'color');
  }
  if (input.description !== undefined) {
    assertString(input.description, 'description');
  }
  if (input.isHidden !== undefined) {
    assertBoolean(input.isHidden, 'isHidden');
  }
  if (input.isHeader !== undefined) {
    assertBoolean(input.isHeader, 'isHeader');
  }
  if (input.isVisibleInherited !== undefined) {
    assertBoolean(input.isVisibleInherited, 'isVisibleInherited');
  }

  const state = await loadTagState(trx);
  assertMutableTag(state, safeTagId);

  const nextName = input.name === undefined ? undefined : cleanName(input.name);
  const nextAliases =
    input.aliases === undefined ? undefined : cleanAliases(input.aliases);
  const nextImplied =
    input.impliedTagIds === undefined
      ? undefined
      : cleanImpliedIds(input.impliedTagIds);

  const collisions: Array<{ kind: 'name' | 'alias'; value: string }> = [];
  if (nextName !== undefined) {
    collisions.push({ kind: 'name', value: nextName });
  }
  if (nextAliases !== undefined) {
    for (const alias of nextAliases) {
      collisions.push({ kind: 'alias', value: alias });
    }
  }
  if (collisions.length > 0) {
    assertNoTagTermCollisions(state, collisions, new Set([safeTagId]));
  }
  if (nextImplied !== undefined) {
    validateReplacementImplications(state, safeTagId, nextImplied);
  }

  const current = await fetchTagDto(backend, safeTagId);
  const next: TagDTO = {
    ...current,
    ...(nextName === undefined ? {} : { name: nextName }),
    ...(input.color === undefined ? {} : { color: input.color }),
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.isHidden === undefined ? {} : { isHidden: input.isHidden }),
    ...(input.isHeader === undefined ? {} : { isHeader: input.isHeader }),
    ...(input.isVisibleInherited === undefined
      ? {}
      : { isVisibleInherited: input.isVisibleInherited }),
    ...(nextAliases === undefined ? {} : { aliases: nextAliases }),
    ...(nextImplied === undefined ? {} : { impliedTags: nextImplied }),
  };

  await backend.upsertTag(next);
  await markRelatedTagsDirty(trx, [safeTagId]);
  return fetchTagDto(backend, safeTagId);
}

export async function moveTagInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  tagId: ID,
  input: TagMoveInput,
): Promise<TagDTO> {
  const safeTagId = assertId(tagId, 'tagId');
  const parentId = assertId(input.parentId, 'parentId');
  const state = await loadTagState(trx);
  assertMutableTag(state, safeTagId);
  if (!state.tags.has(parentId)) {
    throw tagError('tag-not-found', `parent "${parentId}"`);
  }
  if (parentId === safeTagId) {
    throw tagError('hierarchy-cycle', safeTagId);
  }

  const adjacency = buildCombinedAdjacency(state, { omitHierarchyChild: safeTagId });
  if (hasPath(adjacency, parentId, safeTagId)) {
    throw tagError(
      'hierarchy-cycle',
      `placing "${safeTagId}" under "${parentId}" would create a cycle`,
    );
  }
  addEdge(adjacency, safeTagId, parentId);
  assertAcyclicGraph(adjacency, 'hierarchy-cycle');

  await placeTagInHierarchy(trx, safeTagId, parentId, input.index);
  await markRelatedTagsDirty(trx, [safeTagId]);
  return fetchTagDto(backend, safeTagId);
}

export async function deleteTagInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  tagId: ID,
): Promise<void> {
  const safeTagId = assertId(tagId, 'tagId');
  const state = await loadTagState(trx);
  assertMutableTag(state, safeTagId);

  const targetIds: ID[] = [];
  const queue: ID[] = [safeTagId];
  const seen = new Set<ID>();
  let head = 0;
  while (head < queue.length) {
    const id = queue[head] as ID;
    head += 1;
    if (seen.has(id)) {
      continue;
    }
    if (SYSTEM_TAG_IDS.has(id)) {
      throw tagError('system-tag', id);
    }
    seen.add(id);
    if (state.tags.has(id)) {
      targetIds.push(id);
    }
    for (const childId of state.childrenByParent.get(id) ?? []) {
      if (!seen.has(childId)) {
        queue.push(childId);
      }
    }
  }

  const targetSet = new Set(targetIds);
  const dirtySeeds = new Set<ID>();
  for (const targetId of targetIds) {
    const parentId = state.parentByChild.get(targetId);
    if (parentId !== undefined && !targetSet.has(parentId) && !SYSTEM_TAG_IDS.has(parentId)) {
      dirtySeeds.add(parentId);
    }
    for (const relatedId of [
      ...(state.impliedByTag.get(targetId) ?? []),
      ...(state.impliedByTarget.get(targetId) ?? []),
    ]) {
      if (!targetSet.has(relatedId) && !SYSTEM_TAG_IDS.has(relatedId)) {
        dirtySeeds.add(relatedId);
      }
    }
  }

  await backend.removeTags(targetIds);
  if (dirtySeeds.size > 0) {
    await markRelatedTagsDirty(trx, Array.from(dirtySeeds));
  }
}

export async function mergeTagsInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  input: TagMergeInput,
): Promise<TagDTO> {
  const fromId = assertId(input.from, 'from');
  const toId = assertId(input.to, 'to');
  if (input.addNameAsAlias !== undefined) {
    assertBoolean(input.addNameAsAlias, 'addNameAsAlias');
  }
  const state = await loadTagState(trx);
  const from = assertMutableTag(state, fromId);
  assertMutableTag(state, toId);
  if (fromId === toId) {
    throw tagError('merge-self', fromId);
  }
  if ((state.childrenByParent.get(fromId) ?? []).length > 0) {
    throw tagError('merge-children', fromId);
  }

  const sourceAliases = state.aliasesByTag.get(fromId) ?? [];
  const incomingAliases = cleanAliases([
    ...sourceAliases,
    ...(input.addNameAsAlias === true ? [from.name] : []),
  ]);
  assertNoTagTermCollisions(
    state,
    incomingAliases.map((alias) => ({ kind: 'alias' as const, value: alias })),
    new Set([fromId, toId]),
  );

  const existingTargetAliases = state.aliasesByTag.get(toId) ?? [];
  const target = state.tags.get(toId) as TagRow;
  const targetKeys = new Set(
    [target.name, ...existingTargetAliases].map((term) => normalizeBase(term)),
  );
  const aliasesToInsert = incomingAliases.filter((alias) => {
    const key = normalizeBase(alias);
    if (targetKeys.has(key)) {
      return false;
    }
    targetKeys.add(key);
    return true;
  });

  const finalImplications = new Set<string>();
  const finalPairs: Array<{ tagId: ID; impliedTagId: ID }> = [];
  const addPair = (tagId: ID, impliedTagId: ID): void => {
    if (tagId === impliedTagId || tagId === fromId || impliedTagId === fromId) {
      return;
    }
    const key = `${tagId}\u0000${impliedTagId}`;
    if (!finalImplications.has(key)) {
      finalImplications.add(key);
      finalPairs.push({ tagId, impliedTagId });
    }
  };
  for (const row of state.implications) {
    addPair(
      row.tagId === fromId ? toId : row.tagId,
      row.impliedTagId === fromId ? toId : row.impliedTagId,
    );
  }

  await trx
    .deleteFrom('tagImplications')
    .where((eb) =>
      eb.or([
        eb('tagId', '=', fromId),
        eb('tagId', '=', toId),
        eb('impliedTagId', '=', fromId),
        eb('impliedTagId', '=', toId),
      ]),
    )
    .execute();
  const targetPairs = finalPairs.filter(
    (row) => row.tagId === toId || row.impliedTagId === toId,
  );
  if (targetPairs.length > 0) {
    await trx
      .insertInto('tagImplications')
      .values(targetPairs)
      .onConflict((oc) => oc.columns(['tagId', 'impliedTagId']).doNothing())
      .execute();
  }
  if (aliasesToInsert.length > 0) {
    await trx
      .insertInto('tagAliases')
      .values(aliasesToInsert.map((alias) => ({ tagId: toId, alias })))
      .onConflict((oc) => oc.columns(['tagId', 'alias']).doNothing())
      .execute();
  }

  await backend.mergeTags(fromId, toId);
  await markRelatedTagsDirty(trx, [toId]);
  return fetchTagDto(backend, toId);
}

async function assertFilesExist(trx: Kysely<AllusionDB_SQL>, fileIds: readonly ID[]): Promise<void> {
  const rows = await trx
    .selectFrom('files')
    .select('id')
    .where('id', 'in', [...fileIds])
    .execute();
  const existing = new Set(rows.map((row) => row.id));
  const missing = fileIds.filter((id) => !existing.has(id));
  if (missing.length > 0) {
    throw tagError('file-not-found', missing.join(', '));
  }
}

function explicitFileCriteria(fileIds: readonly ID[]): ConditionGroupDTO<FileDTO> {
  return {
    conjunction: 'or',
    children: fileIds.map((fileId) => ({
      key: 'id',
      operator: 'equals',
      value: fileId,
      valueType: 'string',
    })),
  };
}

function assertVendorSafeTagId(tagId: ID): void {
  if (tagId.includes("'") || tagId.includes('\u0000')) {
    throw tagError('invalid-tag-id', tagId);
  }
}

export async function assignTagToFilesInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  tagId: ID,
  fileIdsInput: readonly ID[],
): Promise<void> {
  const safeTagId = assertId(tagId, 'tagId');
  const fileIds = cleanFileIds(fileIdsInput);
  const state = await loadTagState(trx);
  assertMutableTag(state, safeTagId);
  assertVendorSafeTagId(safeTagId);
  await assertFilesExist(trx, fileIds);
  await backend.addTagsToFiles([safeTagId], explicitFileCriteria(fileIds));
  await markRelatedTagsDirty(trx, [safeTagId]);
}

export async function removeTagFromFilesInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  tagId: ID,
  fileIdsInput: readonly ID[],
): Promise<void> {
  const safeTagId = assertId(tagId, 'tagId');
  const fileIds = cleanFileIds(fileIdsInput);
  const state = await loadTagState(trx);
  assertMutableTag(state, safeTagId);
  assertVendorSafeTagId(safeTagId);
  await assertFilesExist(trx, fileIds);
  await backend.removeTagsFromFiles([safeTagId], explicitFileCriteria(fileIds));
  await markRelatedTagsDirty(trx, [safeTagId]);
}

export async function recountTagsInTransaction(
  trx: Kysely<AllusionDB_SQL>,
  options: RecountTagsOptions = {},
): Promise<RecountTagsResult> {
  if (options.ids !== undefined && !Array.isArray(options.ids)) {
    throw tagError('invalid-input', 'ids must be an array of tag ids');
  }
  if (options.onlyDirty !== undefined) {
    assertBoolean(options.onlyDirty, 'onlyDirty');
  }
  const requestedIds =
    options.ids === undefined
      ? undefined
      : options.ids.map((id, index) => assertId(id, `ids[${index}]`));

  const [tagRows, explicitRows, state] = await Promise.all([
    trx.selectFrom('tags').select(['id', 'name', 'isFileCountDirty']).execute(),
    trx.selectFrom('fileTags').select(['tagId', 'fileId']).execute(),
    loadTagState(trx),
  ]);
  const locationRows = await trx
    .selectFrom('files')
    .innerJoin('locationNodes', 'locationNodes.path', 'files.directoryPath')
    .select(['locationNodes.id as tagId', 'files.id as fileId'])
    .execute();

  const allIds = tagRows.map((row) => row.id);
  const baseFiles = new Map<ID, Set<ID>>();
  for (const id of allIds) {
    baseFiles.set(id, new Set());
  }
  for (const row of explicitRows) {
    baseFiles.get(row.tagId)?.add(row.fileId);
  }
  for (const row of locationRows) {
    baseFiles.get(row.tagId)?.add(row.fileId);
  }

  const outgoing = new Map<ID, Set<ID>>();
  for (const [childId, parentId] of state.parentByChild) {
    addEdge(outgoing, childId, parentId);
  }
  for (const row of state.implications) {
    addEdge(outgoing, row.tagId, row.impliedTagId);
  }

  const merged = new Map<ID, Set<ID>>();
  for (const id of allIds) {
    merged.set(id, new Set(baseFiles.get(id) ?? []));
  }
  const queue = [...allIds];
  const queued = new Set(allIds);
  let head = 0;
  while (head < queue.length) {
    const sourceId = queue[head] as ID;
    head += 1;
    queued.delete(sourceId);
    const sourceFiles = merged.get(sourceId);
    if (sourceFiles === undefined || sourceFiles.size === 0) {
      continue;
    }
    for (const targetId of outgoing.get(sourceId) ?? []) {
      const targetFiles = merged.get(targetId);
      if (targetFiles === undefined) {
        continue;
      }
      let changed = false;
      for (const fileId of sourceFiles) {
        if (!targetFiles.has(fileId)) {
          targetFiles.add(fileId);
          changed = true;
        }
      }
      if (changed && !queued.has(targetId)) {
        queue.push(targetId);
        queued.add(targetId);
      }
    }
  }

  const wanted = requestedIds === undefined ? null : new Set(requestedIds);
  const updated: RecountTagResult[] = [];
  for (const row of tagRows) {
    if (wanted !== null && !wanted.has(row.id)) {
      continue;
    }
    if (options.onlyDirty === true && row.isFileCountDirty !== 1) {
      continue;
    }
    const fileCount = merged.get(row.id)?.size ?? 0;
    await trx
      .updateTable('tags')
      .set({ fileCount, isFileCountDirty: 0 })
      .where('id', '=', row.id)
      .execute();
    updated.push({ id: row.id, name: row.name, fileCount });
  }

  return { updatedCount: updated.length, tags: updated };
}

function resolvePlanRef(
  value: unknown,
  refs: Map<string, ID>,
  field: string,
): ID {
  if (typeof value === 'string') {
    return assertId(value, field);
  }
  if (typeof value === 'object' && value !== null && 'ref' in value) {
    const label = (value as { ref?: unknown }).ref;
    if (typeof label !== 'string' || label.length === 0) {
      throw tagError('invalid-input', `${field}.ref must be a non-empty string`);
    }
    const resolved = refs.get(label);
    if (resolved === undefined) {
      throw tagError('unknown-ref', `${field} references "${label}" before it is declared`);
    }
    return resolved;
  }
  throw tagError('invalid-input', `${field} must be a tag id or { ref }`);
}

function resolvePlanRefs(
  value: unknown,
  refs: Map<string, ID>,
  field: string,
): ID[] {
  if (!Array.isArray(value)) {
    throw tagError('invalid-input', `${field} must be an array`);
  }
  return value.map((entry, index) =>
    resolvePlanRef(entry, refs, `${field}[${index}]`),
  );
}

function planActionObject(value: unknown, index: number): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw tagError('invalid-input', `actions[${index}] must be an object`);
  }
  return value as Record<string, unknown>;
}

export async function applyTagPlanInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  input: ApplyTagPlanInput,
): Promise<TagPlanResult> {
  if (typeof input !== 'object' || input === null || !Array.isArray(input.actions)) {
    throw tagError('invalid-input', 'actions must be an array');
  }
  const actions = input.actions as readonly unknown[];
  const refs = new Map<string, ID>();
  const results: TagPlanActionResult[] = [];

  for (const [index, rawAction] of actions.entries()) {
    const action = planActionObject(rawAction, index);
    const kind = action.action;

    if (kind === 'create') {
      const ref = action.ref;
      if (ref !== undefined) {
        if (typeof ref !== 'string' || ref.length === 0) {
          throw tagError('invalid-input', `actions[${index}].ref must be a non-empty string`);
        }
        if (refs.has(ref)) {
          throw tagError('duplicate-ref', ref);
        }
      }
      const createInput: TagCreateInput = {
        ...(action.id === undefined ? {} : { id: action.id as ID }),
        name: action.name as string,
        ...(action.parentId === undefined
          ? {}
          : { parentId: resolvePlanRef(action.parentId, refs, `actions[${index}].parentId`) }),
        ...(action.index === undefined ? {} : { index: action.index as number }),
        ...(action.aliases === undefined
          ? {}
          : { aliases: action.aliases as readonly string[] }),
        ...(action.impliedTagIds === undefined
          ? {}
          : {
              impliedTagIds: resolvePlanRefs(
                action.impliedTagIds,
                refs,
                `actions[${index}].impliedTagIds`,
              ),
            }),
        ...(action.color === undefined ? {} : { color: action.color as string }),
        ...(action.description === undefined
          ? {}
          : { description: action.description as string }),
        ...(action.isHidden === undefined ? {} : { isHidden: action.isHidden as boolean }),
        ...(action.isHeader === undefined ? {} : { isHeader: action.isHeader as boolean }),
        ...(action.isVisibleInherited === undefined
          ? {}
          : { isVisibleInherited: action.isVisibleInherited as boolean }),
      };
      const tag = await createTagInTransaction(backend, trx, createInput);
      if (typeof ref === 'string') {
        refs.set(ref, tag.id);
      }
      results.push({
        index,
        action: 'create',
        tagId: tag.id,
        ...(typeof ref === 'string' ? { ref } : {}),
        tag,
      });
      continue;
    }

    if (kind === 'update') {
      const tagId = resolvePlanRef(action.tag, refs, `actions[${index}].tag`);
      const updateInput: TagUpdateInput = {
        ...(action.name === undefined ? {} : { name: action.name as string }),
        ...(action.aliases === undefined
          ? {}
          : { aliases: action.aliases as readonly string[] }),
        ...(action.impliedTagIds === undefined
          ? {}
          : {
              impliedTagIds: resolvePlanRefs(
                action.impliedTagIds,
                refs,
                `actions[${index}].impliedTagIds`,
              ),
            }),
        ...(action.color === undefined ? {} : { color: action.color as string }),
        ...(action.description === undefined
          ? {}
          : { description: action.description as string }),
        ...(action.isHidden === undefined ? {} : { isHidden: action.isHidden as boolean }),
        ...(action.isHeader === undefined ? {} : { isHeader: action.isHeader as boolean }),
        ...(action.isVisibleInherited === undefined
          ? {}
          : { isVisibleInherited: action.isVisibleInherited as boolean }),
      };
      const tag = await updateTagInTransaction(backend, trx, tagId, updateInput);
      results.push({ index, action: 'update', tagId, tag });
      continue;
    }

    if (kind === 'move') {
      const tagId = resolvePlanRef(action.tag, refs, `actions[${index}].tag`);
      const parentId = resolvePlanRef(
        action.parentId,
        refs,
        `actions[${index}].parentId`,
      );
      const tag = await moveTagInTransaction(backend, trx, tagId, {
        parentId,
        ...(action.index === undefined ? {} : { index: action.index as number }),
      });
      results.push({ index, action: 'move', tagId, parentId, tag });
      continue;
    }

    if (kind === 'delete') {
      const tagId = resolvePlanRef(action.tag, refs, `actions[${index}].tag`);
      await deleteTagInTransaction(backend, trx, tagId);
      results.push({ index, action: 'delete', tagId });
      continue;
    }

    if (kind === 'merge') {
      const fromId = resolvePlanRef(action.from, refs, `actions[${index}].from`);
      const toId = resolvePlanRef(action.to, refs, `actions[${index}].to`);
      const tag = await mergeTagsInTransaction(backend, trx, {
        from: fromId,
        to: toId,
        ...(action.addNameAsAlias === undefined
          ? {}
          : { addNameAsAlias: action.addNameAsAlias as boolean }),
      });
      results.push({ index, action: 'merge', fromId, toId, tag });
      continue;
    }

    if (kind === 'assign' || kind === 'remove') {
      const tagId = resolvePlanRef(action.tag, refs, `actions[${index}].tag`);
      const fileIds = cleanFileIds(action.fileIds);
      if (kind === 'assign') {
        await assignTagToFilesInTransaction(backend, trx, tagId, fileIds);
      } else {
        await removeTagFromFilesInTransaction(backend, trx, tagId, fileIds);
      }
      results.push({ index, action: kind, tagId, fileIds });
      continue;
    }

    if (kind === 'recount') {
      const ids =
        action.ids === undefined
          ? undefined
          : resolvePlanRefs(action.ids, refs, `actions[${index}].ids`);
      if (action.onlyDirty !== undefined) {
        assertBoolean(action.onlyDirty, `actions[${index}].onlyDirty`);
      }
      const recounted = await recountTagsInTransaction(trx, {
        ...(ids === undefined ? {} : { ids }),
        ...(action.onlyDirty === undefined
          ? {}
          : { onlyDirty: action.onlyDirty as boolean }),
      });
      results.push({
        index,
        action: 'recount',
        updatedCount: recounted.updatedCount,
        tags: recounted.tags,
      });
      continue;
    }

    throw tagError('invalid-action', String(kind));
  }

  const dryRun = input.dryRun === true;
  return {
    dryRun,
    applied: !dryRun,
    actionCount: actions.length,
    actions: results,
  };
}
