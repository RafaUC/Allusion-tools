import type { Kysely } from 'kysely';

import type { FileSearchDTO, SearchGroupDTO } from '../../../vendor/allusion/api/file-search.ts';
import { generateId, type ID } from '../../../vendor/allusion/api/id.ts';
import type Backend from '../../../vendor/allusion/backend/backend.ts';
import type { AllusionDB_SQL } from '../../../vendor/allusion/backend/schemaTypes.ts';
import {
  assertId,
  assertIdList,
  assertInteger,
  assertRecord,
  assertTrimmedString,
  commandError,
} from '../common.ts';
import {
  assertRootGroupProvided,
  assertSearchIndex,
  normalizeSavedSearchDates,
  prepareSearchTree,
} from './savedSearchSupport.ts';

export interface SavedSearchCreateInput {
  id?: ID;
  name: string;
  index?: number;
  rootGroup: SearchGroupDTO;
}

export interface SavedSearchUpdateInput {
  name?: string;
  index?: number;
  rootGroup?: SearchGroupDTO;
}

async function fetchSavedSearch(backend: Backend, id: ID): Promise<FileSearchDTO> {
  const searches = normalizeSavedSearchDates(await backend.fetchSearches());
  const search = searches.find((entry) => entry.id === id);
  if (search === undefined) {
    throw commandError('write', 'saved-search-not-found', id);
  }
  return search;
}

export async function createSavedSearchInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  input: SavedSearchCreateInput,
): Promise<FileSearchDTO> {
  const record = assertRecord(input, 'input', 'write');
  const id =
    record.id === undefined ? generateId() : assertId(record.id, 'id', 'write');
  const name = assertTrimmedString(record.name, 'name', 'write');
  const index =
    record.index === undefined ? 0 : assertSearchIndex(record.index);
  const rootGroup = assertRootGroupProvided(record.rootGroup);
  const existing = await trx
    .selectFrom('savedSearches')
    .select('id')
    .where('id', '=', id)
    .executeTakeFirst();
  if (existing !== undefined) {
    throw commandError('write', 'saved-search-exists', id);
  }
  await backend.upsertSearch({ id, name, index, rootGroup });
  return fetchSavedSearch(backend, id);
}

export async function updateSavedSearchInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  idInput: ID,
  input: SavedSearchUpdateInput,
): Promise<FileSearchDTO> {
  const id = assertId(idInput, 'id', 'write');
  const record = assertRecord(input, 'input', 'write');
  const existing = await trx
    .selectFrom('savedSearches')
    .select(['id', 'name', 'idx'])
    .where('id', '=', id)
    .executeTakeFirst();
  if (existing === undefined) {
    throw commandError('write', 'saved-search-not-found', id);
  }
  const name =
    record.name === undefined
      ? existing.name
      : assertTrimmedString(record.name, 'name', 'write');
  const index =
    record.index === undefined
      ? Number(existing.idx)
      : assertInteger(record.index, 'index', 'write');
  if (record.rootGroup === undefined) {
    await trx
      .updateTable('savedSearches')
      .set({ name, idx: index })
      .where('id', '=', id)
      .execute();
  } else {
    const rootGroup = prepareSearchTree(record.rootGroup);
    await backend.upsertSearch({ id, name, index, rootGroup });
  }
  return fetchSavedSearch(backend, id);
}

export async function deleteSavedSearchesInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  idsInput: readonly ID[],
): Promise<void> {
  const ids = assertIdList(idsInput, 'ids', 'write', {
    allowEmpty: false,
    dedupe: true,
  });
  const rows = await trx
    .selectFrom('savedSearches')
    .select('id')
    .where('id', 'in', ids)
    .execute();
  const existing = new Set(rows.map((row) => row.id));
  const missing = ids.filter((id) => !existing.has(id));
  if (missing.length > 0) {
    throw commandError('write', 'saved-search-not-found', missing.join(', '));
  }
  for (const id of ids) {
    await backend.removeSearch(id);
  }
}
