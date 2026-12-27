# `@allusion-tools/core`

Shared Allusion database, protocol and tool library for `cli`, `mcp` and `tagging-service`.

## Requirements and scripts

- Node.js 22 or newer; pnpm 12.23.x is the only supported package manager.
- Install from the repository root with `pnpm install`.
- From `packages/core`: `build` (`dist/`), `typecheck`, `test` (temporary databases),
  `sync:upstream` and `sync:upstream:check`. See `UPSTREAM.md` for vendored sources and patches.
- Verification builds should write outside the repository (for example `tsc --outDir <temp>`).

## Configuration

`resolveCoreConfig(input)` resolves the database path and read-only flag.

Precedence: explicit input, `ALLUSION_TOOLS_*` environment variables, optional
`allusion-tools.conf` in the working directory or monorepo root, then built-in defaults
(`prod` profile, `readOnly: false`).

- Keys: `ALLUSION_TOOLS_DB_PATH`, `ALLUSION_TOOLS_INSTALLATION_DIR`, `ALLUSION_TOOLS_PROFILE`
  and `ALLUSION_TOOLS_READ_ONLY` (`1/true/yes/on` or `0/false/no/off`).
- Database choice: `dbPath`, then installation directory (`<dir>/db/Allusion.sqlite` or
  portable `<dir>/Allusion/db/Allusion.sqlite`), then profile (`prod` uses `Allusion`, `dev`
  uses `AllusionDev`; path `<appData>/<name>/db/Allusion.sqlite`).
- Explicit `dbPath`, `installationDir` and `profile` are mutually exclusive.
- Config file: flat `KEY=VALUE` lines with `#` comments. Relative paths resolve against the
  file directory, explicit/env relative paths against the working directory, `~` expands to
  home, and the resolved database must exist.
- Errors use short `config: ...` codes. The resolved configuration is logged once to stderr as
  `[core-config] {...}`.

## Database lifecycle

`openBackendAdapter(config, options?)` opens an independent adapter;
`getSharedBackend(config, options?)` returns the process-wide adapter (same `dbPath` and
`readOnly`, first options win, conflicting config fails with `backend: shared-config-conflict`);
`closeSharedBackend()` closes it.

`BackendAdapter` exposes `config`, `backend`, `database`, `isClosed`, `allowLegacyWrites`,
`onChange`, `openWriteSession`, `withWriteSession`, `waitForPendingWrites`, typed reads and
`close`. Opening initializes the backend without running migrations; read-only mode opens
SQLite read-only and skips initialization writes. External writes default to actor `external`;
legacy databases without `write_grant` fail closed unless `allowLegacyWrites` is enabled.
Diagnostics log to stderr with `[core-backend]` / `[core-write-protocol]` prefixes and errors
use grouped codes (`backend: ...`, `write: ...`, `read: ...`, `json: ...`).

### Write sessions

`openWriteSession(options?)` / `withWriteSession(options, action)` returns a `WriteSession`
with external-writer defaults (`heartbeat: false`, `requestHandover: true`). It claims the
grant with SQLite CAS (polling at 250ms, waiting up to 15s), serializes sessions per adapter
and coordinates processes through WAL and the grant row, supports manual or timed
`heartbeat()`, and releases idempotently.

`session.write(options, action)` runs one mutation in `BEGIN IMMEDIATE`, rechecks write access,
rolls back on refusal or failure, and notifies listeners only after commit. Refusals call
`onWriteRefused` and reject with `write: refused: <reason>: <operation>`. `dryRun: true` runs
the action and rolls back without marking queries dirty or notifying. Change notifications
are payload-free `onChange(listener)` callbacks fired after committed writes; listener errors
are caught and logged. `close()` drains pending writes, releases sessions and cleans up.

### Database compatibility

`inspectDatabase(adapter)` returns a shallow read-only report: `status` (`compatible`,
`legacy`, `newer` or `invalid`), `migrations`, `protocol`, `canRead`, `canWrite` and `reasons`.
It never migrates or repairs databases. Backend writes and guarded direct writes evaluate the
same report before mutating or notifying; `allowLegacyWrites` only relaxes legacy databases
without the write protocol.

### Typed DTO reads and JSON dates

`@allusion-tools/core` re-exports Allusion DTO/search types, operators, constants and helpers
plus JSON date codec functions and `FileReadOptions`; backup and storage interfaces
(`DataBackup`, `DataStorage`) are excluded.

`BackendAdapter` typed reads delegate to the vendored backend: `readTags(ids?)`,
`readFiles(options?)`, `searchFiles(criteria, options?)`, `readFilesByIds(ids)`,
`readLocations()`, `readSearches()`, `readExtraProperties()` and `readTagPalettes()`. Returned
DTOs use real `Date` values (saved-search date criteria are normalized); empty id lists return
`[]`. File reads accept `order`, `direction`, `useNaturalOrdering`, `limit`, `pagination`,
`cursor` and `extraPropertyID`, defaulting to `dateAdded` ascending with natural ordering off.
Limits must be positive whole numbers (`read: invalid-limit: <value>`). Reads require an open
adapter (`backend: closed`), work in read-only mode and do not re-run compatibility inspection.
At JSON boundaries use `serializeForJson(value)` (non-mutating deep conversion of valid `Date`
values to ISO strings), `serializeDateForJson(date)` and `parseDateValue(value)`. Invalid dates
fail with `json: invalid-date...`; unsupported values fail with `json: unsupported-value: <type>`.

### Typed tag mutations

