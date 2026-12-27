import { sql, type Kysely } from 'kysely';

import type { ID } from '../../../vendor/allusion/api/id.ts';
import { ROOT_TAG_ID } from '../../../vendor/allusion/api/tag.ts';
import type { AllusionDB_SQL } from '../../../vendor/allusion/backend/schemaTypes.ts';
import {
  SYSTEM_TAG_IDS,
  buildTagPathMap,
  clampOption,
  formatTagPath,
  loadTagState,
  normalizeBase,
  readTagError,
  tagWithPath,
  truncateText,
  type TagPathNode,
  type TagState,
  type TagWithPath,
} from './tagSnapshot.ts';

export interface TagSummary {
  id: ID;
  name: string;
  description: string;
  aliases: string[];
  fileCount: number;
  isFileCountDirty: boolean;
  path: TagPathNode[];
}

export interface TagCandidate extends TagSummary {
  score: number;
  reasons: string[];
}

export interface TagAliasCollision {
  alias: string;
  tagIds: ID[];
}

export interface TagCooccurringTag extends TagSummary {
  sharedFiles: number;
}

export interface TagContextEntry {
  tag: TagWithPath;
  parent: TagSummary | null;
  ancestors: TagPathNode[];
  siblings: TagSummary[];
  children: TagSummary[];
  cooccurringTags: TagCooccurringTag[];
  candidates: TagCandidate[];
  aliasCollisions: TagAliasCollision[];
}

export interface TagContextResult {
  matchedCount: number;
  matches: TagContextEntry[];
}

export interface TagContextOptions {
  cooccurrenceLimit?: number;
  candidateLimit?: number;
}

export type TagQueryRef = ID | { id?: ID; name?: string };

export interface TagsContextRelatedTag {
  id: ID;
  name: string;
  description?: string;
  childCount: number;
}

export interface TagsContextFoundEntry {
  query: string;
  id: ID;
  name: string;
  path: string[];
  depth: number;
  description: string;
  aliases: string[];
  parent: { id: ID; name: string; path: string[] } | null;
  siblings: TagsContextRelatedTag[];
  children: TagsContextRelatedTag[];
  impliedTags: string[];
  impliedByTags: string[];
  impliedTagIds: ID[];
  impliedByTagIds: ID[];
  impliedTagsTruncated: boolean;
  impliedByTagsTruncated: boolean;
  impliedTagDetails: Array<{ name: string; description?: string }>;
  impliedByTagDetails: Array<{ name: string; description?: string }>;
  fileCount: number;
}

export interface TagsContextCandidateHint {
  id: ID;
  name: string;
  path: string;
  score: number;
  reasons: string[];
}

export interface TagsContextMissingEntry {
  query: string;
  reason: 'not_found';
  candidates: TagsContextCandidateHint[];
}

export interface TagsContextResult {
  found: TagsContextFoundEntry[];
  missing: TagsContextMissingEntry[];
  totalQueries: number;
  foundCount: number;
  missingCount: number;
  deduplicatedCount: number;
  truncated: boolean;
}

export interface TagsContextOptions {
  tags: readonly string[];
  maxTags?: number;
  descriptionLength?: number;
  childLimit?: number;
  relationLimit?: number;
  aliasLimit?: number;
  candidateLimit?: number;
  totalCharBudget?: number;
}

export interface TagClosureResult {
  tagId: ID;
  tagIds: ID[];
}

function normalizedCandidateName(value: string): string {
  return normalizeBase(value)
    .replace(/[_\-\/]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function singularizeTagToken(token: string): string {
  if (token.endsWith('ies') && token.length > 4) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.endsWith('es') && token.length > 3) {
    return token.slice(0, -2);
  }
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 2) {
    return token.slice(0, -1);
  }
  return token;
}

function singularizeTagName(value: string): string {
  return normalizedCandidateName(value)
    .split(' ')
    .filter((token) => token.length > 0)
    .map(singularizeTagToken)
    .join(' ');
}

