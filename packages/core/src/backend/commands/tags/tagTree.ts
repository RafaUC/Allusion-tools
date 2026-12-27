import type { Kysely } from 'kysely';

import type { ID } from '../../../vendor/allusion/api/id.ts';
import { ROOT_TAG_ID } from '../../../vendor/allusion/api/tag.ts';
import type { AllusionDB_SQL } from '../../../vendor/allusion/backend/schemaTypes.ts';
import {
  SYSTEM_TAG_IDS,
  buildTagPathMap,
  clampOption,
  formatTagPath,
  loadTagState,
  readTagError,
  tagWithPath,
  truncateText,
  type TagState,
  type TagWithPath,
} from './tagSnapshot.ts';

export interface ListTagsOptions {
  ids?: readonly ID[];
  nameContains?: string;
  descriptionContains?: string;
  parentId?: ID;
  underTagId?: ID;
  maxDepth?: number;
  includeSystem?: boolean;
  limit?: number;
  offset?: number;
}

export interface ListTagsResult {
  total: number;
  truncated: boolean;
  offset: number;
  tags: TagWithPath[];
}

export interface TagTreeOptions {
  rootId?: ID;
  maxDepth?: number;
}

export interface TagTreeNode {
  id: ID;
  name: string;
  color: string;
  description: string;
  aliases: string[];
  impliedTags: ID[];
  isHidden: boolean;
  isVisibleInherited: boolean;
  isHeader: boolean;
  fileCount: number;
  isFileCountDirty: boolean;
  subTags: TagTreeNode[];
  childrenTruncated?: boolean;
}

export interface TagTreeResult {
  root: TagTreeNode;
  maxDepth: number;
  totalNodes: number;
  truncated: boolean;
}

export interface TagOverviewOptions {
  rootId?: ID;
  maxDepth?: number;
  maxSiblingsPerParent?: number;
  maxResults?: number;
  includeSystem?: boolean;
  aliasLimit?: number;
  descriptionLength?: number;
}

export interface TagOverviewEntry {
  id: ID;
  name: string;
  path: string;
  depth: number;
  description: string;
  aliases: string[];
  childCount: number;
  fileCount: number;
  childrenSkipped?: boolean;
}

export interface SkippedLargeGroup {
  id: ID;
  path: string;
  childCount: number;
  depth: number;
}

export interface TagOverviewResult {
  rootId: ID;
  maxDepth: number;
  maxSiblingsPerParent: number;
  maxResults: number;
  totalEntries: number;
  truncated: boolean;
  entries: TagOverviewEntry[];
  skippedLargeGroups: SkippedLargeGroup[];
  skippedSystemCount: number;
}

function assertTagId(value: unknown, field: string): ID {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw readTagError('invalid-input', `${field} must be a non-empty tag id`);
  }
  return value;
}

function compareTagNames(left: TagWithPath, right: TagWithPath): number {
  return left.name.toLowerCase().localeCompare(right.name.toLowerCase()) || left.id.localeCompare(right.id);
}

function collectDescendantsWithDepth(
  rootId: ID,
  maxDepth: number,
  state: TagState,
): Map<ID, number> {
  const depthById = new Map<ID, number>([[rootId, 0]]);
  const queue: ID[] = [rootId];
  let head = 0;
  while (head < queue.length) {
    const id = queue[head] as ID;
    head += 1;
    const depth = depthById.get(id) ?? 0;
    if (depth >= maxDepth) {
      continue;
    }
    for (const childId of state.childrenByParent.get(id) ?? []) {
      if (!depthById.has(childId)) {
        depthById.set(childId, depth + 1);
        queue.push(childId);
      }
    }
  }
  return depthById;
}

