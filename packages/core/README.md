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

`resolveCoreConfig({ installationDir })` resolves which Allusion database core should open:

- A directory that directly contains `db/Allusion.sqlite` (installed user-data directory such as
  `%APPDATA%/Allusion` or `%APPDATA%/AllusionDev`, or a portable data directory) resolves with
  layout `direct`.
- A portable distribution directory that contains `Allusion/db/Allusion.sqlite` resolves with
  layout `portable`.

No environment variables or default installation paths are guessed yet; pass the installation
directory explicitly.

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
