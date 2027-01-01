import type { Kysely } from 'kysely';

import { FILE_TAGS_SORTING, type FILE_TAGS_SORTING_TYPE } from '../../../vendor/allusion/api/file.ts';
import type { ID } from '../../../vendor/allusion/api/id.ts';
import type Backend from '../../../vendor/allusion/backend/backend.ts';
import type { AllusionDB_SQL } from '../../../vendor/allusion/backend/schemaTypes.ts';
import {
  assertBoolean,
  assertId,
  assertIdList,
  assertRecord,
  commandError,
} from '../common.ts';
import {
  SYSTEM_TAG_IDS,
  loadTagState,
  markRelatedTagsDirty,
} from '../tags/tagSnapshot.ts';
import { assertFilesExist, loadFileDtosByIds } from './fileQueries.ts';
import type { FileDTO } from '../../../vendor/allusion/api/file.ts';

export interface FileUpdateInput {
  tagSorting?: FILE_TAGS_SORTING_TYPE;
}

export interface DryRunMutationOptions {
  dryRun?: boolean;
}

export interface DeleteFilesResult {
  dryRun: boolean;
  applied: boolean;
  deletedFileIds: ID[];
  dirtyTagIds: ID[];
}

export interface SetFileTagsResult {
  dryRun: boolean;
  applied: boolean;
  fileIds: ID[];
  tagIds: ID[];
  cleared: number;
  added: number;
  dirtyTagIds: ID[];
}

export interface RefreshFileTagCountsResult {
  fileIds: ID[];
  updatedCount: number;
}

export async function refreshFileTagCountsInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  fileIdsInput: readonly ID[],
): Promise<RefreshFileTagCountsResult> {
  const fileIds = assertIdList(fileIdsInput, 'fileIds', 'write', {
    allowEmpty: true,
    dedupe: true,
  });
  if (fileIds.length === 0) {
    return { fileIds, updatedCount: 0 };
  }
  await assertFilesExist(trx, fileIds);
  await backend.refreshFileTagCounts(fileIds);
  return { fileIds, updatedCount: fileIds.length };
}

function dryRunOption(options: unknown): boolean {
  if (options === undefined) {
    return false;
  }
  const record = assertRecord(options, 'options', 'write');
  return record.dryRun === undefined
    ? false
    : assertBoolean(record.dryRun, 'dryRun', 'write');
}

export async function updateFileInTransaction(
  trx: Kysely<AllusionDB_SQL>,
  fileIdInput: ID,
  input: FileUpdateInput,
): Promise<FileDTO> {
  const fileId = assertId(fileIdInput, 'fileId', 'write');
  const record = assertRecord(input, 'input', 'write');
  let tagSorting: FILE_TAGS_SORTING_TYPE | undefined;
  if (record.tagSorting !== undefined) {
    if (
      typeof record.tagSorting !== 'string' ||
      !(FILE_TAGS_SORTING as readonly string[]).includes(record.tagSorting)
    ) {
      throw commandError(
        'write',
        'invalid-input',
        'tagSorting must be "insertion" or "hierarchy"',
      );
    }
    tagSorting = record.tagSorting as FILE_TAGS_SORTING_TYPE;
  }
  await assertFilesExist(trx, [fileId]);
  if (tagSorting !== undefined) {
    await trx
      .updateTable('files')
      .set({ tagSorting })
      .where('id', '=', fileId)
      .execute();
  }
  const [file] = await loadFileDtosByIds(trx, [fileId]);
  if (file === undefined) {
    throw commandError('write', 'file-not-found', fileId);
  }
  return file;
}

export async function deleteFilesInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  fileIdsInput: readonly ID[],
  options: DryRunMutationOptions = {},
): Promise<DeleteFilesResult> {
  const fileIds = assertIdList(fileIdsInput, 'fileIds', 'write', {
    allowEmpty: false,
    dedupe: true,
  });
  const dryRun = dryRunOption(options);
  await assertFilesExist(trx, fileIds);
  const tagRows = await trx
    .selectFrom('fileTags')
    .select('tagId')
    .distinct()
    .where('fileId', 'in', fileIds)
    .execute();
  await backend.removeFiles(fileIds);
  const dirtyTagIds = await markRelatedTagsDirty(
    trx,
    tagRows.map((row) => row.tagId),
  );
  return {
    dryRun,
    applied: !dryRun,
    deletedFileIds: fileIds,
    dirtyTagIds,
  };
}

export async function setFileTagsInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  fileIdsInput: readonly ID[],
  tagIdsInput: readonly ID[],
  options: DryRunMutationOptions = {},
): Promise<SetFileTagsResult> {
  const fileIds = assertIdList(fileIdsInput, 'fileIds', 'write', {
    allowEmpty: false,
    dedupe: true,
  });
  const tagIds = assertIdList(tagIdsInput, 'tagIds', 'write', {
    allowEmpty: true,
    dedupe: true,
  });
  const dryRun = dryRunOption(options);
  await assertFilesExist(trx, fileIds);
  const state = await loadTagState(trx);
  for (const tagId of tagIds) {
    if (SYSTEM_TAG_IDS.has(tagId)) {
      throw commandError('write', 'system-tag', tagId);
    }
    if (!state.tags.has(tagId)) {
      throw commandError('write', 'tag-not-found', tagId);
    }
  }
  const oldRows = await trx
    .selectFrom('fileTags')
    .select('tagId')
    .where('fileId', 'in', fileIds)
    .execute();
  const oldTagIds = Array.from(new Set(oldRows.map((row) => row.tagId)));
  await trx.deleteFrom('fileTags').where('fileId', 'in', fileIds).execute();
  if (tagIds.length > 0) {
    const values: Array<{ fileId: ID; tagId: ID }> = [];
    for (const fileId of fileIds) {
      for (const tagId of tagIds) {
        values.push({ fileId, tagId });
      }
    }
    await trx.insertInto('fileTags').values(values).execute();
  }
  await backend.refreshFileTagCounts(fileIds);
  const seedIds = Array.from(new Set([...oldTagIds, ...tagIds]));
  const dirtyTagIds = await markRelatedTagsDirty(trx, seedIds);
  return {
    dryRun,
    applied: !dryRun,
    fileIds,
    tagIds,
    cleared: oldRows.length,
    added: fileIds.length * tagIds.length,
    dirtyTagIds,
  };
}
