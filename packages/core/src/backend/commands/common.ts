import type { ID } from '../../vendor/allusion/api/id.ts';

export type ErrorPrefix = 'read' | 'write';

export function commandError(prefix: ErrorPrefix, code: string, detail?: string): Error {
  const message = detail ? `${prefix}: ${code}: ${detail}` : `${prefix}: ${code}`;
  return new Error(message);
}

export function assertRecord(
  value: unknown,
  field: string,
  prefix: ErrorPrefix,
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw commandError(prefix, 'invalid-input', `${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function assertString(value: unknown, field: string, prefix: ErrorPrefix): string {
  if (typeof value !== 'string') {
    throw commandError(prefix, 'invalid-input', `${field} must be a string`);
  }
  return value;
}

export function assertNonEmptyString(
  value: unknown,
  field: string,
  prefix: ErrorPrefix,
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw commandError(prefix, 'invalid-input', `${field} must be a non-empty string`);
  }
  return value;
}

export function assertTrimmedString(
  value: unknown,
  field: string,
  prefix: ErrorPrefix,
): string {
  const text = assertNonEmptyString(value, field, prefix).trim();
  if (text.length === 0) {
    throw commandError(prefix, 'invalid-input', `${field} must be a non-empty string`);
  }
  return text;
}

export function assertId(value: unknown, field: string, prefix: ErrorPrefix): ID {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw commandError(prefix, 'invalid-input', `${field} must be a valid id`);
  }
  return value;
}

export function assertBoolean(value: unknown, field: string, prefix: ErrorPrefix): boolean {
  if (typeof value !== 'boolean') {
    throw commandError(prefix, 'invalid-input', `${field} must be a boolean`);
  }
  return value;
}

export function assertInteger(
  value: unknown,
  field: string,
  prefix: ErrorPrefix,
  options: { min?: number } = {},
): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw commandError(prefix, 'invalid-input', `${field} must be an integer`);
  }
  if (options.min !== undefined && value < options.min) {
    throw commandError(
      prefix,
      'invalid-input',
      `${field} must be at least ${options.min}`,
    );
  }
  return value;
}

export function assertIdList(
  value: unknown,
  field: string,
  prefix: ErrorPrefix,
  options: { allowEmpty?: boolean; dedupe?: boolean } = {},
): ID[] {
  if (!Array.isArray(value)) {
    throw commandError(prefix, 'invalid-input', `${field} must be an array of ids`);
  }
  if (options.allowEmpty === false && value.length === 0) {
    throw commandError(prefix, 'invalid-input', `${field} must not be empty`);
  }
  const ids: ID[] = [];
  const seen = new Set<ID>();
  for (const [index, entry] of value.entries()) {
    const id = assertId(entry, `${field}[${index}]`, prefix);
    if (options.dedupe === false || !seen.has(id)) {
      ids.push(id);
    }
    seen.add(id);
  }
  return ids;
}

export function clampOption(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.trunc(numeric)));
}