`BackendAdapter` exposes guarded tag mutations: `createTag(input)`, `updateTag(id, input)`,
`moveTag(id, input)`, `deleteTag(id)`, `mergeTags(input)`, `assignTagToFiles(id, fileIds)`,
`removeTagFromFiles(id, fileIds)`, `recountTags(options?)` and `applyTagPlan(input)`.
Every call runs inside a guarded write session and one transaction, rolls back on validation
failure, and emits one change notification after commit. Validation errors reject with
`write: <code>: <detail>`.

Create/update/move enforce frontend-equivalent invariants: system tags (`root`,
`locations_root`) are immutable, mutating/merging/assigning them is rejected, ordinary tags
need an existing parent, and hierarchy/implication edits reject self-links and combined
cycles. Names and aliases are checked for uniqueness using NFD, combining-mark stripping,
lowercase and trimming. `updateTag` replaces only provided scalar fields, aliases and implied
tags; `moveTag` changes placement only. `mergeTags` rejects a source with children, carries
aliases and implications, moves file/location tags, rejects alias conflicts, optionally adds
the source name as an alias, and lets source palette rows cascade-delete. File updates accept
explicit `fileIds` only (no criteria/all-files mode). `recountTags({ ids?, onlyDirty? })`
recomputes explicit plus location-derived file sets through hierarchy and implication
propagation, updates counts and clears dirty flags; mutations mark related tags dirty except
system roots.

`applyTagPlan({ actions, dryRun? })` executes ordered `create`, `update`, `move`, `delete`,
`merge`, `assign`, `remove` and `recount` actions in one transaction. `{ ref: "label" }`
references are plan-local, unique and must be declared by an earlier `create`; dry-run
returns the same action result shape with `dryRun: true` and `applied: false` after rolling
back without persistence, dirty marks or change notifications.

### Tag exploration and context queries

`BackendAdapter` also exposes read-only tag queries: `listTags(options?)`, `getTagTree(options?)`,
`getTagContext(tag, options?)`, `getTagOverview(options?)`, `getTagsContext(options)` and
`getTagClosure(tagId)`. Queries require an open adapter, work in read-only mode and never write,
mark dirty or notify.

- `listTags` returns path-decorated tags with IDs/parent/subtree/name/description filters,
  system-tag toggle and deterministic pagination (`total`, `truncated`, `offset`, `tags`).
- `getTagTree` returns a depth-bounded tree with `totalNodes` and `truncated` metadata.
- `getTagContext` resolves IDs, names or aliases and returns context for every match, including
  path, parent, ancestors, siblings, children, co-occurring tags (explicit file tags), scored
  candidates, candidate reasons and alias collisions. Name or alias collisions return all
  matching tags so callers can decide which one applies.
- `getTagOverview` builds a compact category guide with bounded depth, results, aliases,
  descriptions and large-sibling-group skipping, reporting skipped groups and truncation.
- `getTagsContext` resolves a batch of names/aliases/IDs to compact entries (all matches per
  query), returning missing queries with candidate hints and enforcing a deterministic total
  character budget with truncation metadata.
- `getTagClosure` expands a tag to its descendant subtags and tags that transitively imply it.

Tag query errors use `read: invalid-input`, `read: tag-not-found` and `backend: closed`.

### Remaining domain interfaces and mutations

`BackendAdapter` also exposes the remaining non-raw-SQL domain surface aligned with the
guarded-write architecture:

- Diagnostics/maintenance: `getDatabaseInfo()`, `getDatabaseSchema(options?)`,
  `getLibraryStats()` and `optimizeDatabase({ vacuum? })`. Diagnostics are read-only and
  parameterized; maintenance runs under a write grant.
- Files: `listFiles(options?)` adds typed selector filtering (name/path/extension/location/
  directory/tags/untagged/criteria), ordering and offset pagination; `getFile({ id?, absolutePath? })`
  resolves tag names, virtual location tags and extra-property details; `updateFile` changes
  `tagSorting`; `deleteFiles` removes explicit DB file records; `setFileTags` atomically replaces
  explicit tags on explicit files (existing `assignTagToFiles`/`removeTagFromFiles` cover add/remove).
  Bulk file mutations accept optional `dryRun`.
- Extra properties: `createExtraProperty`, `updateExtraProperty`, `deleteExtraProperties` and
  `setExtraPropertyValues` (typed value or `null` to clear on explicit files). Type changes are
  rejected while values exist.
- Tag palettes: `createTagPalette`, `updateTagPalette`, `deleteTagPalettes` with ordered tag
  items and duplicate tag support.
- Saved searches: `createSavedSearch`, `updateSavedSearch`, `deleteSavedSearches` with validated
  criteria trees and normalized `Date` values.
- Location relations: `setLocationTags(nodeId, tagIds)` replaces `location_tags` for an existing
  node without touching the location tree.

All new mutations use the guarded write path (grant check, rollback, one commit notification) and
reject with `write: <code>` errors; reads require an open adapter and work read-only. Raw SQL
tools, location tree mutations, backups/restore and schema migrations are intentionally excluded.

## Upstream baseline

Allusion api DTOs, schema types, write protocol and backend are vendored under
`src/vendor/allusion/` from the recorded `feature/write-grant` commit. Migrations,
environment config and backups remain the Allusion app's responsibility. Local adaptations
are declared in `scripts/upstream-patches/manifest.mjs`; see `UPSTREAM.md` for provenance,
stubs, seams and refresh steps.

## Testing and metadata

Tests run against temporary SQLite databases and temporary build directories; see `scripts/`
for the harness. `package.json` carries the `allusion` compatibility metadata mirrored by
`SUPPORTED_MIGRATIONS` and `SUPPORTED_PROTOCOL_VERSION`.