/** Lists tags with hierarchy relations, paths, filters and pagination. */
export async function listTags(
  db: Kysely<AllusionDB_SQL>,
  options: ListTagsOptions = {},
): Promise<ListTagsResult> {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw readTagError('invalid-input', 'options must be an object');
  }
  if (options.parentId !== undefined && options.underTagId !== undefined) {
    throw readTagError('invalid-input', 'use either parentId or underTagId, not both');
  }
  if (options.ids !== undefined && !Array.isArray(options.ids)) {
    throw readTagError('invalid-input', 'ids must be an array of tag ids');
  }
  if (options.nameContains !== undefined && typeof options.nameContains !== 'string') {
    throw readTagError('invalid-input', 'nameContains must be a string');
  }
  if (
    options.descriptionContains !== undefined &&
    typeof options.descriptionContains !== 'string'
  ) {
    throw readTagError('invalid-input', 'descriptionContains must be a string');
  }

  const state = await loadTagState(db);
  const pathMap = buildTagPathMap(state);
  let tags = Array.from(state.tags.values())
    .map((row) => tagWithPath(row, state, pathMap))
    .sort(compareTagNames);

  if (options.ids !== undefined && options.ids.length > 0) {
    const wanted = new Set(options.ids.map((id, index) => assertTagId(id, `ids[${index}]`)));
    tags = tags.filter((tag) => wanted.has(tag.id));
  }
  if (options.includeSystem === false) {
    tags = tags.filter((tag) => !SYSTEM_TAG_IDS.has(tag.id));
  }
  if (options.parentId !== undefined) {
    const parentId = assertTagId(options.parentId, 'parentId');
    if (!state.tags.has(parentId)) {
      throw readTagError('tag-not-found', `parent "${parentId}"`);
    }
    tags = tags.filter((tag) => tag.parentId === parentId);
  }
  if (options.underTagId !== undefined) {
    const rootId = assertTagId(options.underTagId, 'underTagId');
    if (!state.tags.has(rootId)) {
      throw readTagError('tag-not-found', `root "${rootId}"`);
    }
    const maxDepth = clampOption(options.maxDepth, 100, 0, 1000);
    const depthById = collectDescendantsWithDepth(rootId, maxDepth, state);
    tags = tags
      .filter((tag) => depthById.has(tag.id))
      .map((tag) => ({ ...tag, depth: depthById.get(tag.id) ?? tag.depth }));
  }
  if (options.nameContains !== undefined) {
    const needle = options.nameContains.toLowerCase();
    tags = tags.filter(
      (tag) =>
        tag.name.toLowerCase().includes(needle) ||
        tag.aliases.some((alias) => alias.toLowerCase().includes(needle)),
    );
  }
  if (options.descriptionContains !== undefined) {
    const needle = options.descriptionContains.toLowerCase();
    tags = tags.filter((tag) => tag.description.toLowerCase().includes(needle));
  }

  const limit = clampOption(options.limit, 500, 1, 5000);
  const offset = clampOption(options.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  return {
    total: tags.length,
    truncated: tags.length > offset + limit,
    offset,
    tags: tags.slice(offset, offset + limit),
  };
}

function tagTreeDisplayFields(tag: TagWithPath): Omit<TagTreeNode, 'subTags'> {
  return {
    id: tag.id,
    name: tag.name,
    color: tag.color,
    description: tag.description,
    aliases: tag.aliases,
    impliedTags: tag.impliedTags,
    isHidden: tag.isHidden,
    isVisibleInherited: tag.isVisibleInherited,
    isHeader: tag.isHeader,
    fileCount: tag.fileCount,
    isFileCountDirty: tag.isFileCountDirty,
  };
}

/** Returns a nested tag tree following sibling order with depth and cycle bounds. */
export async function getTagTree(
  db: Kysely<AllusionDB_SQL>,
  options: TagTreeOptions = {},
): Promise<TagTreeResult> {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw readTagError('invalid-input', 'options must be an object');
  }
  const rootId = options.rootId === undefined ? ROOT_TAG_ID : assertTagId(options.rootId, 'rootId');
  const maxDepth = clampOption(options.maxDepth, 100, 0, 1000);
  const state = await loadTagState(db);
  if (!state.tags.has(rootId)) {
    throw readTagError('tag-not-found', `root "${rootId}"`);
  }
  const pathMap = buildTagPathMap(state);
  let truncated = false;
  let totalNodes = 0;

  function buildNode(id: ID, depth: number, visiting: Set<ID>): TagTreeNode {
    const row = state.tags.get(id);
    if (row === undefined) {
      throw readTagError('tag-not-found', id);
    }
    const tag = tagWithPath(row, state, pathMap);
    const node: TagTreeNode = { ...tagTreeDisplayFields(tag), subTags: [] };
    totalNodes += 1;
    const childIds = state.childrenByParent.get(id) ?? [];
    if (depth >= maxDepth) {
      if (childIds.length > 0) {
        node.childrenTruncated = true;
        truncated = true;
      }
      return node;
    }
    visiting.add(id);
    for (const childId of childIds) {
      if (visiting.has(childId) || !state.tags.has(childId)) {
        node.childrenTruncated = true;
        truncated = true;
        continue;
      }
      node.subTags.push(buildNode(childId, depth + 1, visiting));
    }
    visiting.delete(id);
    return node;
  }

  return {
    root: buildNode(rootId, 0, new Set()),
    maxDepth,
    totalNodes,
    truncated,
  };
}

