import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  parseDateValue,
  serializeDateForJson,
  serializeForJson,
} from '../src/index.ts';

test('serializes nested DTO values for JSON without mutating the input', () => {
  const added = new Date('2024-02-01T10:00:00.000Z');
  const modified = new Date('2024-03-01T12:30:00.000Z');
  const input = {
    id: 'file-1',
    dateAdded: added,
    nested: {
      dates: [modified, null],
      enabled: true,
      count: 2,
      name: 'img.jpg',
    },
  };

  const serialized = serializeForJson(input);
  assert.deepEqual(serialized, {
    id: 'file-1',
    dateAdded: '2024-02-01T10:00:00.000Z',
    nested: {
      dates: ['2024-03-01T12:30:00.000Z', null],
      enabled: true,
      count: 2,
      name: 'img.jpg',
    },
  });
  assert.notEqual(serialized, input);
  assert.ok(input.dateAdded instanceof Date);
  assert.equal(input.dateAdded.getTime(), added.getTime());
  assert.equal(input.nested.dates[0], modified);
  assert.equal(
    serializeDateForJson(added),
    '2024-02-01T10:00:00.000Z',
  );
});

test('parses stored ISO date strings back into Date values', () => {
  const date = new Date('2024-02-01T10:00:00.000Z');
  const serialized = serializeDateForJson(date);
  const parsed = parseDateValue(serialized);
  assert.ok(parsed instanceof Date);
  assert.equal(parsed.getTime(), date.getTime());
  assert.equal(parseDateValue(serialized).toISOString(), serialized);
  assert.doesNotThrow(() => JSON.stringify(serializeForJson({ at: date })));
});

test('rejects invalid dates and unsupported values at JSON boundaries', () => {
  const invalid = new Date('not-a-date');
  assert.throws(() => serializeDateForJson(invalid), /json: invalid-date/);
  assert.throws(() => serializeForJson({ at: invalid }), /json: invalid-date/);
  assert.throws(() => parseDateValue('not-a-date'), /json: invalid-date: not-a-date/);
  assert.throws(() => parseDateValue(''), /json: invalid-date/);

  class CustomValue {}
  assert.throws(
    () => serializeForJson({ value: new Map() }),
    /json: unsupported-value: Map/,
  );
  assert.throws(
    () => serializeForJson([new CustomValue()]),
    /json: unsupported-value: CustomValue/,
  );
  assert.throws(
    () => serializeForJson(undefined),
    /json: unsupported-value: undefined/,
  );
  assert.throws(
    () => serializeForJson(() => {}),
    /json: unsupported-value: function/,
  );
  assert.throws(
    () => serializeForJson(1n),
    /json: unsupported-value: bigint/,
  );
  assert.throws(
    () => serializeForJson(Number.NaN),
    /json: unsupported-value: number/,
  );
});
