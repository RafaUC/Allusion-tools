# Upstream Allusion Baseline

## Upstream source

- Repository: `https://github.com/RafaUC/Allusion`
- Branch: `feature/write-grant`
- Commit: `39191d0769f1f682f1cae2d91f95696081c37a4a` (`39191d07`)
- Upstream app version: `1.14.0-ruc`

The generated files live under `packages/core/src/vendor/allusion/`. The `src/` prefix is removed
from upstream paths, so `src/api/*` lands in `api/` and `src/backend/*` lands in `backend/`.

## License

Allusion-derived files remain under GPL-3.0-only. This repository's `LICENSE` is GPL-3.0. The
upstream `package.json` declares `ISC`, but the upstream `LICENSE` file is GPL-3.0; every generated
file keeps a provenance banner.

## Generated files (14)

- `api/`: `data-backup.ts`, `data-storage-search.ts`, `data-storage.ts`, `extraProperty.ts`,
  `file-search.ts`, `file.ts`, `id.ts`, `location.ts`, `search-criteria.ts`, `tag.ts`,
  `tagPalette.ts`
- `backend/`: `backend.ts`, `schemaTypes.ts`, `writeProtocol.ts`

## Hand-written stubs (not generated)

These files replace upstream modules that core does not copy. They exist only to provide the static
values or types imported by the generated modules:

- `backend/config.ts`: `PAD_STRING_LENGTH`, a no-op `migrateToLatest` (Allusion owns migrations)
  and the Kysely query/error logger from upstream config.
- `common/process.ts`: static `IS_DEV = false`.
- `common/promise.ts`: type-only `BatchFetcher` used by `api/data-storage.ts`.

## Excluded upstream files

- `src/backend/migrations/` — migrations are owned by the Allusion app; core expects to open a
  database that Allusion has already migrated.
- `src/backend/config.ts` — upstream migration registry, environment and logger code; replaced by
  the stub above.
- `common/promise.ts` and `common/process.ts` runtime code — replaced by the minimal stubs above.
- `src/backend/backup-scheduler.ts` — backups are owned by the Allusion app.
- `src/api/layout.ts` — frontend layout types not used by the database layer.
- Upstream Markdown documentation (`backend/README.md`, `backend/writeProtocol.md`).

## Local adaptations applied to generated files

`packages/core/scripts/sync-upstream.mjs` performs only these generic mechanical changes:

1. Prepends the provenance banner.
2. Rewrites import specifiers to ESM `.ts` relative paths:
   - `src/*` and `common/*` aliases become relative paths into the vendored tree.
   - Extensionless relative imports gain `.ts`.
3. Parses upstream text with LF line endings, writes LF on new files and preserves an existing
   file's line-ending style on rewrite so regenerated files stay clean in Git.

File-specific changes are declared in `packages/core/scripts/upstream-patches/manifest.mjs` and
applied as native TypeScript fragments from `packages/core/scripts/upstream-patches/fragments/`
(see that directory's `README.md`). `sync-upstream.mjs` locates each target with the TypeScript
compiler API using semantic selectors (imports, enum names, variable statements, class members)
rather than source-text anchors, and fails loudly when a selection is missing or ambiguous:

- `api-order-direction-enum` — replaces the `OrderDirection` const enum with an object plus
  derived type, keeping runtime values (`Asc: 0`, `Desc: 1`).
- `api-extra-property-type-enum` — replaces the `ExtraPropertyType` enum with an object plus
  derived type, keeping runtime values (`text`, `number`).
- `backend-kysely-update-object-import` — replaces the deep Kysely type import with
  `import type { UpdateObject } from 'kysely'`.
- `backend-sqlite-import` — replaces the upstream `require('better-sqlite3')` variable statements
  with an ESM default import.
- `backend-readonly-open` — replaces the commented upstream read-only switch so `init()` opens
  the SQLite handle with `readonly: mode === 'readonly'`, including its leading comments.
- `backend-lifecycle-seam` - inserts a marked `BEGIN/END core seam` block before
  `#readProtocolSnapshot()` with `getDatabase()` (returns the owned Kysely connection for core
  services) and `destroyDatabase()` (closes the Kysely connection and SQLite handle).
- `backend-compatibility-import` - replaces the `schemaTypes` import in `writeProtocol.ts` to add
  the core compatibility evaluator and primary-reason helper used by the write gate.
- `backend-write-refusal-reasons` - replaces the `WriteRefusalReason` type alias to add
  `legacy-database`, `protocol-version`, `schema-missing`, `schema-newer` and `database-invalid`.
- `backend-strict-write-access` - replaces `checkWriteAccess` so the shared compatibility
  evaluator runs first, unsupported schemas/protocols fail closed, and legacy databases fail
  closed unless `allowLegacyWrites` is enabled.
- `backend-write-gate-allow-legacy` - replaces the `access` variable statement inside
  `#requireWriteAccess()` so the backend gate supplies the current time and legacy-write flag.
- `backend-write-seam` - inserts a member block before `#readProtocolSnapshot()` with the
  per-instance `#allowLegacyWrites` flag, `setAllowLegacyWrites()`, `markQueryDirty()` and
  `reportWriteRefusal()` used by the core write coordinator.

Later lifecycle or write-session changes belong in new or edited manifest entries and fragments
so `--check` keeps detecting drift; prefer small AST-selected replacements and member insertions
over replacing whole upstream methods.

## Refresh procedure

The sync script reads upstream blobs with `git show <commit>:<path>`; it never checks out, fetches
or writes in the upstream repository. The upstream checkout defaults to the sibling `../Allusion`
directory; override it with `--upstream <path>` or `ALLUSION_UPSTREAM_DIR`.

```sh
# Verify generated files match the recorded commit
node packages/core/scripts/sync-upstream.mjs --check

# Regenerate after changing allusion.upstreamCommit in packages/core/package.json
node packages/core/scripts/sync-upstream.mjs
```

Refresh steps: update `allusion.upstreamCommit` (and related metadata) in
`packages/core/package.json`, run the write command, review the diff, then run typecheck, tests and
`--check`. Stub files are kept untouched and checked for existence. If a manifest selection
fails after an upstream refresh, update the matching entry/fragment under
`scripts/upstream-patches/` and record seam changes in this file.

## Baseline contract tests

- `test/vendorBaseline.test.ts` checks the runtime DTO values, protocol constants and strict
  write-grant helper behavior (legacy refusal with explicit override, protocol-version refusal,
  ownership/staleness and release) on temporary databases.
- `test/coreConfig.test.ts` checks resolving the database path from an installed or portable
  Allusion installation directory.
- `test/backendAdapter.test.ts` checks the shared lifecycle, default external owner,
  close/grant/timer behavior, read-only enforcement and upstream seam behavior on temporary
  databases.
- `test/writeSession.test.ts` checks fail-closed legacy/version/missing-grant handling, the
  backend write gate, session claim/handover/heartbeat/release, serialized sessions, guarded
  write commit/rollback/refusal with structured causes, notification isolation and pending-write
  draining/close cleanup on temporary databases.
- `test/compatibility.test.ts` checks compatibility metadata alignment, deterministic
  compatible/legacy/newer/invalid classification from the migration ledger and protocol state,
  the shallow read-only report, legacy override scope and write refusal with clear reasons.

Tests compile to a throwaway directory under the OS temp folder through
`packages/core/scripts/run-tests.mjs`; the repository receives no test build output.