/** Builds a compact category guide from root with bounded depth, results and sibling groups. */
export async function getTagOverview(
  db: Kysely<AllusionDB_SQL>,
  options: TagOverviewOptions = {},
): Promise<TagOverviewResult> {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw readTagError('invalid-input', 'options must be an object');
  }
  const rootId = options.rootId === undefined ? ROOT_TAG_ID : assertTagId(options.rootId, 'rootId');
  const maxDepth = clampOption(options.maxDepth, 3, 0, 1000);
  const maxSiblingsPerParent = clampOption(
    options.maxSiblingsPerParent,
    100,
    0,
    1_000_000,
  );
  const maxResults = clampOption(options.maxResults, 120, 1, 1000);
  const includeSystem = options.includeSystem === true;
  const aliasLimit = clampOption(options.aliasLimit, 3, 0, 100);
  const descriptionLength = clampOption(options.descriptionLength, 120, 0, 1000);
  const state = await loadTagState(db);
  const pathMap = buildTagPathMap(state);
  if (!state.tags.has(rootId)) {
    throw readTagError('tag-not-found', `root "${rootId}"`);
  }

  const entries: TagOverviewEntry[] = [];
  const skippedLargeGroups: SkippedLargeGroup[] = [];
  let skippedSystemCount = 0;
  const visited = new Set<ID>();
  const queue: Array<{ id: ID; depth: number }> = [{ id: rootId, depth: 0 }];
  let head = 0;
  while (head < queue.length) {
    const current = queue[head] as { id: ID; depth: number };
    head += 1;
    if (visited.has(current.id)) {
      continue;
    }
    visited.add(current.id);
    const row = state.tags.get(current.id);
    if (row === undefined) {
      continue;
    }
    const isRoot = current.id === rootId;
    if (!isRoot && !includeSystem && SYSTEM_TAG_IDS.has(current.id)) {
      skippedSystemCount += 1;
      continue;
    }
    const tag = tagWithPath(row, state, pathMap);
    const childIds = state.childrenByParent.get(current.id) ?? [];
    let childrenSkipped = false;
    if (!isRoot) {
      if (
        current.depth >= 1 &&
        current.depth < maxDepth &&
        childIds.length > maxSiblingsPerParent
      ) {
        childrenSkipped = true;
        skippedLargeGroups.push({
          id: current.id,
          path: formatTagPath(pathMap, current.id),
          childCount: childIds.length,
          depth: current.depth,
        });
      }
      entries.push({
        id: current.id,
        name: tag.name,
        path: formatTagPath(pathMap, current.id),
        depth: current.depth,
        description: truncateText(tag.description, descriptionLength),
        aliases: tag.aliases.slice(0, aliasLimit),
        childCount: childIds.length,
        fileCount: tag.fileCount,
        ...(childrenSkipped ? { childrenSkipped: true } : {}),
      });
    }
    if (current.depth >= maxDepth || (!isRoot && childrenSkipped)) {
      continue;
    }
    for (const childId of childIds) {
      queue.push({ id: childId, depth: current.depth + 1 });
    }
  }

  const totalEntries = entries.length;
  return {
    rootId,
    maxDepth,
    maxSiblingsPerParent,
    maxResults,
    totalEntries,
    truncated: totalEntries > maxResults,
    entries: entries.slice(0, maxResults),
    skippedLargeGroups,
    skippedSystemCount,
  };
}
