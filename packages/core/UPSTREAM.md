# Upstream Allusion Baseline

- Repository: `https://github.com/RafaUC/Allusion`
- Branch: `master`
- Commit: `ef6db88566c8f4bc77fae57138b5fd3c4c9ddcaa` (`ef6db88`)
- Upstream app version: `1.15.0-ruc`

Generated files live under `packages/core/src/vendor/allusion/`. The upstream `src/` prefix is
removed, so `src/api/*` lands in `api/` and `src/backend/*` lands in `backend/`.

Allusion-derived files remain GPL-3.0-only and keep a provenance banner. The upstream
`package.json` declares `ISC`, but the upstream `LICENSE` is GPL-3.0.

## Layout

- Generated (14): `api/` (`data-backup.ts`, `data-storage-search.ts`, `data-storage.ts`,
  `extraProperty.ts`, `file-search.ts`, `file.ts`, `id.ts`, `location.ts`,
  `search-criteria.ts`, `tag.ts`, `tagPalette.ts`) and `backend/` (`backend.ts`,
  `schemaTypes.ts`, `writeProtocol.ts`).
- Hand-written stubs: `backend/config.ts` (`PAD_STRING_LENGTH`, no-op `migrateToLatest`,
  query/error logger), `common/process.ts` (`IS_DEV = false`) and `common/promise.ts`
  (type-only `BatchFetcher`).
- Excluded: `backend/migrations/` (Allusion owns migrations), upstream `backend/config.ts`
  runtime, `backend/backup-scheduler.ts` (Allusion owns backups), `api/layout.ts` and upstream
  Markdown documentation.

## Local adaptations

`scripts/sync-upstream.mjs` prepends the provenance banner, rewrites imports to relative ESM
`.ts` paths, preserves line endings and applies AST-selected patches declared in
`scripts/upstream-patches/manifest.mjs` with native fragments under
`scripts/upstream-patches/fragments/`. Seams cover enum runtime values (`OrderDirection`,
`ExtraPropertyType`), Kysely and better-sqlite3 imports, the read-only open switch, the
backend lifecycle seam (`getDatabase`/`destroyDatabase`), the coordinated-write seam
(`runCoordinatedWrite`) that runs vendored tag mutations inside a caller-owned transaction
without nested transactions, duplicate gate checks or duplicate notifications, and
compatibility, write-grant refusal and legacy-override write-gate behavior.

Later adaptations belong in new or edited manifest entries and fragments so
`sync:upstream:check` keeps detecting drift; do not edit vendored files by hand. See
`scripts/upstream-patches/README.md` for manifest actions and fragments.

## Schema Compatibility

The app owns and runs all migrations. Core requires migrations `000_initial` through
`006_ep_values_cleanup_and_file_tag_count` for general compatibility; `005_extra_property_groups`
remains an optional file-group capability that requires both its app migration marker and the
`extra_properties.is_group` column. Migration 006 removes `ep_values.timestamp_value`, replaces
the Extra Property value indexes with partial `(ep_id, value)` indexes and adds the persisted
`files.tag_count` column backfilled from explicit `file_tags`. Core reads tags and Extra Property
values per returned file page without preaggregate temp tables and keeps `files.tag_count`
aligned through the vendored backend mutation reactions. Core never applies or repairs migrations.

## Refresh

The sync script reads upstream blobs with `git show <commit>:<path>` and never modifies the
upstream checkout. It defaults to the sibling `../Allusion` directory; override it with
`--upstream <path>` or `ALLUSION_UPSTREAM_DIR`.

```sh
# Verify generated files match the recorded commit
node packages/core/scripts/sync-upstream.mjs --check

# Regenerate after changing allusion.upstreamCommit in packages/core/package.json
node packages/core/scripts/sync-upstream.mjs
```

To refresh: update `allusion.upstreamCommit` and related metadata in
`packages/core/package.json`, regenerate, review the diff, update manifest entries and
fragments for any failed selection, then run typecheck, tests and `--check`. Keep stub files
intact and documented here.
