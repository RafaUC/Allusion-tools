# `@allusion-tools/core`

Shared Allusion database, protocol and tool library. Consumers (`cli`, `mcp`, `tagging-service`)
use this package instead of opening the database directly.

## Requirements

- Node.js 22 or newer.
- pnpm 12.23.x, the only supported package manager (npm and yarn are blocked by the workspace manifests).

## Install

Run from the repository root:

```sh
pnpm install
```

`better-sqlite3` is the only dependency allowed to run install/build scripts; the allowlist is
declared in the root `pnpm-workspace.yaml` (`onlyBuiltDependencies`).

## Scripts

Run from `packages/core` or through `pnpm --filter @allusion-tools/core <script>`:

| Script | Purpose |
| --- | --- |
| `build` | Compile `src/` to `dist/` with TypeScript. |
| `typecheck` | Typecheck source and test files without emitting. |
| `test` | Compile source and tests to a temporary folder, run `node --test`, then remove the temporary folder. |
| `sync:upstream` | Regenerate the vendored Allusion baseline from the recorded upstream commit. |
| `sync:upstream:check` | Verify the vendored Allusion files match the recorded upstream commit. |

Verification builds should direct their output outside the repository by overriding `--outDir`
with a path under the session temp directory.

## Configuration

`resolveCoreConfig(input)` chooses the Allusion database and read-only flag. All options are
optional; the result contains `dbPath`, `layout`, `profile`, `readOnly`, `dbPathSource`,
`readOnlySource` and `configFile`.

### Precedence

Layers, highest priority first:

1. explicit input options
2. `ALLUSION_TOOLS_*` environment variables
3. optional `allusion-tools.conf` pre-fallback file
4. built-in defaults (`prod` profile, `readOnly: false`)

Database path order inside those layers: `dbPath` / `ALLUSION_TOOLS_DB_PATH`, then
`installationDir` / `ALLUSION_TOOLS_INSTALLATION_DIR` (direct `<dir>/db/Allusion.sqlite` or
portable `<dir>/Allusion/db/Allusion.sqlite`), then the profile database. Profile order:
`input.profile`, then `ALLUSION_TOOLS_PROFILE`, then the profile from the config file, then `prod`.

Read-only order: `input.readOnly`, then `ALLUSION_TOOLS_READ_ONLY`, then the config file value,
then `false`. Boolean text accepts `1/true/yes/on` or `0/false/no/off` case-insensitively.

Explicit `dbPath`, `installationDir` and `profile` options are mutually exclusive; combining them
fails with `config: conflicting-options: <names>`. Lower-priority values are ignored when a
higher-priority source already selected that setting. There are no legacy environment aliases.

### Pre-fallback config file

`resolveCoreConfig` looks for `allusion-tools.conf` in the working directory first, then in the
monorepo root (nearest ancestor containing `pnpm-workspace.yaml`). The repository root ships a
tracked `allusion-tools.conf` with every setting commented out, so by default it configures
nothing.

The format is flat `KEY=VALUE` lines:

- blank lines and lines starting with `#` are ignored;
- valid keys are `ALLUSION_TOOLS_DB_PATH`, `ALLUSION_TOOLS_INSTALLATION_DIR`,
  `ALLUSION_TOOLS_PROFILE` and `ALLUSION_TOOLS_READ_ONLY`;
- malformed lines fail with `config: invalid-line: <file>:<line>`;
- unknown keys fail with `config: unknown-key: <key> (<file>:<line>)`;
- relative paths inside the file resolve against the config file's own directory; absolute paths
  are used as-is; `~` expands to the home directory.

The loaded file path (or `null`) is returned as `configFile` and included in the debug log;
sources from this file are labelled `file:<KEY>` or `file:profile:<name>`.

### Profiles

- `prod` (default) uses the `Allusion` app-data directory.
- `dev` uses `AllusionDev`; this directory name is the only difference from `prod`.
- App-data roots: Windows `%APPDATA%` (fallback `<home>/AppData/Roaming`), macOS
  `<home>/Library/Application Support`, Linux `$XDG_CONFIG_HOME` (fallback `<home>/.config`).
