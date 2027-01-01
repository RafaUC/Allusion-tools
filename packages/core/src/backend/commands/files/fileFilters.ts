import { sql, type Kysely, type RawBuilder, type SqlBool } from 'kysely';

import type { ID } from '../../../vendor/allusion/api/id.ts';
import type { AllusionDB_SQL } from '../../../vendor/allusion/backend/schemaTypes.ts';
import {
  assertId,
  assertIdList,
  assertRecord,
  assertString,
  commandError,
} from '../common.ts';
import {
  collectTagClosureIds,
  loadTagState,
  type TagState,
} from '../tags/tagSnapshot.ts';

export interface FileCriteriaCondition {
  id?: ID;
  key: string;
  operator: string;
  valueType: 'number' | 'date' | 'string' | 'array' | 'indexSignature';
  value: unknown;
}

export interface FileCriteriaGroup {
  id?: ID;
  name?: string;
  conjunction?: 'and' | 'or';
  children: Array<FileCriteriaGroup | FileCriteriaCondition>;
}

export type FileCriteria = FileCriteriaGroup | FileCriteriaCondition;

export interface FileSelectorOptions {
  fileIds?: readonly ID[];
  nameContains?: string;
  pathContains?: string;
  extension?: string;
  locationId?: ID;
  directoryPath?: string;
  tagIds?: readonly ID[];
  tagMode?: 'any' | 'all';
  untagged?: boolean;
  criteria?: FileCriteria;
}

const STRING_COLUMNS: Record<string, string> = {
  id: 'files.id',
  ino: 'files.ino',
  locationId: 'files.location_id',
  relativePath: 'files.relative_path',
  absolutePath: 'files.absolute_path',
  directoryPath: 'files.directory_path',
  tagSorting: 'files.tag_sorting',
  name: 'files.name',
  extension: 'files.extension',
};

const NUMBER_COLUMNS: Record<string, string> = {
  size: 'files.size',
  width: 'files.width',
  height: 'files.height',
  tagCount: 'files.tag_count',
};

const DATE_COLUMNS: Record<string, string> = {
  dateAdded: 'files.date_added',
  dateModified: 'files.date_modified',
  dateModifiedOS: 'files.date_modified_os',
  dateModifiedOs: 'files.date_modified_os',
  dateLastIndexed: 'files.date_last_indexed',
  dateCreated: 'files.date_created',
};

const TAG_OPERATORS = new Set([
  'contains',
  'notContains',
  'containsRecursively',
  'containsNotRecursively',
]);

const NUMBER_OPERATORS: Record<string, string> = {
  equals: '=',
  notEqual: '!=',
  smallerThan: '<',
  smallerThanOrEquals: '<=',
  greaterThan: '>',
  greaterThanOrEquals: '>=',
};

function invalid(code: string, detail: string): Error {
  return commandError('read', code, detail);
}

function stringFragment(column: string, operator: string, value: string): RawBuilder<SqlBool> {
  const ref = sql.ref(column);
  const lower = value.toLowerCase();
  switch (operator) {
    case 'equals':
      return sql<SqlBool>`${ref} = ${value}`;
    case 'notEqual':
      return sql<SqlBool>`${ref} != ${value}`;
    case 'equalsIgnoreCase':
      return sql<SqlBool>`lower_unicode(${ref}) = ${lower}`;
    case 'contains':
      return sql<SqlBool>`lower_unicode(${ref}) LIKE ${`%${lower}%`}`;
    case 'notContains':
      return sql<SqlBool>`lower_unicode(${ref}) NOT LIKE ${`%${lower}%`}`;
    case 'startsWith':
      return sql<SqlBool>`${ref} LIKE ${`${value}%`}`;
    case 'notStartsWith':
      return sql<SqlBool>`${ref} NOT LIKE ${`${value}%`}`;
    case 'startsWithIgnoreCase':
      return sql<SqlBool>`lower_unicode(${ref}) LIKE ${`${lower}%`}`;
    default:
      throw invalid('invalid-input', `unsupported string operator "${operator}"`);
  }
}