function tagNameForms(value: string): Set<string> {
  const normalized = normalizedCandidateName(value);
  const singular = singularizeTagName(value);
  return new Set(
    [normalized, singular, normalized.replace(/\s+/g, ''), singular.replace(/\s+/g, '')].filter(
      (form) => form.length > 0,
    ),
  );
}

function summarizeTag(
  rowId: ID,
  state: TagState,
  pathMap: Map<ID, TagPathNode[]>,
): TagSummary {
  const row = state.tags.get(rowId);
  if (row === undefined) {
    throw readTagError('tag-not-found', rowId);
  }
  const tag = tagWithPath(row, state, pathMap);
  return {
    id: tag.id,
    name: tag.name,
    description: tag.description,
    aliases: tag.aliases,
    fileCount: tag.fileCount,
    isFileCountDirty: tag.isFileCountDirty,
    path: tag.path,
  };
}

function assertReferenceString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw readTagError('invalid-input', `${field} must be a non-empty string`);
  }
  return value.trim();
}

function referenceNeedle(ref: unknown, field = 'tag'): string {
  if (typeof ref === 'string') {
    return assertReferenceString(ref, field);
  }
  if (typeof ref === 'object' && ref !== null && !Array.isArray(ref)) {
    const record = ref as { id?: unknown; name?: unknown };
    const value = record.id ?? record.name;
    return assertReferenceString(value, `${field}.id or name`);
  }
  throw readTagError('invalid-input', `${field} must be a tag id or { id?, name? }`);
}

function describeReference(ref: unknown): string {
  if (typeof ref === 'string') {
    return ref;
  }
  if (typeof ref === 'object' && ref !== null && !Array.isArray(ref)) {
    const record = ref as { id?: unknown; name?: unknown };
    const value = record.id ?? record.name;
    if (typeof value === 'string') {
      return value;
    }
  }
  return String(ref);
}

function sortTagIds(
  state: TagState,
  ids: Iterable<ID>,
): ID[] {
  return Array.from(ids).sort((left, right) => {
    const leftName = state.tags.get(left)?.name.toLowerCase() ?? left;
    const rightName = state.tags.get(right)?.name.toLowerCase() ?? right;
    return leftName.localeCompare(rightName) || left.localeCompare(right);
  });
}

/**
 * Resolves a read reference to every matching tag. Direct IDs win; name/alias matches use
 * the shared normalized tag term so every colliding tag is returned.
 */
function resolveTagQueryMatches(state: TagState, ref: unknown): ID[] {
  const needle = referenceNeedle(ref);
  if (state.tags.has(needle)) {
    return [needle];
  }

  const normalizedNeedle = normalizeBase(needle);
  if (normalizedNeedle.length === 0) {
    return [];
  }
  const normalizedMatches = new Set<ID>();
  for (const row of state.tags.values()) {
    const aliases = state.aliasesByTag.get(row.id) ?? [];
    if (
      normalizeBase(row.name) === normalizedNeedle ||
      aliases.some((alias) => normalizeBase(alias) === normalizedNeedle)
    ) {
      normalizedMatches.add(row.id);
    }
  }
  return sortTagIds(state, normalizedMatches);
}

function findAliasCollisions(state: TagState, tag: TagWithPath): TagAliasCollision[] {
  const collisions: TagAliasCollision[] = [];
  for (const alias of tag.aliases) {
    const normalized = normalizeBase(alias);
    if (normalized.length === 0) {
      continue;
    }
    const tagIds: ID[] = [];
    for (const row of state.tags.values()) {
      if (row.id === tag.id) {
        continue;
      }
      const terms = [row.name, ...(state.aliasesByTag.get(row.id) ?? [])];
      if (terms.some((term) => normalizeBase(term) === normalized)) {
        tagIds.push(row.id);
      }
    }
    if (tagIds.length > 0) {
      collisions.push({ alias, tagIds: tagIds.sort((left, right) => left.localeCompare(right)) });
    }
  }
  return collisions;
}

