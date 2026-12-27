import type { Kysely } from 'kysely';

import {
  ExtraPropertyType,
  type ExtraPropertyDTO,
  type ExtraPropertyValue,
} from '../../../vendor/allusion/api/extraProperty.ts';
import { generateId, type ID } from '../../../vendor/allusion/api/id.ts';
import type Backend from '../../../vendor/allusion/backend/backend.ts';
import type { AllusionDB_SQL } from '../../../vendor/allusion/backend/schemaTypes.ts';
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
}

export interface ExtraPropertyUpdateInput {
  name?: string;
  type?: ExtraPropertyType;
}

export interface SetExtraPropertyValuesInput {
  fileIds: readonly ID[];
  extraPropertyId: ID;
  value: ExtraPropertyValue | null;
  dryRun?: boolean;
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
  const existing = await trx
    .selectFrom('extraProperties')
    .select('id')
    .where('id', '=', id)
    .executeTakeFirst();
  if (existing !== undefined) {
    throw commandError('write', 'extra-property-exists', id);
  }
  await backend.upsertExtraProperty({
    id,
    name,
    type,
    dateAdded: new Date(),
  });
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
  await backend.upsertExtraProperty({
    ...current,
    ...(nextName === undefined ? {} : { name: nextName }),
    ...(nextType === undefined ? {} : { type: nextType }),
  });
  return fetchExtraProperty(backend, id);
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
          timestampValue: null,
        })
        .onConflict((oc) =>
          oc.columns(['fileId', 'epId']).doUpdateSet({
            textValue,
            numberValue,
            timestampValue: null,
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
