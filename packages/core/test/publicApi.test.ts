import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import * as core from '../src/index.ts';

const EXPECTED_RUNTIME_EXPORTS = [
  'BackendAdapter',
  'openBackendAdapter',
  'getSharedBackend',
  'closeSharedBackend',
  'SUPPORTED_MIGRATIONS',
  'REQUIRED_MIGRATIONS',
  'OPTIONAL_MIGRATIONS',
  'SUPPORTED_PROTOCOL_VERSION',
  'inspectDatabase',
  'resolveCoreConfig',
  'AllusionProfiles',
  'serializeDateForJson',
  'serializeForJson',
  'parseDateValue',
  'generateId',
  'ROOT_TAG_ID',
  'ROOT_LOCATIONS_TAG_ID',
  'FILE_TAGS_SORTING',
  'IMG_EXTENSIONS',
  'ExtraPropertyType',
  'detectExtraPropertyType',
  'getExtraPropertyDefaultValue',
  'normalizeExtraPropertyDTO',
  'BinaryOperators',
  'TagOperators',
  'ArrayOperators',
  'OrderDirection',
  'SearchConjunctions',
  'NumberOperators',
  'StringOperators',
];

const EXCLUDED_RUNTIME_EXPORTS = [
  'querySql',
  'executeSql',
  'backupDatabase',
  'backupDb',
  'createBackup',
  'DataBackup',
  'DataStorage',
];

const EXPECTED_ADAPTER_METHODS = [
  'readTags',
  'readFiles',
  'searchFiles',
  'readFilesByIds',
  'readLocations',
  'readSearches',
  'readExtraProperties',
  'readTagPalettes',
  'listTags',
  'getTagTree',
  'getTagContext',
  'getTagOverview',
  'getTagsContext',
  'validateTags',
  'getTagClosure',
  'getDatabaseInfo',
  'getDatabaseSchema',
  'getLibraryStats',
  'listFiles',
  'getFile',
  'updateFile',
  'deleteFiles',
  'setFileTags',
  'refreshFileTagCounts',
  'createExtraProperty',
  'updateExtraProperty',
  'deleteExtraProperties',
  'setExtraPropertyValues',
  'updateGroupFileRanks',
  'createTagPalette',
  'updateTagPalette',
  'deleteTagPalettes',
  'createSavedSearch',
  'updateSavedSearch',
  'deleteSavedSearches',
  'setLocationTags',
  'optimizeDatabase',
  'createTag',
  'updateTag',
  'moveTag',
  'deleteTag',
  'mergeTags',
  'assignTagToFiles',
  'removeTagFromFiles',
  'recountTags',
  'applyTagPlan',
  'onChange',
  'openWriteSession',
  'withWriteSession',
  'waitForPendingWrites',
  'close',
];

test('publishes a coherent runtime surface without raw SQL or backup APIs', () => {
  const exports = core as Record<string, unknown>;
  for (const name of EXPECTED_RUNTIME_EXPORTS) {
    assert.notEqual(exports[name], undefined, `missing export: ${name}`);
  }
  for (const name of EXCLUDED_RUNTIME_EXPORTS) {
    assert.equal(exports[name], undefined, `unexpected export: ${name}`);
  }

  const prototypeNames = new Set(
    Object.getOwnPropertyNames(core.BackendAdapter.prototype),
  );
  for (const method of EXPECTED_ADAPTER_METHODS) {
    assert.equal(prototypeNames.has(method), true, `missing adapter method: ${method}`);
  }
  for (const method of ['querySql', 'executeSql', 'backupDatabase', 'addLocation', 'updateLocation', 'deleteLocation']) {
    assert.equal(prototypeNames.has(method), false, `unexpected adapter method: ${method}`);
  }
});

test('keeps the repository and workspace packages private', () => {
  const manifests = [
    'package.json',
    '../mcp/package.json',
    '../tagging-service/package.json',
    '../../package.json',
  ];
  for (const manifestPath of manifests) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      private?: unknown;
    };
    assert.equal(manifest.private, true, `${manifestPath} must set private: true`);
  }
});