async function loadCooccurrence(
  db: Kysely<AllusionDB_SQL>,
  tagId: ID,
  limit: number,
): Promise<Array<{ tagId: ID; sharedFiles: number }>> {
  if (limit <= 0) {
    return [];
  }
  const result = await sql<{ tagId: ID; sharedFiles: number }>`
    SELECT ft2.tag_id AS "tagId", COUNT(*) AS "sharedFiles"
    FROM file_tags ft1
    INNER JOIN file_tags ft2 ON ft2.file_id = ft1.file_id
    WHERE ft1.tag_id = ${tagId} AND ft2.tag_id <> ${tagId}
    GROUP BY ft2.tag_id
    ORDER BY "sharedFiles" DESC, ft2.tag_id ASC
    LIMIT ${limit}
  `.execute(db);
  return result.rows.map((row) => ({
    tagId: row.tagId,
    sharedFiles: Number(row.sharedFiles),
  }));
}

function compareCandidateOrder(
  left: { score: number; fileCount: number; name: string; id: ID },
  right: { score: number; fileCount: number; name: string; id: ID },
): number {
  return (
    right.score - left.score ||
    right.fileCount - left.fileCount ||
    left.name.localeCompare(right.name) ||
    left.id.localeCompare(right.id)
  );
}

function findTagCandidates(
  source: TagWithPath,
  state: TagState,
  pathMap: Map<ID, TagPathNode[]>,
  sharedFilesByTag: Map<ID, number>,
  limit: number,
): TagCandidate[] {
  if (limit <= 0) {
    return [];
  }
  const sourceForms = tagNameForms(source.name);
  const sourceAliasForms = new Set(
    source.aliases.flatMap((alias) => Array.from(tagNameForms(alias))),
  );
  const sourceSingular = singularizeTagName(source.name);
  const sourceTokens = new Set(
    normalizedCandidateName(source.name)
      .split(' ')
      .filter((token) => token.length > 0),
  );

  const candidates: TagCandidate[] = [];
  for (const row of state.tags.values()) {
    if (row.id === source.id || SYSTEM_TAG_IDS.has(row.id)) {
      continue;
    }
    const other = tagWithPath(row, state, pathMap);
    const reasons: string[] = [];
    let score = 0;

    const otherNormalized = normalizedCandidateName(other.name);
    if (sourceForms.has(otherNormalized)) {
      score = Math.max(score, 100);
      reasons.push('same normalized name');
    }

    const matchingAliases = other.aliases.filter((alias) =>
      sourceForms.has(normalizedCandidateName(alias)),
    );
    if (matchingAliases.length > 0) {
      score = Math.max(score, 95);
      reasons.push(`matches alias: ${matchingAliases.join(', ')}`);
    }

    if (
      Array.from(tagNameForms(other.name)).some((form) => sourceAliasForms.has(form))
    ) {
      score = Math.max(score, 92);
      reasons.push('matches one of the source aliases');
    }

    const otherSingular = singularizeTagName(other.name);
    if (
      sourceSingular.length > 0 &&
      sourceSingular === otherSingular &&
      !sourceForms.has(otherNormalized)
    ) {
      score = Math.max(score, 90);
      reasons.push('singular/plural variant');
    }

    const otherTokens = new Set(
      otherNormalized.split(' ').filter((token) => token.length > 0),
    );
    const commonTokens = Array.from(sourceTokens).filter((token) => otherTokens.has(token));
    if (commonTokens.length > 0) {
      const overlap = commonTokens.length / Math.max(sourceTokens.size, otherTokens.size, 1);
      score = Math.max(score, Math.round(40 + overlap * 30));
      reasons.push(`shared token(s): ${commonTokens.join(', ')}`);
    }

    const sharedFiles = sharedFilesByTag.get(row.id) ?? 0;
    if (sharedFiles > 0) {
      score += Math.min(25, sharedFiles);
      reasons.push(`${sharedFiles} shared file(s)`);
    }

    if (score >= 30) {
      candidates.push({
        ...summarizeTag(row.id, state, pathMap),
        score,
        reasons: Array.from(new Set(reasons)),
      });
    }
  }

  candidates.sort(compareCandidateOrder);
  return candidates.slice(0, limit);
}

