import type { Kysely } from 'kysely';

import type { ID } from '../../../vendor/allusion/api/id.ts';
import type { AllusionDB_SQL } from '../../../vendor/allusion/backend/schemaTypes.ts';
import {
  buildTagPathMap,
  clampOption,
  loadTagState,
  normalizeBase,
  readTagError,
  type TagPathNode,
  type TagState,
} from './tagSnapshot.ts';
import { findCandidatesForQuery } from './tagContext.ts';
import type { TagsContextCandidateHint } from './tagContext.ts';

export type TagValidationMatchKind = 'id' | 'name' | 'alias';

export interface TagValidationMatch {
  id: ID;
  name: string;
  /** Root-to-tag path names for the canonical matched tag. */
  path: string[];
  matchedBy: TagValidationMatchKind;
  /** The id/name/alias value that matched this tag. */
  matchedValue: string;
}

export interface TagValidationEntry {
  query: string;
  exists: boolean;
  matches: TagValidationMatch[];
  /** Near-match hints for missing queries; empty when the query exists or candidateLimit is 0. */
  candidates: TagsContextCandidateHint[];
}

export interface ValidateTagsOptions {
  tags: readonly string[];
  candidateLimit?: number;
}

export interface ValidateTagsResult {
  results: TagValidationEntry[];
  totalQueries: number;
  existingCount: number;
  missingCount: number;
  deduplicatedCount: number;
}

function pathNames(path: TagPathNode[] | undefined): string[] {
  return (path ?? []).map((node) => node.name);
}

function resolveValidationMatches(
  state: TagState,
  pathMap: Map<ID, TagPathNode[]>,
  query: string,
): TagValidationMatch[] {
  if (state.tags.has(query)) {
    const row = state.tags.get(query);
    if (row !== undefined) {
      return [
        {
          id: row.id,
          name: row.name,
          path: pathNames(pathMap.get(row.id)),
          matchedBy: 'id',
          matchedValue: query,
        },
      ];
    }
  }

  const needle = normalizeBase(query);
  if (needle.length === 0) {
    return [];
  }

  const matches: TagValidationMatch[] = [];
  for (const row of state.tags.values()) {
    const aliases = state.aliasesByTag.get(row.id) ?? [];
    const nameMatches = normalizeBase(row.name) === needle;
    const aliasMatch = aliases.find((alias) => normalizeBase(alias) === needle);
    if (!nameMatches && aliasMatch === undefined) {
      continue;
    }
    matches.push({
      id: row.id,
      name: row.name,
      path: pathNames(pathMap.get(row.id)),
      matchedBy: nameMatches ? 'name' : 'alias',
      matchedValue: nameMatches ? row.name : (aliasMatch as string),
    });
  }
  matches.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  return matches;
}

/**
 * Checks whether one or more tag names, aliases or IDs exist in the library.
 * Existing queries return every canonical match (including normalized name/alias collisions);
 * missing queries return near-match candidate hints instead of failing the batch.
 */
export async function validateTags(
  db: Kysely<AllusionDB_SQL>,
  options: ValidateTagsOptions,
): Promise<ValidateTagsResult> {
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

  const candidateLimit = clampOption(options.candidateLimit, 3, 0, 20);
  const seen = new Set<string>();
  const uniqueQueries: string[] = [];
  for (const query of rawQueries) {
    const key = normalizeBase(query);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    uniqueQueries.push(query);
  }
  const deduplicatedCount = rawQueries.length - uniqueQueries.length;

  const state = await loadTagState(db);
  const pathMap = buildTagPathMap(state);
  const results: TagValidationEntry[] = [];
  let existingCount = 0;
  let missingCount = 0;
  for (const query of uniqueQueries) {
    const matches = resolveValidationMatches(state, pathMap, query);
    if (matches.length > 0) {
      existingCount += 1;
      results.push({ query, exists: true, matches, candidates: [] });
      continue;
    }
    missingCount += 1;
    results.push({
      query,
      exists: false,
      matches: [],
      candidates:
        candidateLimit > 0
          ? findCandidatesForQuery(query, state, pathMap, candidateLimit)
          : [],
    });
  }

  return {
    results,
    totalQueries: uniqueQueries.length,
    existingCount,
    missingCount,
    deduplicatedCount,
  };
}