- Database path is `<appData>/<Allusion|AllusionDev>/db/Allusion.sqlite`.
- A missing `prod` database does not fall back to `dev`.

Relative paths in explicit options and env values resolve against the working directory; relative
paths in the config file resolve against the config file directory. `~` expands to the home
directory, and the resolved database must be an existing regular file. The resolver only reads
filesystem metadata and never creates or writes files. Errors are short and grouped by code, for
example `config: database-not-found: <path>` or
`config: invalid-boolean: ALLUSION_TOOLS_READ_ONLY=maybe`.

The resolved configuration is logged to stderr as a single `[core-config] {...}` line for
debugging, keeping stdout clean for CLI/MCP consumers.

## Database and backend lifecycle

`core` owns one shared SQLite connection and vendored `Backend` instance per process. Consumers
pass a resolved `CoreConfig` to the lifecycle API instead of opening the database themselves:

- `openBackendAdapter(config, options?)` opens an independent initialized adapter.
- `getSharedBackend(config, options?)` returns the process-wide adapter. Concurrent calls share
  the same in-flight open; repeated calls reuse the adapter when `dbPath` and `readOnly` match.
  The first caller's options win; a different path or mode while an adapter is open fails with
  `backend: shared-config-conflict: <existing> (<mode>) != <requested> (<mode>)`.
- `closeSharedBackend()` closes the process-wide adapter, waiting for an in-flight open first and
  serializing the next open behind the close.

A `BackendAdapter` exposes `config`, `backend` (the vendored instance), `database` (the shared
Kysely connection), `isClosed`, `allowLegacyWrites`, `onChange(listener)`, `openWriteSession(options?)`,
`withWriteSession(options, action)`, `waitForPendingWrites(timeoutMs?)` and `close()`. Later core
services will add typed CRUD and query operations on this adapter and route their mutations through
its guarded write path.

Opening initializes the backend from the resolved config without running migrations:

- Default mode keeps the upstream backend initialization (WAL pragmas, root-tag ensure, temporary
  aggregate tables).
- Read-only mode opens the SQLite handle with `readonly: true`, so writes fail with
  `SQLITE_READONLY`, and skips the initialization writes.
- `notifyChange`, `restoreEmpty`, `protocol`, `onWriteRefused` and `allowLegacyWrites` configure
  the backend and its write gate; callbacks default to no-ops and `restoreEmpty` stays a stub
  because backups belong to the Allusion app.
- Writable adapters default to an external protocol identity (`protocol.actor: 'external'` with a
  generated `ext:<uuid>` owner). An explicit `protocol` override supplies the actor or owner.
- Legacy databases without `write_grant` fail closed (`write: legacy-database`), and grant rows
  whose protocol version is not `1` fail with `write: protocol-version: <version>`.
  `allowLegacyWrites: true` enables uncoordinated writes on legacy databases only; it never
  relaxes protocol-version checks.

### Write sessions and change notifications

Tool consumers are external database authors, so they open short-lived claim, write and release
sessions without a background heartbeat by default (`heartbeat: false`). Long-lived heartbeat and
watcher loops belong to the app-style grant lifecycle. `openWriteSession()` (or
`withWriteSession(options, action)`) returns a `WriteSession`:

- Open validates the schema and protocol version, claims the grant through SQLite CAS, and
  requests a handover from a live app-owned grant by default (`requestHandover: true`). It polls
  at `250ms`, waits up to `15s` for acquisition and app handover, and fails with
  `write: handshake-denied: <reason>`, `write: handshake-timeout` or `write: grant-other`.
- Sessions serialize per adapter in-process; separate processes coordinate through WAL and the
  grant row. A stale grant can be taken over.
- `session.owner` and `session.isLegacy` describe the session. `heartbeat()` refreshes the grant
  manually; `heartbeat: true` starts a periodic timer (default `5000ms`) and marks the session
  lost if the grant moves. `release()` clears this session's intent and grant idempotently.