function findCandidatesForQuery(
  query: string,
  state: TagState,
  pathMap: Map<ID, TagPathNode[]>,
  limit: number,
): TagsContextCandidateHint[] {
  if (limit <= 0) {
    return [];
  }
  const queryForms = tagNameForms(query);
  const querySingular = singularizeTagName(query);
  const queryTokens = new Set(
    normalizedCandidateName(query)
      .split(' ')
      .filter((token) => token.length > 0),
  );

  const scored: Array<TagsContextCandidateHint & { fileCount: number }> = [];
  for (const row of state.tags.values()) {
    if (SYSTEM_TAG_IDS.has(row.id)) {
      continue;
    }
    const other = tagWithPath(row, state, pathMap);
    const reasons: string[] = [];
    let score = 0;
    const otherNormalized = normalizedCandidateName(other.name);
    if (queryForms.has(otherNormalized)) {
      score = Math.max(score, 100);
      reasons.push('same normalized name');
    }
    const matchingAliases = other.aliases.filter((alias) =>
      queryForms.has(normalizedCandidateName(alias)),
    );
    if (matchingAliases.length > 0) {
      score = Math.max(score, 95);
      reasons.push(`matches alias: ${matchingAliases.join(', ')}`);
    }
    const otherSingular = singularizeTagName(other.name);
    if (
      querySingular.length > 0 &&
      querySingular === otherSingular &&
      !queryForms.has(otherNormalized)
    ) {
      score = Math.max(score, 90);
      reasons.push('singular/plural variant');
    }
    const otherTokens = new Set(
      otherNormalized.split(' ').filter((token) => token.length > 0),
    );
    const commonTokens = Array.from(queryTokens).filter((token) => otherTokens.has(token));
    if (commonTokens.length > 0) {
      const overlap = commonTokens.length / Math.max(queryTokens.size, otherTokens.size, 1);
      score = Math.max(score, Math.round(40 + overlap * 30));
      reasons.push(`shared token(s): ${commonTokens.join(', ')}`);
    }
    if (score >= 30) {
      scored.push({
        id: row.id,
        name: other.name,
        path: formatTagPath(pathMap, row.id),
        score,
        reasons: Array.from(new Set(reasons)),
        fileCount: other.fileCount,
      });
    }
  }

  scored.sort(compareCandidateOrder);
  return scored.slice(0, limit).map(({ fileCount: _fileCount, ...candidate }) => candidate);
}

async function buildTagContextEntry(
  db: Kysely<AllusionDB_SQL>,
  state: TagState,
  pathMap: Map<ID, TagPathNode[]>,
  tagId: ID,
  cooccurrenceLimit: number,
  candidateLimit: number,
): Promise<TagContextEntry> {
  const row = state.tags.get(tagId);
  if (row === undefined) {
    throw readTagError('tag-not-found', tagId);
  }
  const tag = tagWithPath(row, state, pathMap);
  const parentId = state.parentByChild.get(tagId) ?? null;
  const parent = parentId === null ? null : summarizeTag(parentId, state, pathMap);
  const siblingIds = parentId === null ? [] : state.childrenByParent.get(parentId) ?? [];
  const siblingRows = siblingIds.filter((id) => id !== tagId);
  const siblings = siblingRows
    .filter((id) => state.tags.has(id))
    .map((id) => summarizeTag(id, state, pathMap));
  const childIds = state.childrenByParent.get(tagId) ?? [];
  const children = childIds
    .filter((id) => state.tags.has(id))
    .map((id) => summarizeTag(id, state, pathMap));

  const cooccurrenceRows = await loadCooccurrence(db, tagId, cooccurrenceLimit);
  const sharedFilesByTag = new Map(
    cooccurrenceRows.map((row) => [row.tagId, row.sharedFiles]),
  );
  const cooccurringTags: TagCooccurringTag[] = [];
  for (const row of cooccurrenceRows) {
    if (!state.tags.has(row.tagId)) {
      continue;
    }
    cooccurringTags.push({
      ...summarizeTag(row.tagId, state, pathMap),
      sharedFiles: row.sharedFiles,
    });
  }

  return {
    tag,
    parent,
    ancestors: tag.path.slice(0, -1),
    siblings,
    children,
    cooccurringTags,
    candidates: findTagCandidates(tag, state, pathMap, sharedFilesByTag, candidateLimit),
    aliasCollisions: findAliasCollisions(state, tag),
  };
}

