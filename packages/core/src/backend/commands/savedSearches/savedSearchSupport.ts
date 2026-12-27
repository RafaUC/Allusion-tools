import type { FileSearchDTO, SearchGroupDTO } from '../../../vendor/allusion/api/file-search.ts';
import type { ID } from '../../../vendor/allusion/api/id.ts';
import { generateId } from '../../../vendor/allusion/api/id.ts';
import type { CriteriaValueType, SearchCriteria } from '../../../vendor/allusion/api/search-criteria.ts';
import { parseDateValue } from '../../../serialization.ts';
import {
  assertId,
  assertInteger,
  assertNonEmptyString,
  assertRecord,
  assertTrimmedString,
  commandError,
} from '../common.ts';

const CRITERIA_VALUE_TYPES = ['number', 'date', 'string', 'array', 'indexSignature'] as const;

function parseStoredSearchDate(value: unknown): Date {
  if (typeof value === 'number') {
    return new Date(value);
  }
  if (typeof value === 'string') {
    let parsed: unknown = value.trim();
    try {
      parsed = JSON.parse(value.trim());
    } catch {
      // Plain unquoted ISO strings are accepted as stored text.
    }
    if (typeof parsed === 'number') {
      return new Date(parsed);
    }
    if (typeof parsed === 'string') {
      return parseDateValue(parsed);
    }
  }
  throw new Error(`json: invalid-date: ${String(value)}`);
}

function normalizeSearchCriteria(criteria: SearchCriteria): SearchCriteria {
  if (criteria.valueType !== 'date' || criteria.value instanceof Date) {
    return criteria;
  }
  return {
    ...(criteria as SearchCriteria & { valueType: 'date' }),
    value: parseStoredSearchDate(criteria.value),
  } as SearchCriteria;
}

function normalizeSearchGroup(group: SearchGroupDTO): SearchGroupDTO {
  return {
    id: group.id,
    name: group.name,
    conjunction: group.conjunction,
    children: group.children.map((child) =>
      'children' in child
        ? normalizeSearchGroup(child)
        : normalizeSearchCriteria(child as SearchCriteria),
    ),
  };
}

/** Converts stored search date criteria to real Date values recursively. */
export function normalizeSavedSearchDates(searches: FileSearchDTO[]): FileSearchDTO[] {
  return searches.map((search) => ({
    ...search,
    rootGroup: normalizeSearchGroup(search.rootGroup),
  }));
}

function assertCriteriaValueType(value: unknown, field: string): CriteriaValueType {
  if (
    typeof value !== 'string' ||
    !(CRITERIA_VALUE_TYPES as readonly string[]).includes(value)
  ) {
    throw commandError(
      'write',
      'invalid-input',
      `${field} must be one of ${CRITERIA_VALUE_TYPES.join(', ')}`,
    );
  }
  return value as CriteriaValueType;
}

function validateCriteriaValue(value: unknown, valueType: CriteriaValueType, field: string): void {
  if (value === undefined) {
    throw commandError('write', 'invalid-input', `${field} is required`);
  }
  if (valueType === 'string' && typeof value !== 'string') {
    throw commandError('write', 'invalid-input', `${field} must be a string`);
  }
  if (valueType === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw commandError('write', 'invalid-input', `${field} must be a finite number`);
  }
  if (valueType === 'date') {
    try {
      if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) {
          throw new Error('invalid date');
        }
      } else {
        parseStoredSearchDate(value);
      }
    } catch {
      throw commandError('write', 'invalid-input', `${field} must be a valid date`);
    }
  }
  if (valueType === 'array' && !Array.isArray(value)) {
    throw commandError('write', 'invalid-input', `${field} must be an array`);
  }
  if (
    valueType === 'indexSignature' &&
    (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string')
  ) {
    throw commandError(
      'write',
      'invalid-input',
      `${field} must be [extraPropertyId, value]`,
    );
  }
}

function prepareSearchGroup(
  input: unknown,
  field: string,
  seenIds: Set<ID>,
): SearchGroupDTO {
  const group = assertRecord(input, field, 'write');
  const id =
    group.id === undefined
      ? generateId()
      : assertId(group.id, `${field}.id`, 'write');
  if (seenIds.has(id)) {
    throw commandError('write', 'invalid-input', `duplicate search tree id "${id}"`);
  }
  seenIds.add(id);
  const name =
    group.name === undefined
      ? id
      : assertTrimmedString(group.name, `${field}.name`, 'write');
  const conjunction = group.conjunction === undefined ? 'and' : group.conjunction;
  if (conjunction !== 'and' && conjunction !== 'or') {
    throw commandError(
      'write',
      'invalid-input',
      `${field}.conjunction must be "and" or "or"`,
    );
  }
  const rawChildren = group.children === undefined ? [] : group.children;
  if (!Array.isArray(rawChildren)) {
    throw commandError('write', 'invalid-input', `${field}.children must be an array`);
  }
  const children: Array<SearchGroupDTO | SearchCriteria> = [];
  for (const [index, childInput] of rawChildren.entries()) {
    const childField = `${field}.children[${index}]`;
    const child = assertRecord(childInput, childField, 'write');
    if ('children' in child) {
      children.push(prepareSearchGroup(child, childField, seenIds));
      continue;
    }
    const childId =
      child.id === undefined
        ? generateId()
        : assertId(child.id, `${childField}.id`, 'write');
    if (seenIds.has(childId)) {
      throw commandError('write', 'invalid-input', `duplicate search tree id "${childId}"`);
    }
    seenIds.add(childId);
    const key = assertNonEmptyString(child.key, `${childField}.key`, 'write');
    const operator = assertNonEmptyString(
      child.operator,
      `${childField}.operator`,
      'write',
    );
    const valueType = assertCriteriaValueType(child.valueType, `${childField}.valueType`);
    validateCriteriaValue(child.value, valueType, `${childField}.value`);
    children.push({
      id: childId,
      key,
      operator,
      valueType,
      value: child.value,
    } as SearchCriteria);
  }
  return { id, name, conjunction, children };
}

/** Validates and fills a saved-search root group before passing it to the backend. */
export function prepareSearchTree(rootGroup: unknown): SearchGroupDTO {
  return prepareSearchGroup(rootGroup, 'rootGroup', new Set());
}

export function assertRootGroupProvided(value: unknown): SearchGroupDTO {
  if (value === undefined) {
    throw commandError('write', 'invalid-input', 'rootGroup is required');
  }
  return prepareSearchTree(value);
}

export function assertSearchIndex(value: unknown): number {
  return assertInteger(value, 'index', 'write');
}
