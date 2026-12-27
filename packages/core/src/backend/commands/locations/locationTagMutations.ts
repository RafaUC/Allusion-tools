import type { Kysely } from 'kysely';

import type { ID } from '../../../vendor/allusion/api/id.ts';
import type { AllusionDB_SQL } from '../../../vendor/allusion/backend/schemaTypes.ts';
import { assertId, assertIdList, commandError } from '../common.ts';
import { SYSTEM_TAG_IDS, loadTagState } from '../tags/tagSnapshot.ts';

/** Replaces the tags attached to an existing location node without changing the location tree. */
export async function setLocationTagsInTransaction(
  trx: Kysely<AllusionDB_SQL>,
  nodeIdInput: ID,
  tagIdsInput: readonly ID[],
): Promise<void> {
  const nodeId = assertId(nodeIdInput, 'nodeId', 'write');
  const tagIds = assertIdList(tagIdsInput, 'tagIds', 'write', {
    allowEmpty: true,
    dedupe: true,
  });
  const node = await trx
    .selectFrom('locationNodes')
    .select('id')
    .where('id', '=', nodeId)
    .executeTakeFirst();
  if (node === undefined) {
    throw commandError('write', 'location-not-found', nodeId);
  }
  const state = await loadTagState(trx);
  for (const tagId of tagIds) {
    if (SYSTEM_TAG_IDS.has(tagId)) {
      throw commandError('write', 'system-tag', tagId);
    }
    if (!state.tags.has(tagId)) {
      throw commandError('write', 'tag-not-found', tagId);
    }
  }
  await trx.deleteFrom('locationTags').where('nodeId', '=', nodeId).execute();
  if (tagIds.length > 0) {
    await trx
      .insertInto('locationTags')
      .values(tagIds.map((tagId) => ({ nodeId, tagId })))
      .execute();
  }
}
