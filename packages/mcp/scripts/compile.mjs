#!/usr/bin/env node
/**
 * Compiles the MCP package against temporary core declarations. Core build output stays outside
 * the repository and the package never depends on a pre-existing `packages/core/dist`.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mcpDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const coreDirectory = path.resolve(mcpDirectory, '..', 'core');
const repositoryRoot = path.resolve(mcpDirectory, '..', '..');
const require = createRequire(import.meta.url);
const typescriptCli = require.resolve('typescript/bin/tsc');

const mode = process.argv[2] ?? 'build';
const outDirIndex = process.argv.indexOf('--outDir');
const outDirArg = outDirIndex === -1 ? undefined : process.argv[outDirIndex + 1];

const MODES = {
  build: { config: 'tsconfig.json', includeTests: false },
  typecheck: { config: 'tsconfig.test.json', includeTests: true },
  'test-build': { config: 'tsconfig.test-build.json', includeTests: true },
};

if (!(mode in MODES)) {
  console.error(`Unknown compile mode: ${mode}`);
  process.exit(1);
}

if (outDirIndex !== -1 && !outDirArg) {
  console.error('--outDir requires a directory path.');
  process.exit(1);
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function runTsc(args, cwd) {
  const result = spawnSync(process.execPath, [typescriptCli, ...args], {
    cwd,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return false;
  }
  return true;
}

const settings = MODES[mode];
const outputDirectory =
  outDirArg === undefined
    ? mode === 'build'
      ? path.join(mcpDirectory, 'dist')
      : undefined
    : path.resolve(outDirArg);

if (mode === 'test-build' && outputDirectory === undefined) {
  console.error('test-build requires --outDir.');
  process.exit(1);
}

const tempDirectory = fs.mkdtempSync(
  path.join(os.tmpdir(), 'allusion-tools-mcp-compile-'),
);
const coreTypesDirectory = path.join(tempDirectory, 'core');

try {
  const coreResult = spawnSync(
    process.execPath,
    [
      typescriptCli,
      '-p',
      'tsconfig.json',
      '--emitDeclarationOnly',
      '--declaration',
      '--sourceMap',
      'false',
      '--outDir',
      coreTypesDirectory,
    ],
    { cwd: coreDirectory, stdio: 'inherit' },
  );
  if (coreResult.status !== 0) {
    process.exitCode = coreResult.status ?? 1;
  } else {
    const generatedConfig = {
      extends: toPosix(path.relative(tempDirectory, path.join(mcpDirectory, settings.config))),
      compilerOptions: {
        paths: {
          '@allusion-tools/core': ['./core/index.d.ts'],
        },
        typeRoots: [toPosix(path.join(mcpDirectory, 'node_modules', '@types'))],
        types: ['node'],
        noEmit: mode === 'typecheck',
        rootDir: toPosix(
          path.relative(
            tempDirectory,
            settings.includeTests ? repositoryRoot : path.join(mcpDirectory, 'src'),
          ),
        ),
        ...(outputDirectory === undefined ? {} : { outDir: toPosix(outputDirectory) }),
      },
      include: [
        toPosix(path.relative(tempDirectory, path.join(mcpDirectory, 'src/**/*.ts'))),
        ...(settings.includeTests
          ? [toPosix(path.relative(tempDirectory, path.join(mcpDirectory, 'test/**/*.ts')))]
          : []),
      ],
    };
    const generatedConfigPath = path.join(tempDirectory, 'tsconfig.generated.json');
    fs.writeFileSync(generatedConfigPath, `${JSON.stringify(generatedConfig, null, 2)}\n`);
    runTsc(['-p', generatedConfigPath], mcpDirectory);
  }
} finally {
  fs.rmSync(tempDirectory, { recursive: true, force: true });
}
