#!/usr/bin/env node
/**
 * Compiles source and tests into a temporary directory under the OS temp folder, runs the emitted
 * test files with Node's test runner, and removes the temporary directory afterwards.
 *
 * Tests are compiled instead of executed directly because vendored upstream files mix value and
 * type imports, which Node's built-in type stripping does not support.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const coreDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const typescriptCli = require.resolve('typescript/bin/tsc');
const outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'allusion-tools-test-build-'));
const nodeModulesLink = path.join(outputDirectory, 'node_modules');

/** Returns all emitted `*.test.js` files under a directory. */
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

let exitCode = 0;
try {
  // Link dependencies so emitted files in the temp folder can resolve core's node_modules.
  fs.symlinkSync(path.join(coreDirectory, 'node_modules'), nodeModulesLink, 'junction');

  const compileResult = spawnSync(
    process.execPath,
    [typescriptCli, '-p', 'tsconfig.test-build.json', '--outDir', outputDirectory],
    { cwd: coreDirectory, stdio: 'inherit' },
  );

  if (compileResult.status !== 0) {
    exitCode = compileResult.status ?? 1;
  } else {
    const testFiles = collectTestFiles(path.join(outputDirectory, 'test')).sort();
    if (testFiles.length === 0) {
      console.error('No test files found.');
      exitCode = 1;
    } else {
      const testResult = spawnSync(process.execPath, ['--test', ...testFiles], {
        cwd: coreDirectory,
        stdio: 'inherit',
      });
      exitCode = testResult.status ?? 1;
    }
  }
} finally {
  try {
    fs.unlinkSync(nodeModulesLink);
  } catch {
    // The link may already be gone; removing the temp directory below is best effort too.
  }
  fs.rmSync(outputDirectory, { recursive: true, force: true });
}

process.exitCode = exitCode;
