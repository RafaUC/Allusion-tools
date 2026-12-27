import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_PROTOCOL_VERSION,
  SERVER_INFO,
  createMcpProtocol,
  type JsonRpcResponse,
  type McpProtocol,
} from '../src/mcp/protocol.ts';
import { createToolRegistry } from '../src/mcp/tools.ts';

function single(response: JsonRpcResponse | JsonRpcResponse[] | null): JsonRpcResponse | null {
  if (Array.isArray(response)) {
    throw new Error('Expected a single JSON-RPC response.');
  }
  return response;
}

async function call(
  protocol: McpProtocol,
  message: unknown,
): Promise<JsonRpcResponse | null> {
  return single(await protocol.handleMessage(message));
}

test('initialize negotiates a supported version and advertises tools', async () => {
  const protocol = createMcpProtocol(createToolRegistry());

  const supported = await call(protocol, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test' } },
  });
  assert.deepEqual(supported?.result, {
    protocolVersion: '2025-03-26',
    capabilities: { tools: { listChanged: false } },
    serverInfo: SERVER_INFO,
    instructions: (supported?.result as { instructions: string }).instructions,
  });

  const fallback = await call(protocol, {
    jsonrpc: '2.0',
    id: 'init',
    method: 'initialize',
    params: { protocolVersion: 'unknown' },
  });
  assert.equal((fallback?.result as { protocolVersion: string }).protocolVersion, DEFAULT_PROTOCOL_VERSION);
});

test('ping responds and notifications never respond', async () => {
  const protocol = createMcpProtocol(createToolRegistry());

  assert.deepEqual(await call(protocol, { jsonrpc: '2.0', id: 2, method: 'ping' }), {
    jsonrpc: '2.0',
    id: 2,
    result: {},
  });
  assert.equal(
    await protocol.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })),
    null,
  );
  assert.equal(
    await protocol.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'ping' })),
    null,
  );
  assert.equal(await protocol.handleLine('   '), null);
});

test('tools/list returns descriptors without handlers', async () => {
  const registry = createToolRegistry([
    {
      name: 'echo',
      description: 'Echo arguments.',
      inputSchema: { type: 'object', properties: {} },
      handler: (args) => args,
    },
  ]);
  const protocol = createMcpProtocol(registry);

  const response = await call(protocol, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.deepEqual(response?.result, {
    tools: [
      {
        name: 'echo',
        description: 'Echo arguments.',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
  });
});

test('tools/call awaits async handlers and formats results', async () => {
  const protocol = createMcpProtocol(
    createToolRegistry([
      {
        name: 'echo',
        description: 'Echo arguments.',
        inputSchema: { type: 'object', properties: {} },
        handler: async (args) => ({ received: args }),
      },
      {
        name: 'text',
        description: 'Return text.',
        inputSchema: { type: 'object', properties: {} },
        handler: () => 'plain text',
      },
      {
        name: 'nothing',
        description: 'Return nothing.',
        inputSchema: { type: 'object', properties: {} },
        handler: () => undefined,
      },
    ]),
  );

  const echoed = await call(protocol, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'echo', arguments: { value: 1 } },
  });
  assert.deepEqual(echoed?.result, {
    content: [{ type: 'text', text: JSON.stringify({ received: { value: 1 } }, null, 2) }],
  });

  const text = await call(protocol, {
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'text', arguments: {} },
  });
  assert.deepEqual(text?.result, { content: [{ type: 'text', text: 'plain text' }] });

  const nothing = await call(protocol, {
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'nothing' },
  });
  assert.deepEqual(nothing?.result, { content: [{ type: 'text', text: 'null' }] });
});

test('tools/call returns isError results for tool failures', async () => {
  const protocol = createMcpProtocol(
    createToolRegistry([
      {
        name: 'fail',
        description: 'Throw an error.',
        inputSchema: { type: 'object', properties: {} },
        handler: () => {
          throw new Error('write: refused: read-only: createTag');
        },
      },
    ]),
  );

  const failed = await call(protocol, {
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'fail', arguments: {} },
  });
  assert.deepEqual(failed?.result, {
    content: [{ type: 'text', text: 'write: refused: read-only: createTag' }],
    isError: true,
  });

  const unknown = await call(protocol, {
    jsonrpc: '2.0',
    id: 8,
    method: 'tools/call',
    params: { name: 'missing', arguments: {} },
  });
  assert.deepEqual(unknown?.result, {
    content: [{ type: 'text', text: 'Unknown tool: "missing".' }],
    isError: true,
  });
});

test('tools/call validates name and arguments', async () => {
  const protocol = createMcpProtocol(createToolRegistry());

  const missingName = await call(protocol, {
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { arguments: {} },
  });
  assert.equal(missingName?.error?.code, -32602);

  const invalidArgs = await call(protocol, {
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: { name: 'anything', arguments: [] },
  });
  assert.equal(invalidArgs?.error?.code, -32602);
});

test('malformed input and unknown methods produce JSON-RPC errors', async () => {
  const protocol = createMcpProtocol(createToolRegistry());

  const parseError = single(await protocol.handleLine('{invalid json'));
  assert.equal(parseError?.error?.code, -32700);

  const invalidRequest = await call(protocol, { jsonrpc: '2.0', id: 11 });
  assert.equal(invalidRequest?.error?.code, -32600);
  assert.equal(invalidRequest?.id, 11);

  const unknownMethod = await call(protocol, {
    jsonrpc: '2.0',
    id: 12,
    method: 'resources/list',
  });
  assert.equal(unknownMethod?.error?.code, -32601);

  const unknownNotification = await protocol.handleLine(
    JSON.stringify({ jsonrpc: '2.0', method: 'resources/list' }),
  );
  assert.equal(unknownNotification, null);
});

test('batch requests return responses for requests only', async () => {
  const protocol = createMcpProtocol(createToolRegistry());

  const batch = await protocol.handleLine(
    JSON.stringify([
      { jsonrpc: '2.0', id: 13, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 14, method: 'tools/list' },
    ]),
  );
  if (!Array.isArray(batch)) {
    throw new Error('Expected batch responses.');
  }
  assert.deepEqual(batch.map((response) => response.id), [13, 14]);

  const notificationsOnly = await protocol.handleLine(
    JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/cancelled' }]),
  );
  assert.equal(notificationsOnly, null);

  const emptyBatch = single(await protocol.handleLine('[]'));
  assert.equal(emptyBatch?.error?.code, -32600);
});

test('tool registry rejects duplicate names', () => {
  const descriptor = {
    name: 'duplicate',
    description: 'Duplicate tool.',
    inputSchema: { type: 'object', properties: {} },
    handler: () => null,
  };
  assert.throws(() => createToolRegistry([descriptor, descriptor]), /Duplicate tool name/);
});
