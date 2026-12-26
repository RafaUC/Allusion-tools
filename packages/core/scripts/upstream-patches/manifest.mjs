/**
 * Ordered upstream adaptations grouped by vendored target path.
 *
 * Each entry names the vendored `target`, a semantic AST `action`/`select`, and a native
 * TypeScript `fragment` applied to the upstream source. Add or reorder entries here.
 */
export const PATCH_MANIFEST = [
  {
    id: 'api-order-direction-enum',
    target: 'api/data-storage-search.ts',
    action: 'replaceEnum',
    select: { name: 'OrderDirection' },
    fragment: 'fragments/api/order-direction.ts',
  },
  {
    id: 'api-extra-property-type-enum',
    target: 'api/extraProperty.ts',
    action: 'replaceEnum',
    select: { name: 'ExtraPropertyType' },
    fragment: 'fragments/api/extra-property-type.ts',
  },
  {
    id: 'backend-kysely-update-object-import',
    target: 'backend/backend.ts',
    action: 'replaceImport',
    select: { module: 'kysely/dist/cjs/parser/update-set-parser' },
    fragment: 'fragments/backend/kysely-update-object-import.ts',
  },
  {
    id: 'backend-sqlite-import',
    target: 'backend/backend.ts',
    action: 'replaceStatements',
    select: { names: ['nodeRequire', 'SQLite'] },
    fragment: 'fragments/backend/sqlite-esm-import.ts',
  },
  {
    id: 'backend-readonly-open',
    target: 'backend/backend.ts',
    action: 'replaceVariableStatement',
    select: {
      className: 'Backend',
      method: 'init',
      variable: 'database',
      includeLeadingComments: true,
    },
    fragment: 'fragments/backend/readonly-open.ts',
  },
  {
    id: 'backend-lifecycle-seam',
    target: 'backend/backend.ts',
    action: 'insertBeforeMember',
    select: { className: 'Backend', member: '#readProtocolSnapshot' },
    fragment: 'fragments/backend/lifecycle-seam.ts',
  },
  {
    id: 'backend-compatibility-import',
    target: 'backend/writeProtocol.ts',
    action: 'replaceImport',
    select: { module: './schemaTypes.ts' },
    fragment: 'fragments/backend/compatibility-import.ts',
  },
  {
    id: 'backend-write-refusal-reasons',
    target: 'backend/writeProtocol.ts',
    action: 'replaceTypeAlias',
    select: { name: 'WriteRefusalReason' },
    fragment: 'fragments/backend/refusal-reasons.ts',
  },
  {
    id: 'backend-strict-write-access',
    target: 'backend/writeProtocol.ts',
    action: 'replaceFunction',
    select: { name: 'checkWriteAccess', includeLeadingComments: true },
    fragment: 'fragments/backend/strict-write-access.ts',
  },
  {
    id: 'backend-write-gate-allow-legacy',
    target: 'backend/backend.ts',
    action: 'replaceVariableStatement',
    select: {
      className: 'Backend',
      method: '#requireWriteAccess',
      variable: 'access',
    },
    fragment: 'fragments/backend/write-gate-allow-legacy.ts',
  },
  {
    id: 'backend-write-seam',
    target: 'backend/backend.ts',
    action: 'insertBeforeMember',
    select: { className: 'Backend', member: '#readProtocolSnapshot' },
    fragment: 'fragments/backend/write-seam.ts',
  },
  {
    id: 'backend-coordinated-write-seam',
    target: 'backend/backend.ts',
    action: 'insertBeforeMember',
    select: { className: 'Backend', member: '#readProtocolSnapshot' },
    fragment: 'fragments/backend/coordinated-write-seam.ts',
  },
];
