import type { Kysely } from 'kysely';

import {
  ExtraPropertyType,
  normalizeExtraPropertyDTO,
  type ExtraPropertyDTO,
  type ExtraPropertyValue,
  type GroupFileRankOptions,
  type GroupFileRankUpdate,
} from '../../../vendor/allusion/api/extraProperty.ts';
import { generateId, type ID } from '../../../vendor/allusion/api/id.ts';
import type Backend from '../../../vendor/allusion/backend/backend.ts';
import {
  serializeDate,
  type AllusionDB_SQL,
} from '../../../vendor/allusion/backend/schemaTypes.ts';
import { hasFileGroupCapability } from '../../databaseCompatibility.ts';
import {
  assertBoolean,
  assertId,
  assertIdList,
  assertRecord,
  assertTrimmedString,
  commandError,
} from '../common.ts';
import { assertFilesExist } from '../files/fileQueries.ts';

export interface ExtraPropertyCreateInput {
  id?: ID;
  name: string;
  type: ExtraPropertyType;
  isGroup?: boolean;
}

export interface ExtraPropertyUpdateInput {
  name?: string;
  type?: ExtraPropertyType;
  isGroup?: boolean;
}

export interface SetExtraPropertyValuesInput {
  fileIds: readonly ID[];
  extraPropertyId: ID;
  value: ExtraPropertyValue | null;
  dryRun?: boolean;
}

export interface UpdateGroupFileRanksInput {
  groupId: ID;
  updates: readonly GroupFileRankUpdate[];
  collisionMode?: GroupFileRankOptions['collisionMode'];
  dryRun?: boolean;
}

export interface UpdateGroupFileRanksResult {
  dryRun: boolean;
  applied: boolean;
  updateCount: number;
}

export interface SetExtraPropertyValuesResult {
  dryRun: boolean;
  applied: boolean;
  fileIds: ID[];
  extraPropertyId: ID;
  changed: number;
}

function assertExtraPropertyType(value: unknown, field: string): ExtraPropertyType {
  if (value !== ExtraPropertyType.text && value !== ExtraPropertyType.number) {
    throw commandError('write', 'invalid-input', `${field} must be "text" or "number"`);
  }
  return value;
}

export function normalizeUpdateGroupFileRanksInput(
  input: unknown,
): UpdateGroupFileRanksInput & { updates: GroupFileRankUpdate[]; dryRun: boolean } {
  const record = assertRecord(input, 'input', 'write');
  const groupId = assertId(record.groupId, 'groupId', 'write');
  if (!Array.isArray(record.updates)) {
    throw commandError('write', 'invalid-input', 'updates must be an array');
  }
  const updates: GroupFileRankUpdate[] = [];
  const seenFileIds = new Set<ID>();
  for (const [index, rawUpdate] of record.updates.entries()) {
    const update = assertRecord(rawUpdate, `updates[${index}]`, 'write');
    const fileId = assertId(update.fileId, `updates[${index}].fileId`, 'write');
    if (seenFileIds.has(fileId)) {
      throw commandError('write', 'invalid-input', 'updates cannot contain duplicate file IDs');
    }
    const rank = update.rank;
    if (rank !== null && (typeof rank !== 'number' || !Number.isFinite(rank))) {
      throw commandError('write', 'invalid-input', `updates[${index}].rank must be finite or null`);
    }
    seenFileIds.add(fileId);
    updates.push({ fileId, rank });
  }
  let collisionMode: GroupFileRankOptions['collisionMode'];
  if (record.collisionMode !== undefined) {
    if (record.collisionMode !== 'insert' && record.collisionMode !== 'preserve') {
      throw commandError(
        'write',
        'invalid-input',
        'collisionMode must be "insert" or "preserve"',
      );
    }
    collisionMode = record.collisionMode;
  }
  const dryRun =
    record.dryRun === undefined ? false : assertBoolean(record.dryRun, 'dryRun', 'write');
  return {
    groupId,
    updates,
    dryRun,
    ...(collisionMode === undefined ? {} : { collisionMode }),
  };
}