function numberFragment(column: string, operator: string, value: number): RawBuilder<SqlBool> {
  const ref = sql.ref(column);
  const symbol = NUMBER_OPERATORS[operator];
  if (symbol === undefined) {
    throw invalid('invalid-input', `unsupported number operator "${operator}"`);
  }
  return sql<SqlBool>`${ref} ${sql.raw(symbol)} ${value}`;
}

function parseFilterDate(value: unknown): Date {
  const date =
    value instanceof Date
      ? new Date(value.getTime())
      : new Date(value as string | number);
  if (Number.isNaN(date.getTime())) {
    throw invalid('invalid-input', `invalid date value "${String(value)}"`);
  }
  return date;
}

function dateFragment(column: string, operator: string, rawValue: unknown): RawBuilder<SqlBool> {
  const date = parseFilterDate(rawValue);
  const startOfDay = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    0,
    0,
    0,
    0,
  ).getTime();
  const endOfDay = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    23,
    59,
    59,
    999,
  ).getTime();
  const ref = sql.ref(column);
  switch (operator) {
    case 'equals':
      return sql<SqlBool>`(${ref} >= ${startOfDay} AND ${ref} <= ${endOfDay})`;
    case 'notEqual':
      return sql<SqlBool>`(${ref} < ${startOfDay} OR ${ref} > ${endOfDay})`;
    case 'smallerThan':
      return sql<SqlBool>`${ref} < ${startOfDay}`;
    case 'smallerThanOrEquals':
      return sql<SqlBool>`${ref} <= ${endOfDay}`;
    case 'greaterThan':
      return sql<SqlBool>`${ref} > ${endOfDay}`;
    case 'greaterThanOrEquals':
      return sql<SqlBool>`${ref} >= ${startOfDay}`;
    default:
      throw invalid('invalid-input', `unsupported date operator "${operator}"`);
  }
}

function tagCondition(tagIds: readonly ID[], negate: boolean): RawBuilder<SqlBool> {
  if (tagIds.length === 0) {
    return negate
      ? sql<SqlBool>`files.id IN (SELECT file_id FROM file_tags)`
      : sql<SqlBool>`files.id NOT IN (SELECT file_id FROM file_tags)`;
  }
  const idList = sql.join(tagIds.map((id) => sql`${id}`), sql`, `);
  const explicit = sql`SELECT file_id FROM file_tags WHERE tag_id IN (${idList})`;
  const location = sql`SELECT f.id FROM files f
    INNER JOIN location_nodes l ON l.path = f.directory_path
    WHERE l.id IN (${idList})`;
  return negate
    ? sql<SqlBool>`(files.id NOT IN (${explicit}) AND files.id NOT IN (${location}))`
    : sql<SqlBool>`(files.id IN (${explicit}) OR files.id IN (${location}))`;
}

async function resolveTagId(state: TagState, value: unknown): Promise<ID> {
  const id = assertId(value, 'tag id', 'read');
  if (!state.tags.has(id)) {
    throw commandError('read', 'tag-not-found', id);
  }
  return id;
}

