import type { Kysely, Selectable } from 'kysely';

import type { ID } from '../../../vendor/allusion/api/id.ts';
import {
  ROOT_LOCATIONS_TAG_ID,
  ROOT_TAG_ID,
  type TagDTO,
} from '../../../vendor/allusion/api/tag.ts';
import type { AllusionDB_SQL, Tags } from '../../../vendor/allusion/backend/schemaTypes.ts';
import { deserializeBoolean, deserializeDate } from '../../../vendor/allusion/backend/schemaTypes.ts';

export const SYSTEM_TAG_IDS = new Set<ID>([ROOT_TAG_ID, ROOT_LOCATIONS_TAG_ID]);

export type TagRow = Selectable<Tags>;

export interface TagPathNode {
  id: ID;
  name: string;
}

export interface TagWithPath extends TagDTO {
  parentId: ID | null;
  impliedByTags: ID[];
  path: TagPathNode[];
  depth: number;
}

export interface TagState {
  tags: Map<ID, TagRow>;
  parentByChild: Map<ID, ID>;
  childrenByParent: Map<ID, ID[]>;
  impliedByTag: Map<ID, ID[]>;
  impliedByTarget: Map<ID, ID[]>;
  implications: Array<{ tagId: ID; impliedTagId: ID }>;
  aliasesByTag: Map<ID, string[]>;
}

/** Normalizes tag names and aliases for collision checks. */
export function normalizeBase(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function readTagError(code: string, detail?: string): Error {
  return new Error(detail ? `read: ${code}: ${detail}` : `read: ${code}`);
}

export function clampOption(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.trunc(numeric)));
}

export function truncateText(value: unknown, maxLength: number): string {
  const text = String(value ?? '');
  if (maxLength <= 0) {
    return '';
  }
  if (text.length <= maxLength) {
    return text;
  }
  if (maxLength <= 3) {
    return text.slice(0, maxLength);
  }
  return `${text.slice(0, maxLength - 3)}...`;
}

export function formatTagPath(pathMap: Map<ID, TagPathNode[]>, id: ID): string {
  return (pathMap.get(id) ?? []).map((node) => node.name).join('/');
}

export function pushToMap(map: Map<ID, ID[]>, key: ID, value: ID): void {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
}

/** Loads the tag rows and relation tables used by tag queries and mutations. */
export async function loadTagState(db: Kysely<AllusionDB_SQL>): Promise<TagState> {
  const [tagRows, subTagRows, implicationRows, aliasRows] = await Promise.all([
    db.selectFrom('tags').selectAll('tags').execute(),
    db
      .selectFrom('subTags')
      .select(['tagId', 'subTagId', 'idx'])
      .orderBy('tagId')
      .orderBy('idx')
      .orderBy('subTagId')
      .execute(),
    db
      .selectFrom('tagImplications')
      .select(['tagId', 'impliedTagId'])
      .orderBy('tagId')
      .orderBy('impliedTagId')
      .execute(),
    db
      .selectFrom('tagAliases')
      .select(['tagId', 'alias'])
      .orderBy('tagId')
      .orderBy('alias')
      .execute(),
  ]);

  const tags = new Map<ID, TagRow>();
  const parentByChild = new Map<ID, ID>();
  const childrenByParent = new Map<ID, ID[]>();
  const impliedByTag = new Map<ID, ID[]>();
  const impliedByTarget = new Map<ID, ID[]>();
  const aliasesByTag = new Map<ID, string[]>();

  for (const row of tagRows) {
    tags.set(row.id, row);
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

/** Builds the root-to-tag path for every tag once, guarding against malformed cycles. */
export function buildTagPathMap(state: TagState): Map<ID, TagPathNode[]> {
  const pathMap = new Map<ID, TagPathNode[]>();

  function pathFor(id: ID, visiting: Set<ID>): TagPathNode[] {
    const cached = pathMap.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const row = state.tags.get(id);
    if (row === undefined || visiting.has(id)) {
      return [];
    }
    visiting.add(id);
    const parentId = state.parentByChild.get(id);
    const parentPath = parentId === undefined ? [] : pathFor(parentId, visiting);
    visiting.delete(id);
    const path = [...parentPath, { id: row.id, name: row.name }];
    pathMap.set(id, path);
    return path;
  }

  for (const id of state.tags.keys()) {
    pathFor(id, new Set());
  }
  return pathMap;
}

export function tagWithPath(
  row: TagRow,
  state: TagState,
  pathMap: Map<ID, TagPathNode[]>,
): TagWithPath {
  const path = pathMap.get(row.id) ?? [];
  return {
    id: row.id,
    name: row.name,
    dateAdded: deserializeDate(row.dateAdded),
    color: row.color,
    subTags: state.childrenByParent.get(row.id) ?? [],
    impliedTags: state.impliedByTag.get(row.id) ?? [],
    isHidden: deserializeBoolean(row.isHidden),
    isVisibleInherited: deserializeBoolean(row.isVisibleInherited),
    isHeader: deserializeBoolean(row.isHeader),
    aliases: state.aliasesByTag.get(row.id) ?? [],
    description: row.description,
    fileCount: row.fileCount,
    isFileCountDirty: deserializeBoolean(row.isFileCountDirty),
    parentId: state.parentByChild.get(row.id) ?? null,
    impliedByTags: state.impliedByTarget.get(row.id) ?? [],
    path,
    depth: Math.max(0, path.length - 1),
  };
}

/** Expands a tag to descendants and transitive tags that imply it, seed first. */
export function collectTagClosureIds(state: TagState, tagId: ID): ID[] {
  const seen = new Set<ID>([tagId]);
  const tagIds: ID[] = [tagId];
  const queue: ID[] = [tagId];
  let head = 0;
  while (head < queue.length) {
    const currentId = queue[head] as ID;
    head += 1;
    const nextIds = [
      ...(state.childrenByParent.get(currentId) ?? []),
      ...(state.impliedByTarget.get(currentId) ?? []),
    ];
    for (const nextId of nextIds) {
      if (!seen.has(nextId)) {
        seen.add(nextId);
        tagIds.push(nextId);
        queue.push(nextId);
      }
    }
  }
  return tagIds;
}

/**
 * Marks the tags and every related tag whose cached file count may depend on them
 * (ancestors and implication relatives), excluding system roots. Returns updated ids.
 */
export async function markRelatedTagsDirty(
  db: Kysely<AllusionDB_SQL>,
  seedIds: readonly ID[],
): Promise<ID[]> {
  const state = await loadTagState(db);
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
    await db
      .updateTable('tags')
      .set({ isFileCountDirty: 1 })
      .where('id', 'in', dirtyIds)
      .execute();
  }
  return dirtyIds;
}