async function upsertExtraProperty(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  property: ExtraPropertyDTO,
): Promise<void> {
  if (await hasFileGroupCapability(trx)) {
    await backend.upsertExtraProperty(property);
    return;
  }
  if (property.isGroup === true) {
    throw commandError('write', 'schema-missing', 'file-group migration is not applied');
  }
  await trx
    .insertInto('extraProperties')
    .values({
      id: property.id,
      type: property.type,
      name: property.name,
      dateAdded: serializeDate(property.dateAdded),
    })
    .onConflict((conflict) =>
      conflict.column('id').doUpdateSet({ type: property.type, name: property.name }),
    )
    .execute();
}

async function fetchExtraProperty(
  backend: Backend,
  id: ID,
): Promise<ExtraPropertyDTO> {
  const properties = await backend.fetchExtraProperties();
  const property = properties.find((entry) => entry.id === id);
  if (property === undefined) {
    throw commandError('write', 'extra-property-not-found', id);
  }
  return property;
}

export async function createExtraPropertyInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  input: ExtraPropertyCreateInput,
): Promise<ExtraPropertyDTO> {
  const record = assertRecord(input, 'input', 'write');
  const id =
    record.id === undefined ? generateId() : assertId(record.id, 'id', 'write');
  const name = assertTrimmedString(record.name, 'name', 'write');
  const type = assertExtraPropertyType(record.type, 'type');
  const isGroup =
    record.isGroup === undefined ? false : assertBoolean(record.isGroup, 'isGroup', 'write');
  const property = normalizeExtraPropertyDTO({
    id,
    name,
    type,
    dateAdded: new Date(),
    isGroup,
  });
  if (property.isGroup === true && !(await hasFileGroupCapability(trx))) {
    throw commandError('write', 'schema-missing', 'file-group migration is not applied');
  }
  const existing = await trx
    .selectFrom('extraProperties')
    .select('id')
    .where('id', '=', id)
    .executeTakeFirst();
  if (existing !== undefined) {
    throw commandError('write', 'extra-property-exists', id);
  }
  await upsertExtraProperty(backend, trx, property);
  return fetchExtraProperty(backend, id);
}

export async function updateExtraPropertyInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  idInput: ID,
  input: ExtraPropertyUpdateInput,
): Promise<ExtraPropertyDTO> {
  const id = assertId(idInput, 'id', 'write');
  const record = assertRecord(input, 'input', 'write');
  const nextName =
    record.name === undefined
      ? undefined
      : assertTrimmedString(record.name, 'name', 'write');
  const nextType =
    record.type === undefined
      ? undefined
      : assertExtraPropertyType(record.type, 'type');
  const nextIsGroup =
    record.isGroup === undefined
      ? undefined
      : assertBoolean(record.isGroup, 'isGroup', 'write');
  const current = await fetchExtraProperty(backend, id);
  if (nextType !== undefined && nextType !== current.type) {
    const valueRow = await trx
      .selectFrom('epValues')
      .select('fileId')
      .where('epId', '=', id)
      .limit(1)
      .executeTakeFirst();
    if (valueRow !== undefined) {
      throw commandError(
        'write',
        'extra-property-type-in-use',
        id,
      );
    }
  }
  const property = normalizeExtraPropertyDTO({
    ...current,
    ...(nextName === undefined ? {} : { name: nextName }),
    ...(nextType === undefined ? {} : { type: nextType }),
    ...(nextIsGroup === undefined ? {} : { isGroup: nextIsGroup }),
  });
  if (property.isGroup === true && !(await hasFileGroupCapability(trx))) {
    throw commandError('write', 'schema-missing', 'file-group migration is not applied');
  }
  await upsertExtraProperty(backend, trx, property);
  return fetchExtraProperty(backend, id);
}

