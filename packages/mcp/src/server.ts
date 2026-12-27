#!/usr/bin/env node
/** MCP stdio entry point: protocol stdout, diagnostics stderr, one shared core adapter. */

import readline from 'node:readline';

import { openBackendAdapter, resolveCoreConfig } from '@allusion-tools/core';
import type { BackendAdapter } from '@allusion-tools/core';

import { createCoreToolDefinitions } from './mcp/coreTools.ts';
import { createMcpProtocol } from './mcp/protocol.ts';
import { createToolRegistry } from './mcp/tools.ts';

const LOG_SCOPE = '[mcp]';

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function writeMessage(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function routeDiagnosticsToStderr(): void {
  const toStderr = (...args: unknown[]): void => {
    console.error(...args);
  };
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
}

async function main(): Promise<void> {
  // Vendored backend logs through console.info; stdio protocol reserves stdout.
  routeDiagnosticsToStderr();
  let adapter: BackendAdapter;
  try {
    const config = resolveCoreConfig();
    adapter = await openBackendAdapter(config);
  } catch (error) {
    process.stderr.write(`${LOG_SCOPE} startup failed: ${describeError(error)}\n`);
    process.exitCode = 1;
    return;
  }

  const protocol = createMcpProtocol(
    createToolRegistry(createCoreToolDefinitions(adapter)),
  );
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let pending: Promise<void> = Promise.resolve();
  let shuttingDown = false;

  const shutdown = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    try {
      await pending;
      await adapter.close();
    } catch (error) {
      process.stderr.write(`${LOG_SCOPE} shutdown failed: ${describeError(error)}\n`);
      process.exitCode = 1;
    } finally {
      input.close();
      process.exit(process.exitCode ?? 0);
    }
  };

  input.on('line', (line) => {
    pending = pending
      .then(async () => {
        const response = await protocol.handleLine(line);
        if (Array.isArray(response)) {
          for (const message of response) {
            writeMessage(message);
          }
        } else if (response !== null) {
          writeMessage(response);
        }
      })
      .catch((error: unknown) => {
        process.stderr.write(`${LOG_SCOPE} protocol failure: ${describeError(error)}\n`);
      });
  });
  input.on('close', () => {
    void shutdown();
  });

  const onSignal = (): void => {
    void shutdown();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  process.stdin.resume();
}

void main().catch((error: unknown) => {
  process.stderr.write(`${LOG_SCOPE} fatal: ${describeError(error)}\n`);
  process.exitCode = 1;
});