async function buildCriteriaFragment(
  nodeInput: unknown,
  getTagState: () => Promise<TagState>,
  resolveExtraPropertyId: (ref: unknown) => Promise<ID>,
): Promise<RawBuilder<SqlBool> | null> {
  const node = assertRecord(nodeInput, 'criteria', 'read');
  if (Array.isArray(node.children)) {
    const conjunction = node.conjunction === undefined ? 'and' : node.conjunction;
    if (conjunction !== 'and' && conjunction !== 'or') {
      throw invalid('invalid-input', 'criteria conjunction must be "and" or "or"');
    }
    const parts: RawBuilder<SqlBool>[] = [];
    for (const child of node.children) {
      const part = await buildCriteriaFragment(
        child,
        getTagState,
        resolveExtraPropertyId,
      );
      if (part !== null) {
        parts.push(part);
      }
    }
    if (parts.length === 0) {
      return null;
    }
    const joined = sql.join(
      parts.map((part) => sql`(${part})`),
      conjunction === 'or' ? sql` OR ` : sql` AND `,
    );
    return sql<SqlBool>`(${joined})`;
  }

  const key = assertString(node.key, 'criteria.key', 'read');
  const operator = assertString(node.operator, 'criteria.operator', 'read');
  const valueType = assertString(node.valueType, 'criteria.valueType', 'read');

  if (valueType === 'string') {
    const column = STRING_COLUMNS[key];
    if (column === undefined) {
      throw invalid('invalid-input', `unsupported string criteria key "${key}"`);
    }
    const value = assertString(node.value, 'criteria.value', 'read');
    return stringFragment(column, operator, value);
  }
  if (valueType === 'number') {
    const column = NUMBER_COLUMNS[key];
    if (column === undefined) {
      throw invalid('invalid-input', `unsupported number criteria key "${key}"`);
    }
    const numeric = Number(node.value);
    if (!Number.isFinite(numeric)) {
      throw invalid('invalid-input', `invalid number value for "${key}"`);
    }
    return numberFragment(column, operator, numeric);
  }
  if (valueType === 'date') {
    const column = DATE_COLUMNS[key];
    if (column === undefined) {
      throw invalid('invalid-input', `unsupported date criteria key "${key}"`);
    }
    return dateFragment(column, operator, node.value);
  }
  if (valueType === 'array') {
    if (key !== 'tags') {
      return null;
    }
    if (!Array.isArray(node.value)) {
      throw invalid('invalid-input', 'tags criteria value must be an array');
    }
    if (!TAG_OPERATORS.has(operator)) {
      throw invalid('invalid-input', `unsupported tag operator "${operator}"`);
    }
    const state = await getTagState();
    const resolvedIds: ID[] = [];
    for (const entry of node.value) {
      resolvedIds.push(await resolveTagId(state, entry));
    }
    const recursive =
      operator === 'containsRecursively' || operator === 'containsNotRecursively';
    const negate = operator === 'notContains' || operator === 'containsNotRecursively';
    const tagIds = Array.from(
      new Set(
        recursive
          ? resolvedIds.flatMap((id) => collectTagClosureIds(state, id))
          : resolvedIds,
      ),
    );
    return tagCondition(tagIds, negate);
  }
  if (valueType === 'indexSignature') {
    if (key !== 'extraProperties') {
      return null;
    }
    if (!Array.isArray(node.value) || node.value.length !== 2) {
      throw invalid(
        'invalid-input',
        'extraProperties criteria require value: [extraPropertyId, value]',
      );
    }
    const propertyId = await resolveExtraPropertyId(node.value[0]);
    const innerValue = node.value[1];
    if (operator === 'existsInFile') {
      return sql<SqlBool>`files.id IN (
        SELECT file_id FROM ep_values WHERE ep_id = ${propertyId}
      )`;
    }
    if (operator === 'notExistsInFile') {
      return sql<SqlBool>`files.id NOT IN (
        SELECT file_id FROM ep_values WHERE ep_id = ${propertyId}
      )`;
    }
    let valueFragment: RawBuilder<SqlBool>;
    if (typeof innerValue === 'number') {
      valueFragment = numberFragment('number_value', operator, innerValue);
    } else if (typeof innerValue === 'string') {
      valueFragment = stringFragment('text_value', operator, innerValue);
    } else {
      throw invalid(
        'invalid-input',
        'extraProperties criteria inner value must be a string or a number',
      );
    }
    return sql<SqlBool>`files.id IN (
      SELECT file_id FROM ep_values
      WHERE ep_id = ${propertyId} AND ${valueFragment}
    )`;
  }
  throw invalid('invalid-input', `unsupported criteria valueType "${valueType}"`);
}

