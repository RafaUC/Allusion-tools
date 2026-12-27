#!/usr/bin/env node
/**
 * Compiles core and MCP into a temporary runtime layout, runs the emitted `*.test.js` files with
 * Node's test runner, and removes the temporary directory afterwards.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mcpDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = path.resolve(mcpDirectory, '..', '..');
const coreDirectory = path.join(repositoryRoot, 'packages', 'core');
const compileScript = path.join(mcpDirectory, 'scripts', 'compile.mjs');
const require = createRequire(import.meta.url);
const typescriptCli = require.resolve('typescript/bin/tsc');
const outputDirectory = fs.mkdtempSync(
  path.join(os.tmpdir(), 'allusion-tools-mcp-test-build-'),
);

function collectTestFiles(directory) {
  if (!fs.existsSync(directory)) {
    return [];
  }
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTestFiles(entryPath));
    } else if (entry.name.endsWith('.test.js')) {
      files.push(entryPath);
    }
  }
  return files;
}

function writeFile(filePath, contents) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
}

const createdLinks = [];
let exitCode = 0;
try {
  const compileResult = spawnSync(
    process.execPath,
    [compileScript, 'test-build', '--outDir', outputDirectory],
    { cwd: mcpDirectory, stdio: 'inherit' },
  );
  if (compileResult.status !== 0) {
    exitCode = compileResult.status ?? 1;
  } else {
    const coreRuntimeDirectory = path.join(outputDirectory, 'core-runtime');
    const coreCompileResult = spawnSync(
      process.execPath,
      [
        typescriptCli,
        '-p',
        'tsconfig.json',
        '--outDir',
        coreRuntimeDirectory,
        '--declaration',
        'false',
        '--sourceMap',
        'false',
      ],
      { cwd: coreDirectory, stdio: 'inherit' },
    );
    if (coreCompileResult.status !== 0) {
      exitCode = coreCompileResult.status ?? 1;
    } else {
      const coreNodeModulesLink = path.join(coreRuntimeDirectory, 'node_modules');
      fs.symlinkSync(path.join(coreDirectory, 'node_modules'), coreNodeModulesLink, 'junction');
      createdLinks.push(coreNodeModulesLink);

      const helperNodeModulesLink = path.join(
        outputDirectory,
        'packages',
        'core',
        'node_modules',
      );
      fs.mkdirSync(path.dirname(helperNodeModulesLink), { recursive: true });
      fs.symlinkSync(
        path.join(coreDirectory, 'node_modules'),
        helperNodeModulesLink,
        'junction',
      );
      createdLinks.push(helperNodeModulesLink);

      const corePackageDirectory = path.join(
        outputDirectory,
        'node_modules',
        '@allusion-tools',
        'core',
      );
      writeFile(
        path.join(corePackageDirectory, 'package.json'),
        `${JSON.stringify(
          {
            name: '@allusion-tools/core',
            private: true,
            type: 'module',
            main: './index.js',
            exports: { '.': { import: './index.js' } },
          },
          null,
          2,
        )}\n`,
      );
      writeFile(
        path.join(corePackageDirectory, 'index.js'),
        "export * from '../../../core-runtime/index.js';\n",
      );
      writeFile(
        path.join(outputDirectory, 'package.json'),
        `${JSON.stringify({ type: 'module' }, null, 2)}\n`,
      );

      const testFiles = collectTestFiles(
        path.join(outputDirectory, 'packages', 'mcp', 'test'),
      ).sort();
      if (testFiles.length === 0) {
        console.error('No test files found.');
        exitCode = 1;
      } else {
        const testResult = spawnSync(process.execPath, ['--test', ...testFiles], {
          cwd: mcpDirectory,
          stdio: 'inherit',
        });
        exitCode = testResult.status ?? 1;
      }
    }
  }
} finally {
  for (const link of createdLinks) {
    try {
      fs.unlinkSync(link);
    } catch {
      // Best effort; temp removal below also cleans up.
    }
  }
  fs.rmSync(outputDirectory, { recursive: true, force: true });
}

process.exitCode = exitCode;
