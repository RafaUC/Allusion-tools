import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { test } from 'node:test';

import { createAllusionFixture } from '../../core/test/helpers/allusionFixture.ts';

const SERVER_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/server.js');

interface ServerProcess {
  request(method: string, params?: unknown): Promise<{ result?: unknown; error?: unknown }>;
  notify(method: string, params?: unknown): void;
  close(): Promise<{ code: number | null; stderr: string }>;
}

function startServer(dbPath: string, cwd: string, readOnly: boolean): ServerProcess {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('ALLUSION_')) {
      delete env[key];
    }
  }
  env.ALLUSION_TOOLS_DB_PATH = dbPath;
  env.ALLUSION_TOOLS_READ_ONLY = readOnly ? '1' : '0';

  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  let stderr = '';
  let nextId = 1;
  const pending = new Map<number, (message: { result?: unknown; error?: unknown }) => void>();

  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line.length > 0) {
        const message = JSON.parse(line) as {
          id?: number | string | null;
          result?: unknown;
          error?: unknown;
        };
        if (typeof message.id === 'number') {
          const resolve = pending.get(message.id);
          if (resolve) {
            pending.delete(message.id);
            resolve(message);
          }
        }
      }
      newline = buffer.indexOf('\n');
    }
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  const closed = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    child.on('close', (code) => resolve({ code, stderr }));
  });

  return {
    request(method: string, params: unknown = {}): Promise<{ result?: unknown; error?: unknown }> {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Timed out waiting for ${method}`));
        }, 15000);
        pending.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method: string, params: unknown = {}): void {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    close(): Promise<{ code: number | null; stderr: string }> {
      child.stdin.end();
      return closed;
    },
  };
}

function toolPayload(message: { result?: unknown }): {
  text: string;
  isError: boolean;
  value: unknown;
} {
  const result = message.result as {
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  assert.equal(result.content[0]?.type, 'text');
  const text = result.content[0]?.text ?? '';
  const isError = result.isError === true;
  return { text, isError, value: isError ? text : JSON.parse(text) };
}

test('stdio server exposes core tools and handles requests on a temporary database', async () => {
  const fixture = createAllusionFixture();
  const server = startServer(fixture.dbPath, fixture.dir, false);
  try {
    const init = await server.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    });
    const initResult = init.result as {
      protocolVersion: string;
      capabilities: { tools: unknown };
      serverInfo: { name: string };
      instructions: string;
    };
    assert.equal(initResult.protocolVersion, '2025-06-18');
    assert.equal(initResult.serverInfo.name, '@allusion-tools/mcp');
    assert.ok(initResult.capabilities.tools);
    assert.ok(initResult.instructions.length > 0);

    server.notify('notifications/initialized');

    const list = await server.request('tools/list');
    const tools = (list.result as { tools: Array<{ name: string }> }).tools;
    const names = tools.map((tool) => tool.name);
    assert.equal(tools.length, 42);
    assert.ok(names.includes('refresh_file_tag_counts'));
    assert.ok(names.includes('get_database_info'));
    assert.ok(names.includes('apply_tag_plan'));
    assert.ok(names.includes('set_location_tags'));
    assert.equal(names.includes('query_sql'), false);
    assert.equal(names.includes('backup_db'), false);
    assert.equal(names.includes('add_location'), false);

    const info = toolPayload(
      await server.request('tools/call', { name: 'get_database_info', arguments: {} }),
    );
    assert.equal(info.isError, false);
    assert.equal((info.value as { dbPath: string }).dbPath, fixture.dbPath);

    const created = toolPayload(
      await server.request('tools/call', {
        name: 'create_tag',
        arguments: { id: 'tag-stdio', name: 'Stdio Tag' },
      }),
    );
    assert.equal(created.isError, false);
    assert.equal((created.value as { id: string }).id, 'tag-stdio');

    const ping = await server.request('ping');
    assert.deepEqual(ping.result, {});
  } finally {
    const closed = await server.close();
    assert.equal(closed.code, 0);
    assert.equal(closed.stderr.includes('"jsonrpc"'), false);
    fixture.cleanup();
  }
});

test('stdio server honors read-only configuration', async () => {
  const fixture = createAllusionFixture();
  const server = startServer(fixture.dbPath, fixture.dir, true);
  try {
    await server.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    });
    server.notify('notifications/initialized');

    const info = toolPayload(
      await server.request('tools/call', { name: 'get_database_info', arguments: {} }),
    );
    assert.equal(info.isError, false);

    const blocked = toolPayload(
      await server.request('tools/call', {
        name: 'create_tag',
        arguments: { name: 'Should fail' },
      }),
    );
    assert.equal(blocked.isError, true);
    assert.match(blocked.text, /read-only|refused/i);
  } finally {
    const closed = await server.close();
    assert.equal(closed.code, 0);
    fixture.cleanup();
  }
});
