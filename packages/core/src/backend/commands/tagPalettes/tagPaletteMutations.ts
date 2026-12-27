import type { Kysely } from 'kysely';

import type { ID } from '../../../vendor/allusion/api/id.ts';
import type { TagPaletteDTO } from '../../../vendor/allusion/api/tagPalette.ts';
import { generateId } from '../../../vendor/allusion/api/id.ts';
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
import { loadTagState } from '../tags/tagSnapshot.ts';

export interface TagPaletteCreateInput {
  id?: ID;
  name: string;
  index?: number;
  tags?: readonly ID[];
}

export interface TagPaletteUpdateInput {
  name?: string;
  index?: number;
  tags?: readonly ID[];
}

async function assertPaletteTagsExist(
  trx: Kysely<AllusionDB_SQL>,
  tags: readonly ID[],
): Promise<void> {
  const state = await loadTagState(trx);
  const missing = tags.filter((tagId) => !state.tags.has(tagId));
  if (missing.length > 0) {
    throw commandError('write', 'tag-not-found', missing.join(', '));
  }
}

function cleanPaletteTags(value: unknown): ID[] {
  return assertIdList(value, 'tags', 'write', {
    allowEmpty: true,
    dedupe: false,
  });
}

async function fetchPalette(backend: Backend, id: ID): Promise<TagPaletteDTO> {
  const palettes = await backend.fetchTagPalettes();
  const palette = palettes.find((entry) => entry.id === id);
  if (palette === undefined) {
    throw commandError('write', 'tag-palette-not-found', id);
  }
  return palette;
}

export async function createTagPaletteInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  input: TagPaletteCreateInput,
): Promise<TagPaletteDTO> {
  const record = assertRecord(input, 'input', 'write');
  const id =
    record.id === undefined ? generateId() : assertId(record.id, 'id', 'write');
  const name = assertTrimmedString(record.name, 'name', 'write');
  const index =
    record.index === undefined ? 0 : assertInteger(record.index, 'index', 'write');
  const tags = record.tags === undefined ? [] : cleanPaletteTags(record.tags);
  const existing = await trx
    .selectFrom('tagPalettes')
    .select('id')
    .where('id', '=', id)
    .executeTakeFirst();
  if (existing !== undefined) {
    throw commandError('write', 'tag-palette-exists', id);
  }
  await assertPaletteTagsExist(trx, tags);
  await backend.upsertTagPalette({ id, name, index, tags });
  return fetchPalette(backend, id);
}

export async function updateTagPaletteInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  idInput: ID,
  input: TagPaletteUpdateInput,
): Promise<TagPaletteDTO> {
  const id = assertId(idInput, 'id', 'write');
  const record = assertRecord(input, 'input', 'write');
  const current = await fetchPalette(backend, id);
  const name =
    record.name === undefined
      ? current.name
      : assertTrimmedString(record.name, 'name', 'write');
  const index =
    record.index === undefined
      ? current.index
      : assertInteger(record.index, 'index', 'write');
  const tags =
    record.tags === undefined ? current.tags : cleanPaletteTags(record.tags);
  await assertPaletteTagsExist(trx, tags);
  await backend.upsertTagPalette({ id, name, index, tags });
  return fetchPalette(backend, id);
}

export async function deleteTagPalettesInTransaction(
  backend: Backend,
  idsInput: readonly ID[],
): Promise<void> {
  const ids = assertIdList(idsInput, 'ids', 'write', {
    allowEmpty: false,
    dedupe: true,
  });
  const palettes = await backend.fetchTagPalettes();
  const existing = new Set(palettes.map((palette) => palette.id));
  const missing = ids.filter((id) => !existing.has(id));
  if (missing.length > 0) {
    throw commandError('write', 'tag-palette-not-found', missing.join(', '));
  }
  await backend.removeTagPalettes(ids);
}
