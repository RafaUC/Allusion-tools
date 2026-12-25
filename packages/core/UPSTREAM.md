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

`packages/core/scripts/sync-upstream.mjs` applies only these deterministic changes:

1. Prepends the provenance banner.
2. Rewrites import specifiers to ESM `.ts` relative paths:
   - `src/*` and `common/*` aliases become relative paths into the vendored tree.
   - Extensionless relative imports gain `.ts`.
3. Replaces the `require('better-sqlite3')` block in `backend.ts` with an ESM default import.
4. Replaces the deep Kysely type import `kysely/dist/cjs/parser/update-set-parser` with
   `import type { UpdateObject } from 'kysely'`.
5. Converts two TypeScript enums to `as const` objects plus derived types, keeping runtime values:
   `OrderDirection` (`Asc: 0`, `Desc: 1`) and `ExtraPropertyType` (`text`, `number`).
6. Normalizes line endings to LF.

Behavioral changes for the core lifecycle and write sessions belong to later features and must be
added as deterministic script fixes or documented seams so `--check` keeps detecting drift.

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
`--check`. Stub files are kept untouched and checked for existence.

## Baseline contract tests

- `test/vendorBaseline.test.ts` checks the runtime DTO values, protocol constants and write-grant
  helper behavior on temporary databases.
- `test/coreConfig.test.ts` checks resolving the database path from an installed or portable
  Allusion installation directory.

Tests compile to a throwaway directory under the OS temp folder through
`packages/core/scripts/run-tests.mjs`; the repository receives no test build output.
