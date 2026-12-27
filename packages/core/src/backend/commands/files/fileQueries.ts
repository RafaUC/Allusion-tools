import { sql, type Kysely, type Selectable } from 'kysely';

import type { ID } from '../../../vendor/allusion/api/id.ts';
import type { FileDTO } from '../../../vendor/allusion/api/file.ts';
import type { ExtraProperties, ExtraPropertyType, ExtraPropertyValue } from '../../../vendor/allusion/api/extraProperty.ts';
import type { AllusionDB_SQL, Files } from '../../../vendor/allusion/backend/schemaTypes.ts';
import {
  assertBoolean,
  assertId,
  assertNonEmptyString,
  assertRecord,
  clampOption,
  commandError,
} from '../common.ts';
import { buildFileSelectorWhere, type FileSelectorOptions } from './fileFilters.ts';

export type FileOrderField =
  | 'id'
  | 'ino'
  | 'locationId'
  | 'relativePath'
  | 'absolutePath'
  | 'directoryPath'
  | 'tagSorting'
  | 'name'
  | 'extension'
  | 'size'
  | 'width'
  | 'height'
  | 'dateAdded'
  | 'dateModified'
  | 'dateModifiedOS'
  | 'dateModifiedOs'
  | 'dateLastIndexed'
  | 'dateCreated'
  | 'random';

export interface FileListOptions extends FileSelectorOptions {
  orderBy?: FileOrderField;
  order?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
  includeExtraProperties?: boolean;
}

export type FileListItem = Omit<FileDTO, 'extraProperties'> & {
  extraProperties?: ExtraProperties;
};

export interface FileListResult {
  total: number;
  limit: number;
  offset: number;
  returned: number;
  files: FileListItem[];
}

export interface FileLookupInput {
  id?: ID;
  absolutePath?: string;
}

export interface FileTagDetail {
  id: ID;
  name: string;
}

export interface FileVirtualLocationTag {
  id: ID;
  path: string;
}

export interface FileExtraPropertyDetail {
  id: ID;
  name: string;
  type: ExtraPropertyType;
  value: ExtraPropertyValue | null;
}

export interface FileDetails {
  file: FileDTO;
  tagDetails: FileTagDetail[];
  virtualLocationTags: FileVirtualLocationTag[];
  extraPropertyDetails: FileExtraPropertyDetail[];
}

type FileRow = Selectable<Files>;

const ORDER_COLUMNS: Record<Exclude<FileOrderField, 'random'>, string> = {
  id: 'files.id',
  ino: 'files.ino',
  locationId: 'files.location_id',
  relativePath: 'files.relative_path',
  absolutePath: 'files.absolute_path',
  directoryPath: 'files.directory_path',
  tagSorting: 'files.tag_sorting',
  name: 'files.name',
  extension: 'files.extension',
  size: 'files.size',
  width: 'files.width',
  height: 'files.height',
  dateAdded: 'files.date_added',
  dateModified: 'files.date_modified',
  dateModifiedOS: 'files.date_modified_os',
  dateModifiedOs: 'files.date_modified_os',
  dateLastIndexed: 'files.date_last_indexed',
  dateCreated: 'files.date_created',
};

