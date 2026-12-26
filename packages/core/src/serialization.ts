/** ISO-8601 date string used at JSON boundaries. */
export type DateAsString = string;

function jsonError(detail: string): Error {
  return new Error(`json: ${detail}`);
}

function unsupportedValueType(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  if (typeof value === 'object') {
    return Object.getPrototypeOf(value)?.constructor?.name ?? 'object';
  }
  return typeof value;
}

/** Formats a valid Date as an ISO-8601 string for JSON boundaries. */
export const serializeDateForJson = (value: Date): DateAsString => {
  if (Number.isNaN(value.getTime())) {
    throw jsonError('invalid-date');
  }
  return value.toISOString();
};

function serializeValue(value: unknown): unknown {
  if (value instanceof Date) {
    return serializeDateForJson(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => serializeValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw jsonError(`unsupported-value: ${unsupportedValueType(value)}`);
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, serializeValue(item)]),
    );
  }
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return value;
  }
  throw jsonError(`unsupported-value: ${unsupportedValueType(value)}`);
}

/** Deep-clones a JSON-compatible value, converting dates to ISO strings without mutating input. */
export function serializeForJson(value: unknown): unknown {
  return serializeValue(value);
}

/** Parses an ISO-8601 date string from a JSON boundary into a Date, rejecting invalid values. */
export function parseDateValue(value: DateAsString): Date {
  if (typeof value !== 'string' || value.length === 0) {
    throw jsonError(`invalid-date: ${String(value)}`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw jsonError(`invalid-date: ${value}`);
  }
  return date;
}
