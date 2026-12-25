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
optional; the result contains `dbPath`, `layout`, `profile`, `readOnly`, `dbPathSource` and
`readOnlySource`.

### Precedence

Database path, highest priority first:

1. `input.dbPath` — explicit SQLite file.
2. `input.installationDir` — direct (`<dir>/db/Allusion.sqlite`) or portable
   (`<dir>/Allusion/db/Allusion.sqlite`) layout.
3. `ALLUSION_TOOLS_DB_PATH` — explicit SQLite file.
4. `ALLUSION_TOOLS_INSTALLATION_DIR` — installation directory (direct or portable layout).
5. Profile database: `input.profile`, else `ALLUSION_TOOLS_PROFILE`, else `prod`.

Read-only flag, highest priority first:

1. `input.readOnly` (boolean).
2. `ALLUSION_TOOLS_READ_ONLY` (`1/true/yes/on` or `0/false/no/off`, case-insensitive).
3. Default `false`.

Explicit `dbPath`, `installationDir` and `profile` options are mutually exclusive; combining them
fails with `config: conflicting-options: <names>`. Environment values are used only when no
higher-priority source applies. There are no legacy environment aliases.

### Profiles

- `prod` (default) uses the `Allusion` app-data directory.
- `dev` uses `AllusionDev`; this directory name is the only difference from `prod`.
- App-data roots: Windows `%APPDATA%` (fallback `<home>/AppData/Roaming`), macOS
  `<home>/Library/Application Support`, Linux `$XDG_CONFIG_HOME` (fallback `<home>/.config`).
- Database path is `<appData>/<Allusion|AllusionDev>/db/Allusion.sqlite`.
- A missing `prod` database does not fall back to `dev`.

Relative paths resolve against the working directory, `~` expands to the home directory, and the
resolved database must be an existing regular file. The resolver only reads filesystem metadata and
never creates or writes files. Errors are short and grouped by code, for example
`config: database-not-found: <path>` or `config: invalid-boolean: ALLUSION_TOOLS_READ_ONLY=maybe`.

The resolved configuration is logged to stderr as a single `[core-config] {...}` line for
debugging, keeping stdout clean for CLI/MCP consumers.

## Upstream baseline

The Allusion api DTOs, schema types, write protocol and backend are vendored under
`src/vendor/allusion/` from the recorded `feature/write-grant` commit. Migrations, environment
config and backups remain the Allusion app's responsibility. See `UPSTREAM.md` for provenance,
excluded files, local stubs and refresh steps.

## Testing notes

- Tests run against temporary SQLite databases under the OS temp directory (`os.tmpdir()`) and
  never touch the user's real Allusion database.
- Test helpers refuse database paths outside the temp directory and remove their temp directory on
  cleanup, including `-wal`/`-shm` files.
- Tests are compiled to a temp directory before running because vendored upstream files mix value
  and type imports, which Node's built-in type stripping does not support.

## Compatibility metadata

`package.json` carries an `allusion` block with the upstream Allusion repository, branch and commit,
the supported app version, schema migrations and write-protocol versions used for runtime and test
validation.