- `session.write(options, action)` runs one direct mutation inside `BEGIN IMMEDIATE`, rechecks
  write access on the transaction handle, rolls back on refusal or failure, and emits change
  notifications only after commit. Refusals call `onWriteRefused` with a structured `WriteRefusal`
  and reject with `write: refused: <reason>: <operation>` whose `cause` is that refusal.
  `notify: false` suppresses notifications for that write.

Change notifications are payload-free `() => void` callbacks: the `notifyChange` option and
`onChange(listener)` listeners fire after committed backend or direct writes, with throwing
listeners caught and logged. `onChange` returns an idempotent unsubscribe function.

`waitForPendingWrites(timeoutMs?)` drains tracked direct and backend writes and surfaces rejected
writes. `close()` is idempotent and safe to call concurrently: it drains pending writes, stops
heartbeats, releases active sessions and this session's grant, stops backend protocol timers and
snapshot listeners, clears change listeners, and destroys the Kysely connection and SQLite handle.
It attempts every cleanup step even if an earlier step fails, then throws
`backend: close-failed: ...`. Consumers call `closeSharedBackend()` during shutdown; core adds no
process signal handlers.

Diagnostics log to stderr with a `[core-backend]` or `[core-write-protocol]` prefix and never
write to stdout. Lifecycle errors use `backend: shared-config-conflict: ...`,
`backend: open-failed: ...`, `backend: close-failed: ...` and `backend: closed`. Write errors use
`write: read-only`, `write: legacy-database`, `write: schema-missing`, `write: schema-newer`,
`write: database-invalid`, `write: protocol-version: ...`, `write: grant-missing`,
`write: grant-other`, `write: handshake-denied: ...`, `write: handshake-timeout`,
`write: refused: ...`, `write: session-released` and `write: session-lost`.

### Database compatibility

`inspectDatabase(adapter)` returns a read-only `DatabaseCompatibilityReport` for an open adapter:

- `status`: `compatible`, `legacy`, `newer` or `invalid`.
- `migrations`: expected names, names applied in Kysely's `kysely_migration` ledger, missing
  expected names and unknown/newer names. This is only a shallow ledger check: core never runs,
  repairs or rolls back migrations and expects a database aligned with the supported Allusion
  version.
- `protocol`: whether `write_grant` exists, its version and its classification (`legacy`, `v1`,
  `newer` or `invalid`).
- `canRead`, `canWrite` and `reasons`.

A missing `write_grant` table is `legacy`; unknown ledger entries or a newer protocol version make
the database `newer`; a missing baseline schema, a malformed protocol table or missing required
ledger entries with a v1 protocol make it `invalid`. `reasons` lists blocked capabilities using
`read-only`, `legacy-database`, `schema-missing`, `schema-newer`, `protocol-version`,
`grant-missing` and `database-invalid`. `allowLegacyWrites` only relaxes a legacy database without
the write protocol. Backend DTO writes and guarded direct writes evaluate the same report and
refuse unsupported databases before mutating or notifying.

## Upstream baseline

The Allusion api DTOs, schema types, write protocol and backend are vendored under
`src/vendor/allusion/` from the recorded `feature/write-grant` commit. Migrations, environment
config and backups remain the Allusion app's responsibility. Local adaptations are declared in
`scripts/upstream-patches/manifest.mjs` with native TypeScript fragments under
`scripts/upstream-patches/fragments/`, selected through the TypeScript AST; see `UPSTREAM.md` for
provenance, excluded files, local stubs, seams and refresh steps.

## Testing notes

- Tests run against temporary SQLite databases under the OS temp directory (`os.tmpdir()`) and
  never touch the user's real Allusion database.
- Test helpers refuse database paths outside the temp directory and remove their temp directory on
  cleanup, including `-wal`/`-shm` files.
- Tests are compiled to a temp directory before running because vendored upstream files mix value
  and type imports, which Node's built-in type stripping does not support.

## Compatibility metadata

`package.json` carries an `allusion` block with the upstream Allusion repository, branch and commit,
the supported app version, schema migrations and write-protocol versions. `SUPPORTED_MIGRATIONS`
and `SUPPORTED_PROTOCOL_VERSION` mirror the compatibility metadata and tests verify they stay
aligned.
