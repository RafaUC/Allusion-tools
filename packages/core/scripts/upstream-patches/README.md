# Upstream Patch Manifest and Fragments

Each file-specific adaptation to a vendored Allusion source file is declared in
`manifest.mjs` and applied by `apply.mjs` during `scripts/sync-upstream.mjs`. The upstream
source is located through the TypeScript compiler API using semantic selectors, and the local
code lives as native `.ts` files under `fragments/`.

## Structure

- `manifest.mjs` is the ordered list of patches. Each entry has:
  - `id`: stable label used in sync errors;
  - `target`: vendored path, for example `backend/backend.ts`;
  - `action`: how to edit the located node;
  - `select`: semantic identifiers used to find the target in the TypeScript AST;
  - `fragment`: path to the native TypeScript snippet to substitute or insert.
- `apply.mjs` parses the source with the TypeScript compiler API, locates the selected node,
  and splices the fragment into the exact source range. Untouched code stays verbatim.
- `index.mjs` exports `applyUpstreamPatches(source, vendoredPath)` for the sync script.
- `fragments/api/` and `fragments/backend/` hold the `.ts` snippets. They are excerpts kept at
  the indentation of their destination, so editors provide syntax highlighting while unresolved
  upstream identifiers or `#private` fields are expected outside the generated file.

## Manifest actions

- `replaceImport` (`select.module`): replaces one import declaration for the module specifier.
- `replaceEnum` (`select.name`): replaces one top-level enum declaration.
- `replaceFunction` (`select.name`, optional `select.includeLeadingComments`): replaces one
  top-level function declaration, optionally including its leading comments.
- `replaceTypeAlias` (`select.name`, optional `select.includeLeadingComments`): replaces one
  top-level type alias declaration, optionally including its leading comments.
- `replaceStatements` (`select.names`): replaces adjacent top-level variable statements declaring
  the listed names.
- `replaceVariableStatement` (`select.className`, `select.method`, `select.variable`, optional
  `select.includeLeadingComments`): replaces a variable statement inside a class method, optionally
  removing its immediately preceding comments with it.
- `insertBeforeMember` / `insertAfterMember` (`select.className`, `select.member`): inserts the
  fragment adjacent to a class member with a blank-line separator.

Replacement actions swap whole lines including trailing inline comments. Fragments are read as LF
text with one optional trailing newline removed. Every selection must match exactly once; a
missing or ambiguous match fails the sync with the target path and patch `id`, so
`sync-upstream:check` keeps detecting upstream drift.

## Editing

1. Edit the relevant fragment, or add a `.ts` fragment and a manifest entry for it.
2. Regenerate the vendored files with
   `node packages/core/scripts/sync-upstream.mjs --upstream <allusion checkout>`.
3. Review the generated diff, update `UPSTREAM.md` when a seam changes, then run typecheck, tests
   and `sync:upstream:check`.

Patches apply after generic import rewriting and before the provenance banner. Prefer small
replacements and member insertions over replacing whole methods when a narrower seam is enough.
Do not edit vendored files by hand.