/** Returns context for every tag matching the reference; name collisions return all matches. */
export async function getTagContext(
  db: Kysely<AllusionDB_SQL>,
  tagRef: TagQueryRef,
  options: TagContextOptions = {},
): Promise<TagContextResult> {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw readTagError('invalid-input', 'options must be an object');
  }
  const state = await loadTagState(db);
  const matchedIds = resolveTagQueryMatches(state, tagRef);
  if (matchedIds.length === 0) {
    throw readTagError('tag-not-found', describeReference(tagRef));
  }
  const pathMap = buildTagPathMap(state);
  const cooccurrenceLimit = clampOption(options.cooccurrenceLimit, 20, 1, 100);
  const candidateLimit = clampOption(options.candidateLimit, 20, 1, 100);
  const matches: TagContextEntry[] = [];
  for (const tagId of matchedIds) {
    matches.push(
      await buildTagContextEntry(
        db,
        state,
        pathMap,
        tagId,
        cooccurrenceLimit,
        candidateLimit,
      ),
    );
  }
  return { matchedCount: matches.length, matches };
}

function enforceTagsContextBudget(
  result: TagsContextResult,
  budget: number,
): TagsContextResult {
  const measure = (): number => JSON.stringify(result).length;
  if (measure() <= budget) {
    return result;
  }
  result.truncated = true;

  if (result.missing.some((entry) => entry.candidates.length > 0)) {
    for (const entry of result.missing) {
      entry.candidates = [];
    }
    if (measure() <= budget) {
      return result;
    }
  }

  let reducedLists = true;
  while (measure() > budget && reducedLists) {
    reducedLists = false;
    for (let index = result.found.length - 1; index >= 0; index -= 1) {
      const entry = result.found[index];
      if (entry === undefined) {
        continue;
      }
      if (entry.children.length > 0) {
        entry.children.pop();
        reducedLists = true;
        break;
      }
      if (entry.siblings.length > 0) {
        entry.siblings.pop();
        reducedLists = true;
        break;
      }
      if (entry.impliedByTags.length > 0) {
        entry.impliedByTags.pop();
        entry.impliedByTagIds.pop();
        entry.impliedByTagDetails.pop();
        entry.impliedByTagsTruncated = true;
        reducedLists = true;
        break;
      }
      if (entry.impliedTags.length > 0) {
        entry.impliedTags.pop();
        entry.impliedTagIds.pop();
        entry.impliedTagDetails.pop();
        entry.impliedTagsTruncated = true;
        reducedLists = true;
        break;
      }
    }
  }
  if (measure() <= budget) {
    return result;
  }

  let reducedDescriptions = true;
  while (measure() > budget && reducedDescriptions) {
    reducedDescriptions = false;
    for (let index = result.found.length - 1; index >= 0; index -= 1) {
      const entry = result.found[index];
      if (entry === undefined || entry.description.length === 0) {
        continue;
      }
      entry.description =
        entry.description.length > 20
          ? truncateText(entry.description, Math.floor(entry.description.length / 2))
          : '';
      reducedDescriptions = true;
      break;
    }
  }
  if (measure() <= budget) {
    return result;
  }

  let reducedAliases = true;
  while (measure() > budget && reducedAliases) {
    reducedAliases = false;
    for (let index = result.found.length - 1; index >= 0; index -= 1) {
      const entry = result.found[index];
      if (entry === undefined || entry.aliases.length === 0) {
        continue;
      }
      entry.aliases.pop();
      reducedAliases = true;
      break;
    }
  }
  if (measure() <= budget) {
    return result;
  }

  while (measure() > budget && result.missing.length > 0) {
    result.missing.pop();
  }
  while (measure() > budget && result.found.length > 0) {
    result.found.pop();
  }
  result.foundCount = result.found.length;
  result.missingCount = result.missing.length;
  return result;
}

