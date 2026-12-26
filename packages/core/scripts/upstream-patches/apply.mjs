import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { PATCH_MANIFEST } from './manifest.mjs';

const patchDirectory = path.dirname(fileURLToPath(import.meta.url));
const fragmentCache = new Map();

/** Reads a native TypeScript fragment as LF text without its final line break. */
function readFragment(relativePath) {
  const cached = fragmentCache.get(relativePath);
  if (cached !== undefined) {
    return cached;
  }
  const fragmentPath = path.join(patchDirectory, relativePath);
  let content = fs.readFileSync(fragmentPath, 'utf8').replace(/\r\n/g, '\n');
  if (content.endsWith('\n')) {
    content = content.slice(0, -1);
  }
  if (content.length === 0) {
    throw new Error(`Fragment "${relativePath}" is empty.`);
  }
  fragmentCache.set(relativePath, content);
  return content;
}

/** Parses upstream TypeScript source into a syntax tree for semantic selection. */
function parseSource(source) {
  return ts.createSourceFile(
    'upstream.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
}

/** Requires exactly one AST match for a patch selection. */
function requireSingle(matches, label) {
  if (matches.length === 0) {
    throw new Error(`Could not find ${label}.`);
  }
  if (matches.length > 1) {
    throw new Error(`Found ${matches.length} matches for ${label}.`);
  }
  return matches[0];
}

/** Visits a node and all of its descendants. */
function walk(node, visitor) {
  visitor(node);
  ts.forEachChild(node, (child) => walk(child, visitor));
}

/** Returns the start of the line containing a source position. */
function lineStartOf(source, position) {
  if (position <= 0) {
    return 0;
  }
  const newline = source.lastIndexOf('\n', position - 1);
  return newline === -1 ? 0 : newline + 1;
}

/** Returns the end of the line containing a source position, excluding its newline. */
function lineEndOf(source, position) {
  const newline = source.indexOf('\n', position);
  return newline === -1 ? source.length : newline;
}

/** Builds the full-line replacement span for a node, optionally including leading comments. */
function lineSpan(source, sourceFile, node, includeLeadingComments = false) {
  let startPosition = node.getStart(sourceFile);
  if (includeLeadingComments) {
    const comments = ts.getLeadingCommentRanges(source, node.getFullStart()) ?? [];
    if (comments.length > 0) {
      startPosition = comments[0].pos;
    }
  }
  return {
    start: lineStartOf(source, startPosition),
    end: lineEndOf(source, node.end),
  };
}

/** Replaces one source range with a fragment. */
function replaceSpan(source, span, fragment) {
  return source.slice(0, span.start) + fragment + source.slice(span.end);
}

/** Finds the single import declaration for a module specifier. */
function findImport(sourceFile, moduleName) {
  const matches = sourceFile.statements.filter(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === moduleName,
  );
  return requireSingle(matches, `an import from "${moduleName}"`);
}

/** Finds the single top-level enum declaration with a given name. */
function findEnum(sourceFile, name) {
  const matches = sourceFile.statements.filter(
    (statement) => ts.isEnumDeclaration(statement) && statement.name.text === name,
  );
  return requireSingle(matches, `enum "${name}"`);
}

/** Finds adjacent top-level variable statements declaring all requested names. */
function findTopLevelVariableStatements(sourceFile, names) {
  if (!Array.isArray(names) || names.length === 0) {
    throw new Error('replaceStatements requires a non-empty select.names list.');
  }
  if (names.some((name) => typeof name !== 'string' || name.length === 0)) {
    throw new Error('replaceStatements select.names must contain non-empty strings.');
  }

  const matches = [];
  const seen = new Set();
  sourceFile.statements.forEach((statement, index) => {
    if (!ts.isVariableStatement(statement)) {
      return;
    }
    const matchingNames = statement.declarationList.declarations
      .map((declaration) => declaration.name)
      .filter((name) => ts.isIdentifier(name) && names.includes(name.text))
      .map((name) => name.text);
    if (matchingNames.length === 0) {
      return;
    }
    for (const name of matchingNames) {
      if (seen.has(name)) {
        throw new Error(`Variable "${name}" matched more than once.`);
      }
      seen.add(name);
    }
    matches.push({ index, statement });
  });

  const missing = names.filter((name) => !seen.has(name));
  if (missing.length > 0) {
    throw new Error(`Could not find variable statements for: ${missing.join(', ')}.`);
  }
  for (let index = 1; index < matches.length; index += 1) {
    if (matches[index].index !== matches[index - 1].index + 1) {
      throw new Error('Selected top-level variable statements are not adjacent.');
    }
  }
  return {
    first: matches[0].statement,
    last: matches[matches.length - 1].statement,
  };
}

/** Finds the single top-level function declaration with a given name. */
function findFunctionDeclaration(sourceFile, name) {
  const matches = sourceFile.statements.filter(
    (statement) =>
      ts.isFunctionDeclaration(statement) &&
      statement.name !== undefined &&
      statement.name.text === name,
  );
  return requireSingle(matches, `function "${name}"`);
}

/** Finds the single top-level type alias declaration with a given name. */
function findTypeAliasDeclaration(sourceFile, name) {
  const matches = sourceFile.statements.filter(
    (statement) => ts.isTypeAliasDeclaration(statement) && statement.name.text === name,
  );
  return requireSingle(matches, `type alias "${name}"`);
}

/** Finds the single class declaration with a given name. */
function findClass(sourceFile, className) {
  const matches = sourceFile.statements.filter(
    (statement) =>
      ts.isClassDeclaration(statement) &&
      statement.name !== undefined &&
      statement.name.text === className,
  );
  return requireSingle(matches, `class "${className}"`);
}

/** Finds one named member on a class declaration. */
function findClassMember(sourceFile, className, memberName) {
  const classNode = findClass(sourceFile, className);
  const matches = classNode.members.filter(
    (member) => member.name !== undefined && member.name.getText(sourceFile) === memberName,
  );
  return requireSingle(matches, `member "${memberName}" on class "${className}"`);
}

/** Finds a variable statement inside a named class method. */
function findMethodVariableStatement(sourceFile, className, methodName, variableName) {
  const method = findClassMember(sourceFile, className, methodName);
  if (!ts.isMethodDeclaration(method) || method.body === undefined) {
    throw new Error(`Method "${methodName}" on class "${className}" has no body.`);
  }
  const matches = [];
  walk(method.body, (node) => {
    if (!ts.isVariableStatement(node)) {
      return;
    }
    const declaresVariable = node.declarationList.declarations.some(
      (declaration) =>
        ts.isIdentifier(declaration.name) && declaration.name.text === variableName,
    );
    if (declaresVariable) {
      matches.push(node);
    }
  });
  return requireSingle(
    matches,
    `variable "${variableName}" in ${className}.${methodName}`,
  );
}

/** Requires a string selector field and returns it. */
function requireSelectorString(select, field, action) {
  const value = select?.[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${action} requires select.${field}.`);
  }
  return value;
}

/** Applies one manifest entry to the current source. */
function applyEntry(source, entry, fragment) {
  const sourceFile = parseSource(source);
  const select = entry.select ?? {};

  switch (entry.action) {
    case 'replaceImport': {
      const moduleName = requireSelectorString(select, 'module', entry.action);
      const node = findImport(sourceFile, moduleName);
      return replaceSpan(source, lineSpan(source, sourceFile, node), fragment);
    }
    case 'replaceEnum': {
      const name = requireSelectorString(select, 'name', entry.action);
      const node = findEnum(sourceFile, name);
      return replaceSpan(source, lineSpan(source, sourceFile, node), fragment);
    }
    case 'replaceFunction': {
      const name = requireSelectorString(select, 'name', entry.action);
      const node = findFunctionDeclaration(sourceFile, name);
      const span = lineSpan(
        source,
        sourceFile,
        node,
        Boolean(select.includeLeadingComments),
      );
      return replaceSpan(source, span, fragment);
    }
    case 'replaceTypeAlias': {
      const name = requireSelectorString(select, 'name', entry.action);
      const node = findTypeAliasDeclaration(sourceFile, name);
      const span = lineSpan(
        source,
        sourceFile,
        node,
        Boolean(select.includeLeadingComments),
      );
      return replaceSpan(source, span, fragment);
    }
    case 'replaceStatements': {
      const { first, last } = findTopLevelVariableStatements(sourceFile, select.names);
      const span = {
        start: lineStartOf(source, first.getStart(sourceFile)),
        end: lineEndOf(source, last.end),
      };
      return replaceSpan(source, span, fragment);
    }
    case 'replaceVariableStatement': {
      const className = requireSelectorString(select, 'className', entry.action);
      const methodName = requireSelectorString(select, 'method', entry.action);
      const variableName = requireSelectorString(select, 'variable', entry.action);
      const node = findMethodVariableStatement(
        sourceFile,
        className,
        methodName,
        variableName,
      );
      const span = lineSpan(
        source,
        sourceFile,
        node,
        Boolean(select.includeLeadingComments),
      );
      return replaceSpan(source, span, fragment);
    }
    case 'insertBeforeMember': {
      const className = requireSelectorString(select, 'className', entry.action);
      const memberName = requireSelectorString(select, 'member', entry.action);
      const member = findClassMember(sourceFile, className, memberName);
      const position = lineStartOf(source, member.getStart(sourceFile));
      return source.slice(0, position) + `${fragment}\n\n` + source.slice(position);
    }
    case 'insertAfterMember': {
      const className = requireSelectorString(select, 'className', entry.action);
      const memberName = requireSelectorString(select, 'member', entry.action);
      const member = findClassMember(sourceFile, className, memberName);
      const position = member.end;
      return source.slice(0, position) + `\n\n${fragment}` + source.slice(position);
    }
    default:
      throw new Error(`Unknown patch action "${entry.action}".`);
  }
}

/**
 * Applies the ordered manifest entries for one vendored file.
 * Selections use the TypeScript AST, and fragments are verbatim native TypeScript files.
 */
export function applyUpstreamPatches(source, vendoredPath) {
  let output = source;
  for (const entry of PATCH_MANIFEST) {
    if (entry.target !== vendoredPath) {
      continue;
    }
    try {
      const fragment = readFragment(entry.fragment);
      output = applyEntry(output, entry, fragment);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${vendoredPath} patch "${entry.id}": ${message}`);
    }
  }
  return output;
}
