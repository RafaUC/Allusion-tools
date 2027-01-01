# `@allusion-tools/mcp`

Private MCP stdio server exposing `@allusion-tools/core` to agents. Node 22+ and pnpm 12.23.x
are required. The package is not published to npm or any registry.

## Compatibility

Compatible with Allusion app `1.15.0-ruc` (upstream `master` at `ef6db88`) through
`@allusion-tools/core`, including migration `006_ep_values_cleanup_and_file_tag_count` and
persisted file tag counts.

## Scripts

- `pnpm --filter @allusion-tools/mcp build` -> `dist/`.
- `pnpm --filter @allusion-tools/mcp typecheck` -> source and tests.
- `pnpm --filter @allusion-tools/mcp test` -> temporary SQLite fixtures and isolated stdio smoke.
- `pnpm --filter @allusion-tools/mcp start` -> run the built server.

Tooling compiles core declarations and test runtime copies into temporary directories, so
development checks do not write `packages/core/dist`. To run the server from the workspace, build
the core package first so its package export resolves at runtime:

```sh
pnpm --filter @allusion-tools/core build
pnpm --filter @allusion-tools/mcp build
node packages/mcp/dist/server.js
```

## MCP Client Registration

Point the client at `node <repo>/packages/mcp/dist/server.js` with stdio transport. Configure the
database through core's environment variables or `allusion-tools.conf`, for example:

```json
{
  "mcp": {
    "servers": {
      "allusion-tools": {
        "type": "local",
        "command": ["node", "C:/path/to/Allusion-tools/packages/mcp/dist/server.js"],
        "environment": {
          "ALLUSION_TOOLS_DB_PATH": "C:/Users/you/AppData/Roaming/Allusion/db/Allusion.sqlite"
        }
      }
    }
  }
}
```

Only protocol messages are written to stdout. Core and backend diagnostics are routed to stderr.

## Configuration

The server resolves configuration with core's `resolveCoreConfig` precedence: `ALLUSION_TOOLS_*`
environment variables, optional `allusion-tools.conf`, then profile defaults. Supported keys are
`ALLUSION_TOOLS_DB_PATH`, `ALLUSION_TOOLS_INSTALLATION_DIR`, `ALLUSION_TOOLS_PROFILE` (`prod` or
`dev`) and `ALLUSION_TOOLS_READ_ONLY` (`1`/`true` opens read-only). Old `ALLUSION_*` /
`ALLUSION_MCP_*` names and backup settings are not supported.

One `BackendAdapter` is opened for the server process and closed on stdin close, `SIGINT` or
`SIGTERM`. Writes use core's guarded write coordination and compatibility checks; read-only modes
and incompatible databases refuse mutations through core errors.

## Protocol

Newline-delimited JSON-RPC 2.0 over stdio with the MCP `tools` capability. Supported methods:
`initialize`, `notifications/initialized`, `notifications/cancelled`, `ping`, `tools/list`,
`tools/call`, batch requests and standard JSON-RPC errors. Supported protocol versions are
`2025-06-18`, `2025-03-26` and `2024-11-05` (newest is the fallback for unknown requests).

Tool results are core return values serialized with core's `serializeForJson` (dates become ISO
strings); `void` operations return `null`. Tool failures return an MCP result with `isError: true`
and core's coded error message. No prompts or resources are exposed.

## Tools

Tool arguments use named fields matching core methods: single-object inputs are flattened into
tool arguments; methods with positional parameters use named fields such as `tagId` and `input`.
Mutations take explicit IDs and use core's own validation and invariants.

Read tools: `get_database_info`, `get_database_schema`, `get_library_stats`, `list_tags`,
`get_tag_tree`, `get_tag_context`, `get_tag_overview`, `get_tags_context`, `validate_tags`,
`get_tag_closure`, `list_files` (including criteria search), `get_file`, `list_locations`,
`list_extra_properties`, `list_tag_palettes`, `list_saved_searches`.

Mutation tools: `create_tag`, `update_tag`, `move_tag`, `delete_tag`, `merge_tags`,
`assign_tag_to_files`, `remove_tag_from_files`, `set_file_tags`, `refresh_file_tag_counts`,
`recount_tags`, `apply_tag_plan`, `update_file`, `delete_files`, `create_extra_property`,
`update_extra_property`, `delete_extra_properties`, `set_extra_property_values`,
`update_group_file_ranks`, `create_tag_palette`, `update_tag_palette`, `delete_tag_palettes`,
`create_saved_search`, `update_saved_search`, `delete_saved_searches`, `set_location_tags`,
`optimize_database`.

File results expose the persisted explicit `tagCount`, `list_files` can order or filter by it,
and `refresh_file_tag_counts` recomputes it for explicit files. Extra-property create/update
accepts optional `isGroup`; only numeric properties are normalized as groups.
`update_group_file_ranks` takes explicit `{ fileId, rank }` updates, where `null` removes a
file from the group, supports `collisionMode` (`insert` or `preserve`) for decimal rank
collisions, and `dryRun` validates and rolls back. Group-only operations require the app-owned
`005_extra_property_groups` migration and are refused when that capability is unavailable.

## Boundaries and Safety

- No raw SQL tools; core deliberately excludes SQL execution.
- No backup or restore tools and no automatic pre-write snapshots; the Allusion app owns
  migrations and backups.
- No location-tree add/update/delete tools; only `list_locations` and `set_location_tags` are
  exposed.
- Tests use temporary SQLite databases only and never touch a real Allusion database.
- Prefer closing or reloading the Allusion app while writing: the app keeps in-memory state that
  may not reflect external changes until reload.