function buildBatchFoundEntry(
  state: TagState,
  pathMap: Map<ID, TagPathNode[]>,
  tagId: ID,
  query: string,
  limits: {
    descriptionLength: number;
    childLimit: number;
    relationLimit: number;
    aliasLimit: number;
  },
): TagsContextFoundEntry {
  const row = state.tags.get(tagId);
  if (row === undefined) {
    throw readTagError('tag-not-found', tagId);
  }
  const tag = tagWithPath(row, state, pathMap);
  const pathNames = tag.path.map((node) => node.name);
  const parentId = state.parentByChild.get(tagId) ?? null;
  const parentRow = parentId === null ? undefined : state.tags.get(parentId);

  const summarizeRelated = (ids: readonly ID[]): TagsContextRelatedTag[] => {
    const result: TagsContextRelatedTag[] = [];
    for (const relatedId of ids.slice(0, limits.childLimit)) {
      const related = state.tags.get(relatedId);
      if (related === undefined) {
        continue;
      }
      const description = truncateText(
        related.description,
        Math.min(limits.descriptionLength, 80),
      );
      result.push({
        id: relatedId,
        name: related.name,
        ...(description.length > 0 ? { description } : {}),
        childCount: state.childrenByParent.get(relatedId)?.length ?? 0,
      });
    }
    return result;
  };

  const summarizeRelatedDetails = (
    ids: readonly ID[],
  ): Array<{ name: string; description?: string }> =>
    ids.map((relatedId) => {
      const related = state.tags.get(relatedId);
      if (related === undefined) {
        return { name: relatedId };
      }
      const description = truncateText(
        related.description,
        Math.min(limits.descriptionLength, 80),
      );
      return {
        name: related.name,
        ...(description.length > 0 ? { description } : {}),
      };
    });

  const allChildIds = state.childrenByParent.get(tagId) ?? [];
  const allSiblingIds =
    parentId === null
      ? []
      : (state.childrenByParent.get(parentId) ?? []).filter((id) => id !== tagId);
  const siblingsUseful =
    parentId !== null && parentId !== ROOT_TAG_ID && allSiblingIds.length + 1 <= 100;
  const allImpliedIds = state.impliedByTag.get(tagId) ?? [];
  const allImpliedByIds = state.impliedByTarget.get(tagId) ?? [];
  const impliedIds = allImpliedIds.slice(0, limits.relationLimit);
  const impliedByIds = allImpliedByIds.slice(0, limits.relationLimit);

  return {
    query,
    id: tagId,
    name: tag.name,
    path: pathNames,
    depth: Math.max(0, pathNames.length - 1),
    description: truncateText(tag.description, limits.descriptionLength),
    aliases: tag.aliases.slice(0, limits.aliasLimit),
    parent:
      parentId !== null && parentRow !== undefined
        ? {
            id: parentId,
            name: parentRow.name,
            path: (pathMap.get(parentId) ?? []).map((node) => node.name),
          }
        : null,
    siblings: siblingsUseful ? summarizeRelated(allSiblingIds) : [],
    children: summarizeRelated(allChildIds),
    impliedTags: impliedIds.map((relatedId) => state.tags.get(relatedId)?.name ?? relatedId),
    impliedByTags: impliedByIds.map(
      (relatedId) => state.tags.get(relatedId)?.name ?? relatedId,
    ),
    impliedTagIds: impliedIds,
    impliedByTagIds: impliedByIds,
    impliedTagsTruncated: allImpliedIds.length > limits.relationLimit,
    impliedByTagsTruncated: allImpliedByIds.length > limits.relationLimit,
    impliedTagDetails: summarizeRelatedDetails(impliedIds),
    impliedByTagDetails: summarizeRelatedDetails(impliedByIds),
    fileCount: tag.fileCount,
  };
}

