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
| `test` | Run `test/*.test.ts` with the Node test runner and native TypeScript type stripping. |

Verification builds should direct their output outside the repository by overriding `--outDir`
with a path under the session temp directory.

## Testing notes

- Tests run against temporary SQLite databases under the OS temp directory (`os.tmpdir()`) and
  never touch the user's real Allusion database.
- Test helpers refuse database paths outside the temp directory and remove their temp directory on
  cleanup, including `-wal`/`-shm` files.

## Compatibility metadata

`package.json` carries an `allusion` block with the upstream Allusion repository, branch and commit,
the supported app version, schema migrations and write-protocol versions used for runtime and test
validation.