export async function updateGroupFileRanksInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  input: UpdateGroupFileRanksInput & { updates: GroupFileRankUpdate[]; dryRun: boolean },
): Promise<UpdateGroupFileRanksResult> {
  const { groupId, updates, dryRun, collisionMode } = input;
  if (!(await hasFileGroupCapability(trx))) {
    throw commandError('write', 'schema-missing', 'file-group migration is not applied');
  }
  const property = await fetchExtraProperty(backend, groupId);
  if (property.isGroup !== true) {
    throw commandError('write', 'extra-property-not-group', groupId);
  }
  if (property.type !== ExtraPropertyType.number) {
    throw commandError('write', 'invalid-input', 'group ranks require a numeric Extra Property');
  }
  await assertFilesExist(
    trx,
    updates.map(({ fileId }) => fileId),
  );
  await backend.updateGroupFileRanks(
    groupId,
    updates,
    collisionMode === undefined ? undefined : { collisionMode },
  );
  return { dryRun, applied: !dryRun, updateCount: updates.length };
}

export async function deleteExtraPropertiesInTransaction(
  backend: Backend,
  idsInput: readonly ID[],
): Promise<void> {
  const ids = assertIdList(idsInput, 'ids', 'write', {
    allowEmpty: false,
    dedupe: true,
  });
  const properties = await backend.fetchExtraProperties();
  const existing = new Set(properties.map((property) => property.id));
  const missing = ids.filter((id) => !existing.has(id));
  if (missing.length > 0) {
    throw commandError('write', 'extra-property-not-found', missing.join(', '));
  }
  await backend.removeExtraProperties(ids);
}

export async function setExtraPropertyValuesInTransaction(
  backend: Backend,
  trx: Kysely<AllusionDB_SQL>,
  input: SetExtraPropertyValuesInput,
): Promise<SetExtraPropertyValuesResult> {
  const record = assertRecord(input, 'input', 'write');
  const fileIds = assertIdList(record.fileIds, 'fileIds', 'write', {
    allowEmpty: false,
    dedupe: true,
  });
  const extraPropertyId = assertId(record.extraPropertyId, 'extraPropertyId', 'write');
  const dryRun =
    record.dryRun === undefined
      ? false
      : assertBoolean(record.dryRun, 'dryRun', 'write');
  if (record.value === undefined) {
    throw commandError(
      'write',
      'invalid-input',
      'value is required; use null to clear the property from files',
    );
  }
  const property = await fetchExtraProperty(backend, extraPropertyId);
  const value = record.value;
  if (value !== null) {
    if (property.type === ExtraPropertyType.text && typeof value !== 'string') {
      throw commandError(
        'write',
        'invalid-input',
        `extra property "${property.name}" expects a string value`,
      );
    }
    if (
      property.type === ExtraPropertyType.number &&
      (typeof value !== 'number' || !Number.isFinite(value))
    ) {
      throw commandError(
        'write',
        'invalid-input',
        `extra property "${property.name}" expects a finite number value`,
      );
    }
  }
  await assertFilesExist(trx, fileIds);

  let changed = 0;
  if (value === null) {
    const result = await trx
      .deleteFrom('epValues')
      .where('epId', '=', extraPropertyId)
      .where('fileId', 'in', fileIds)
      .executeTakeFirst();
    changed = Number(result.numDeletedRows);
  } else {
    const textValue = property.type === ExtraPropertyType.text ? (value as string) : null;
    const numberValue =
      property.type === ExtraPropertyType.number ? (value as number) : null;
    for (const fileId of fileIds) {
      const result = await trx
        .insertInto('epValues')
        .values({
          fileId,
          epId: extraPropertyId,
          textValue,
          numberValue,
        })
        .onConflict((oc) =>
          oc.columns(['fileId', 'epId']).doUpdateSet({
            textValue,
            numberValue,
          }),
        )
        .executeTakeFirst();
      changed += Number(result.numInsertedOrUpdatedRows ?? 1);
    }
  }
  return {
    dryRun,
    applied: !dryRun,
    fileIds,
    extraPropertyId,
    changed,
  };
}