/**
 * Resolves a batch of tag ids, names or aliases and returns compact context for every match.
 * Missing queries become candidate-hinted entries instead of failing the batch.
 */
export async function getTagsContext(
  db: Kysely<AllusionDB_SQL>,
  options: TagsContextOptions,
): Promise<TagsContextResult> {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw readTagError('invalid-input', 'options must be an object');
  }
  if (!Array.isArray(options.tags)) {
    throw readTagError('invalid-input', 'tags must be an array of strings');
  }
  const rawQueries: string[] = [];
  for (const [index, item] of options.tags.entries()) {
    if (typeof item !== 'string') {
      throw readTagError('invalid-input', `tags[${index}] must be a string`);
    }
    const trimmed = item.trim();
    if (trimmed.length > 0) {
      rawQueries.push(trimmed);
    }
  }

  const maxTags = clampOption(options.maxTags, 40, 1, 100);
  const descriptionLength = clampOption(options.descriptionLength, 160, 0, 1000);
  const childLimit = clampOption(options.childLimit, 12, 0, 100);
  const relationLimit = clampOption(options.relationLimit, 8, 0, 100);
  const aliasLimit = clampOption(options.aliasLimit, 5, 0, 100);
  const candidateLimit = clampOption(options.candidateLimit, 3, 0, 20);
  const totalCharBudget = clampOption(options.totalCharBudget, 12000, 1, 200000);

  const seen = new Set<string>();
  const uniqueQueries: string[] = [];
  for (const query of rawQueries) {
    const key = query.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      uniqueQueries.push(query);
    }
  }
  const deduplicatedCount = rawQueries.length - uniqueQueries.length;
  const truncated = uniqueQueries.length > maxTags;
  const queries = uniqueQueries.slice(0, maxTags);

  const state = await loadTagState(db);
  const pathMap = buildTagPathMap(state);
  const found: TagsContextFoundEntry[] = [];
  const missing: TagsContextMissingEntry[] = [];

  for (const query of queries) {
    const matchedIds = resolveTagQueryMatches(state, query);
    if (matchedIds.length === 0) {
      missing.push({
        query,
        reason: 'not_found',
        candidates:
          candidateLimit > 0
            ? findCandidatesForQuery(query, state, pathMap, candidateLimit)
            : [],
      });
      continue;
    }
    for (const tagId of matchedIds) {
      found.push(
        buildBatchFoundEntry(state, pathMap, tagId, query, {
          descriptionLength,
          childLimit,
          relationLimit,
          aliasLimit,
        }),
      );
    }
  }

  const result: TagsContextResult = {
    found,
    missing,
    totalQueries: queries.length,
    foundCount: found.length,
    missingCount: missing.length,
    deduplicatedCount,
    truncated,
  };
  return enforceTagsContextBudget(result, totalCharBudget);
}

/** Expands a tag into its descendant subtags and tags that transitively imply it. */
export async function getTagClosure(
  db: Kysely<AllusionDB_SQL>,
  tagId: ID,
): Promise<TagClosureResult> {
  const safeTagId = assertReferenceString(tagId, 'tagId');
  const state = await loadTagState(db);
  if (!state.tags.has(safeTagId)) {
    throw readTagError('tag-not-found', safeTagId);
  }
  const seen = new Set<ID>([safeTagId]);
  const tagIds: ID[] = [safeTagId];
  const queue: ID[] = [safeTagId];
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
  return { tagId: safeTagId, tagIds };
}
