# `@allusion-tools/core`

Private internal library for the Allusion tools workspace (`mcp`, `tagging-service`).
It is not published to npm or any registry. Node 22+ and pnpm 12.23.x are required.

## Compatibility

Compatible with Allusion app `1.15.0-ruc` (upstream `master` at `ef6db88`). Core requires
migrations `000_initial` through `006_ep_values_cleanup_and_file_tag_count`, recognizes
`005_extra_property_groups` as an optional file-group capability, and supports write protocol v1.
Databases with missing required migrations fail closed for writes; unknown migrations classify as
newer and remain read-only.

## Scripts

- `build` → `dist/`; `typecheck` → source + tests; `test` → temporary SQLite databases and temp build.
- `sync:upstream` / `sync:upstream:check` → regenerate or verify vendored Allusion files; see `UPSTREAM.md`.
- Verification builds should write outside the repo, e.g. `tsc -p tsconfig.json --outDir <temp>`.

## Quick start

```ts
import { openBackendAdapter, resolveCoreConfig } from '@allusion-tools/core';

const config = resolveCoreConfig({ dbPath: 'C:/path/Allusion.sqlite', readOnly: true });
const adapter = await openBackendAdapter(config);
const tags = await adapter.readTags();
await adapter.close();
```

## Configuration

`resolveCoreConfig(input)` resolves the database path and `readOnly` flag in this order:
explicit input → `ALLUSION_TOOLS_*` env vars → optional `allusion-tools.conf` (cwd, then
monorepo root) → defaults (`prod`, `readOnly: false`). Keys:
`ALLUSION_TOOLS_DB_PATH`, `ALLUSION_TOOLS_INSTALLATION_DIR`, `ALLUSION_TOOLS_PROFILE`,
`ALLUSION_TOOLS_READ_ONLY`. Explicit `dbPath`, `installationDir` and `profile` are mutually
exclusive. Errors use `config: ...` codes.

## Lifecycle and writes

`openBackendAdapter` opens an independent adapter; `getSharedBackend` reuses one per
`(dbPath, readOnly)`; `closeSharedBackend` closes it. `BackendAdapter` exposes `config`,
`isClosed`, `allowLegacyWrites`, `onChange`, `openWriteSession`, `withWriteSession`,
`waitForPendingWrites`, `close` and the read/mutation methods below. `backend` and `database`
are low-level escape hatches, not the guarded public contract. Read-only, legacy, newer and
invalid databases follow the compatibility report from `inspectDatabase(adapter)`.

Write sessions coordinate a single SQLite grant; `session.write(options, action)` runs one
mutation in `BEGIN IMMEDIATE`, rolls back on refusal/failure and notifies once after commit.
Refusals reject with `write: refused: <reason>: <operation>`. `dryRun: true` rolls back
without dirty marking or notifications.

## Public API

- **Reads / JSON:** `readTags`, `readFiles`, `searchFiles`, `readFilesByIds`, `readLocations`,
  `readSearches`, `readExtraProperties`, `readTagPalettes`; `serializeForJson`,
  `serializeDateForJson`, `parseDateValue`. DTOs use real `Date` values.
- **Tag mutations/plans:** `createTag`, `updateTag`, `moveTag`, `deleteTag`, `mergeTags`,
  `assignTagToFiles`, `removeTagFromFiles`, `recountTags`, `applyTagPlan`.
  System tags (`root`, `locations_root`) are immutable; parents must exist; cycles, combined
  hierarchy/implication conflicts, and normalized name/alias collisions are rejected; merge
  is leaf-only. Plans execute ordered actions atomically; `{ ref }` labels are plan-local.
- **Tag exploration:** `listTags`, `getTagTree`, `getTagContext`, `getTagOverview`,
  `getTagsContext`, `getTagClosure`. Results are deterministic and bounded; name/alias
  collisions return every matching tag. All reads work in read-only mode.
- **Diagnostics/files/domains:** `getDatabaseInfo`, `getDatabaseSchema`, `getLibraryStats`,
  `optimizeDatabase`; `listFiles`, `getFile`, `updateFile`, `deleteFiles`, `setFileTags`,
  `refreshFileTagCounts`; `createExtraProperty`, `updateExtraProperty`, `deleteExtraProperties`,
  `setExtraPropertyValues`, `updateGroupFileRanks`; numeric Extra Properties may be marked with
  `isGroup` on create/update, and rank changes support finite values, `null` removal,
  decimal collision handling (`collisionMode`) and dry runs;
  `createTagPalette`, `updateTagPalette`, `deleteTagPalettes`;
  `createSavedSearch`, `updateSavedSearch`, `deleteSavedSearches`; `setLocationTags`.
  File DTOs expose `tagCount` (persisted explicit tag count), and file listing/filtering can
  order or filter by `tagCount`.

Mutations accept explicit IDs (no criteria/all-files selector); bulk `deleteFiles`,
`setFileTags` and `setExtraPropertyValues` accept optional `dryRun`. `setFileTags` and
`refreshFileTagCounts` reuse the vendored backend's persisted file tag count reaction. Errors use
grouped codes `config:`, `backend:`, `write:`, `read:` and `json:`.

## Boundaries

No raw SQL execution/authorizer, location-tree mutations, backups/restore or migrations:
those belong to the Allusion app or are intentionally excluded. Core requires the general
000–006 schema (including 006's Extra Property cleanup and persisted `files.tag_count`) and
recognizes the optional 005 file-group capability; group writes require both its migration
marker and `extra_properties.is_group`. Tests use temporary SQLite fixtures only; the real
Allusion database is never touched. Upstream provenance, seams and refresh steps are in
`UPSTREAM.md`; `scripts/sync-upstream.mjs --check` verifies the 14 vendored files. Package metadata
mirrors supported migrations/protocol versions.