async function mapFileRowsToDtos(
  db: Kysely<AllusionDB_SQL>,
  rows: FileRow[],
): Promise<FileDTO[]> {
  if (rows.length === 0) {
    return [];
  }
  const fileIds = rows.map((row) => row.id);
  const directories = Array.from(new Set(rows.map((row) => row.directoryPath)));
  const [fileTagRows, locationRows, epRows] = await Promise.all([
    db
      .selectFrom('fileTags')
      .select(['fileId', 'tagId'])
      .where('fileId', 'in', fileIds)
      .orderBy('fileId')
      .orderBy('tagId')
      .execute(),
    directories.length === 0
      ? Promise.resolve([])
      : db
          .selectFrom('locationNodes')
          .select(['id', 'path'])
          .where('path', 'in', directories)
          .orderBy('path')
          .orderBy('id')
          .execute(),
    db
      .selectFrom('epValues')
      .select(['fileId', 'epId', 'textValue', 'numberValue', 'timestampValue'])
      .where('fileId', 'in', fileIds)
      .orderBy('fileId')
      .orderBy('epId')
      .execute(),
  ]);

  const tagsByFile = new Map<ID, ID[]>();
  for (const row of fileTagRows) {
    const tags = tagsByFile.get(row.fileId);
    if (tags === undefined) {
      tagsByFile.set(row.fileId, [row.tagId]);
    } else {
      tags.push(row.tagId);
    }
  }
  const locationIdsByPath = new Map<string, ID[]>();
  for (const row of locationRows) {
    const ids = locationIdsByPath.get(row.path);
    if (ids === undefined) {
      locationIdsByPath.set(row.path, [row.id]);
    } else {
      ids.push(row.id);
    }
  }
  const extraPropertiesByFile = new Map<ID, ExtraProperties>();
  for (const row of epRows) {
    const value = row.textValue ?? row.numberValue ?? row.timestampValue;
    if (value === null || value === undefined) {
      continue;
    }
    let properties = extraPropertiesByFile.get(row.fileId);
    if (properties === undefined) {
      properties = {};
      extraPropertiesByFile.set(row.fileId, properties);
    }
    properties[row.epId] = value;
  }

  return rows.map((row) => {
    const tags = new Set<ID>(tagsByFile.get(row.id) ?? []);
    for (const locationId of locationIdsByPath.get(row.directoryPath) ?? []) {
      tags.add(locationId);
    }
    return {
      id: row.id,
      ino: row.ino,
      locationId: row.locationId,
      relativePath: row.relativePath,
      absolutePath: row.absolutePath,
      tags: Array.from(tags).sort(),
      tagSorting: row.tagSorting,
      extraProperties: extraPropertiesByFile.get(row.id) ?? {},
      dateAdded: new Date(row.dateAdded),
      dateModified: new Date(row.dateModified),
      dateModifiedOS: new Date(row.dateModifiedOs),
      dateLastIndexed: new Date(row.dateLastIndexed),
      dateCreated: new Date(row.dateCreated),
      name: row.name,
      extension: row.extension,
      size: row.size,
      width: row.width,
      height: row.height,
    };
  });
}

export async function loadFileDtosByIds(
  db: Kysely<AllusionDB_SQL>,
  fileIds: readonly ID[],
): Promise<FileDTO[]> {
  if (fileIds.length === 0) {
    return [];
  }
  const rows = await db
    .selectFrom('files')
    .selectAll('files')
    .where('id', 'in', [...fileIds])
    .execute();
  const dtoById = new Map(
    (await mapFileRowsToDtos(db, rows)).map((file) => [file.id, file]),
  );
  const result: FileDTO[] = [];
  for (const fileId of fileIds) {
    const file = dtoById.get(fileId);
    if (file !== undefined) {
      result.push(file);
    }
  }
  return result;
}

async function rowExists(
  db: Kysely<AllusionDB_SQL>,
  fileIds: readonly ID[],
): Promise<Map<ID, FileRow>> {
  if (fileIds.length === 0) {
    return new Map();
  }
  const rows = await db
    .selectFrom('files')
    .selectAll('files')
    .where('id', 'in', [...fileIds])
    .execute();
  return new Map(rows.map((row) => [row.id, row]));
}

export async function assertFilesExist(
  db: Kysely<AllusionDB_SQL>,
  fileIds: readonly ID[],
): Promise<void> {
  const rows = await rowExists(db, fileIds);
  const missing = fileIds.filter((id) => !rows.has(id));
  if (missing.length > 0) {
    throw commandError('write', 'file-not-found', missing.join(', '));
  }
}