/** Builds a parameterized Kysely predicate for the supported file selector options. */
export async function buildFileSelectorWhere(
  db: Kysely<AllusionDB_SQL>,
  options: FileSelectorOptions,
): Promise<RawBuilder<SqlBool>> {
  const conditions: RawBuilder<SqlBool>[] = [];
  let tagState: TagState | undefined;
  const getTagState = async (): Promise<TagState> => {
    if (tagState === undefined) {
      tagState = await loadTagState(db);
    }
    return tagState;
  };
  let extraProperties: Array<{ id: ID; name: string }> | undefined;
  const resolveExtraPropertyId = async (ref: unknown): Promise<ID> => {
    const needle = assertString(ref, 'extra property reference', 'read');
    if (extraProperties === undefined) {
      extraProperties = await db
        .selectFrom('extraProperties')
        .select(['id', 'name'])
        .execute();
    }
    if (extraProperties.some((property) => property.id === needle)) {
      return needle;
    }
    const matches = extraProperties.filter((property) => property.name === needle);
    if (matches.length === 1) {
      return matches[0].id;
    }
    if (matches.length > 1) {
      throw commandError(
        'read',
        'extra-property-ambiguous',
        `${needle}: ${matches.map((property) => property.id).join(', ')}`,
      );
    }
    throw commandError('read', 'extra-property-not-found', needle);
  };

  if (options.fileIds !== undefined) {
    const fileIds = assertIdList(options.fileIds, 'fileIds', 'read');
    if (fileIds.length === 0) {
      return sql<SqlBool>`FALSE`;
    }
    const list = sql.join(fileIds.map((id) => sql`${id}`), sql`, `);
    conditions.push(sql<SqlBool>`files.id IN (${list})`);
  }
  if (options.nameContains !== undefined) {
    const value = assertString(options.nameContains, 'nameContains', 'read');
    conditions.push(sql<SqlBool>`lower_unicode(files.name) LIKE ${`%${value.toLowerCase()}%`}`);
  }
  if (options.pathContains !== undefined) {
    const value = assertString(options.pathContains, 'pathContains', 'read');
    conditions.push(
      sql<SqlBool>`lower_unicode(files.absolute_path) LIKE ${`%${value.toLowerCase()}%`}`,
    );
  }
  if (options.extension !== undefined) {
    const value = assertString(options.extension, 'extension', 'read');
    conditions.push(sql<SqlBool>`lower_unicode(files.extension) = ${value.toLowerCase()}`);
  }
  if (options.locationId !== undefined) {
    const locationId = assertId(options.locationId, 'locationId', 'read');
    conditions.push(sql<SqlBool>`files.location_id = ${locationId}`);
  }
  if (options.directoryPath !== undefined) {
    const directoryPath = assertString(options.directoryPath, 'directoryPath', 'read');
    conditions.push(sql<SqlBool>`files.directory_path = ${directoryPath}`);
  }
  if (options.untagged === true) {
    conditions.push(
      sql<SqlBool>`NOT EXISTS (
        SELECT 1 FROM file_tags ft WHERE ft.file_id = files.id
      )`,
    );
  }
  if (options.tagMode !== undefined && options.tagMode !== 'any' && options.tagMode !== 'all') {
    throw invalid('invalid-input', 'tagMode must be "any" or "all"');
  }
  if (options.tagIds !== undefined) {
    const tagIds = assertIdList(options.tagIds, 'tagIds', 'read');
    if (tagIds.length > 0) {
      const state = await getTagState();
      const predicates: RawBuilder<SqlBool>[] = [];
      for (const tagId of tagIds) {
        await resolveTagId(state, tagId);
        predicates.push(tagCondition([tagId], false));
      }
      const joined = sql.join(
        predicates.map((predicate) => sql`(${predicate})`),
        options.tagMode === 'all' ? sql` AND ` : sql` OR `,
      );
      conditions.push(sql<SqlBool>`(${joined})`);
    }
  }
  if (options.criteria !== undefined) {
    const criteria = await buildCriteriaFragment(
      options.criteria,
      getTagState,
      resolveExtraPropertyId,
    );
    if (criteria !== null) {
      conditions.push(criteria);
    }
  }
  if (conditions.length === 0) {
    return sql<SqlBool>`TRUE`;
  }
  const joined = sql.join(conditions.map((condition) => sql`(${condition})`), sql` AND `);
  return sql<SqlBool>`(${joined})`;
}