/** Lists files with typed selector filters, ordering and offset pagination. */
export async function listFiles(
  db: Kysely<AllusionDB_SQL>,
  options: FileListOptions = {},
): Promise<FileListResult> {
  const record = assertRecord(options, 'options', 'read');
  const orderBy = (record.orderBy === undefined ? 'absolutePath' : record.orderBy) as FileOrderField;
  const order = record.order === undefined ? 'asc' : record.order;
  if (order !== 'asc' && order !== 'desc') {
    throw commandError('read', 'invalid-input', 'order must be "asc" or "desc"');
  }
  if (orderBy === 'random') {
    const limit = clampOption(options.limit, 50, 1, 1000);
    const offset = clampOption(options.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const where = await buildFileSelectorWhere(db, options);
    const countRow = await db
      .selectFrom('files')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where(where)
      .executeTakeFirst();
    const rows = await db
      .selectFrom('files')
      .selectAll('files')
      .where(where)
      .orderBy(sql`random()`)
      .limit(limit)
      .offset(offset)
      .execute();
    const files = await mapListResult(db, rows, options.includeExtraProperties !== false);
    return {
      total: Number(countRow?.count ?? 0),
      limit,
      offset,
      returned: files.length,
      files,
    };
  }
  if (ORDER_COLUMNS[orderBy] === undefined) {
    throw commandError('read', 'invalid-input', `unsupported orderBy "${String(orderBy)}"`);
  }
  if (record.includeExtraProperties !== undefined) {
    assertBoolean(record.includeExtraProperties, 'includeExtraProperties', 'read');
  }
  const limit = clampOption(options.limit, 50, 1, 1000);
  const offset = clampOption(options.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const where = await buildFileSelectorWhere(db, options);
  const countRow = await db
    .selectFrom('files')
    .select((eb) => eb.fn.countAll<number>().as('count'))
    .where(where)
    .executeTakeFirst();
  const direction = order === 'desc' ? 'DESC' : 'ASC';
  const rows = await db
    .selectFrom('files')
    .selectAll('files')
    .where(where)
    .orderBy(sql`${sql.ref(ORDER_COLUMNS[orderBy])} ${sql.raw(direction)}`)
    .orderBy(sql`${sql.ref('files.id')} ${sql.raw(direction)}`)
    .limit(limit)
    .offset(offset)
    .execute();
  const files = await mapListResult(db, rows, options.includeExtraProperties !== false);
  return {
    total: Number(countRow?.count ?? 0),
    limit,
    offset,
    returned: files.length,
    files,
  };
}

async function mapListResult(
  db: Kysely<AllusionDB_SQL>,
  rows: FileRow[],
  includeExtraProperties: boolean,
): Promise<FileListItem[]> {
  const dtos = await mapFileRowsToDtos(db, rows);
  if (includeExtraProperties) {
    return dtos;
  }
  return dtos.map((file) => {
    const { extraProperties: _extraProperties, ...rest } = file;
    return rest;
  });
}

/** Reads one file with resolved tag names, virtual location tags and extra-property details. */
export async function getFileDetails(
  db: Kysely<AllusionDB_SQL>,
  input: FileLookupInput,
): Promise<FileDetails> {
  const record = assertRecord(input, 'input', 'read');
  const id = record.id === undefined ? undefined : assertId(record.id, 'id', 'read');
  const absolutePath =
    record.absolutePath === undefined
      ? undefined
      : assertNonEmptyString(record.absolutePath, 'absolutePath', 'read');
  if (id === undefined && absolutePath === undefined) {
    throw commandError('read', 'invalid-input', 'provide a file id or absolutePath');
  }
  let query = db.selectFrom('files').selectAll('files');
  query =
    id !== undefined
      ? query.where('files.id', '=', id)
      : query.where('files.absolutePath', '=', absolutePath as string);
  const row = await query.executeTakeFirst();
  if (row === undefined) {
    throw commandError('read', 'file-not-found', id ?? (absolutePath as string));
  }
  const [file] = await mapFileRowsToDtos(db, [row]);
  if (file === undefined) {
    throw commandError('read', 'file-not-found', row.id);
  }
  const [tagRows, locationRows, epRows] = await Promise.all([
    db
      .selectFrom('fileTags')
      .innerJoin('tags', 'tags.id', 'fileTags.tagId')
      .select(['tags.id as id', 'tags.name as name'])
      .where('fileTags.fileId', '=', row.id)
      .orderBy(sql`tags.name COLLATE NOCASE`)
      .execute(),
    db
      .selectFrom('locationNodes')
      .select(['id', 'path'])
      .where('path', '=', row.directoryPath)
      .orderBy('path')
      .orderBy('id')
      .execute(),
    db
      .selectFrom('epValues')
      .innerJoin('extraProperties', 'extraProperties.id', 'epValues.epId')
      .select([
        'extraProperties.id as id',
        'extraProperties.name as name',
        'extraProperties.type as type',
        'epValues.textValue as textValue',
        'epValues.numberValue as numberValue',
        'epValues.timestampValue as timestampValue',
      ])
      .where('epValues.fileId', '=', row.id)
      .orderBy(sql`extra_properties.name COLLATE NOCASE`)
      .execute(),
  ]);
  return {
    file,
    tagDetails: tagRows.map((tag) => ({ id: tag.id, name: tag.name })),
    virtualLocationTags: locationRows.map((location) => ({
      id: location.id,
      path: location.path,
    })),
    extraPropertyDetails: epRows.map((property) => ({
      id: property.id,
      name: property.name,
      type: property.type,
      value:
        property.textValue ?? property.numberValue ?? property.timestampValue ?? null,
    })),
  };
}
