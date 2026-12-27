/** Transport-agnostic MCP JSON-RPC 2.0 message handling over newline-delimited input. */

import type { ToolRegistry } from './tools.ts';

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

export type McpProtocolVersion = (typeof SUPPORTED_PROTOCOL_VERSIONS)[number];

export const DEFAULT_PROTOCOL_VERSION: McpProtocolVersion = SUPPORTED_PROTOCOL_VERSIONS[0];

export const SERVER_INFO = {
  name: '@allusion-tools/mcp',
  version: '0.1.0',
} as const;

export const SERVER_INSTRUCTIONS =
  'Read and write Allusion data through the dedicated tools backed by @allusion-tools/core. ' +
  'Resolve IDs with read tools before mutating; writes use core write coordination and invariants. ' +
  'Raw SQL, backups and location-tree mutations are not available.';

export type JsonRpcId = string | number | null;

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcError;
}

export interface McpProtocol {
  handleMessage(
    message: unknown,
  ): Promise<JsonRpcResponse | JsonRpcResponse[] | null>;
  handleLine(line: string): Promise<JsonRpcResponse | JsonRpcResponse[] | null>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function responseId(value: unknown): JsonRpcId {
  return typeof value === 'string' || typeof value === 'number' ? value : null;
}

function errorResponse(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function resultResponse(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatToolResult(value: unknown, isError = false): Record<string, unknown> {
  const text =
    typeof value === 'string'
      ? value
      : (JSON.stringify(value === undefined ? null : value, null, 2) ?? 'null');
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

/** Creates a protocol handler backed by a tool registry. */
export function createMcpProtocol(tools: ToolRegistry): McpProtocol {
  async function handleRequest(message: Record<string, unknown>): Promise<JsonRpcResponse | null> {
    const method = message.method as string;
    const notification = message.id === undefined || message.id === null;
    const id = responseId(message.id);
    const params = isRecord(message.params) ? message.params : {};

    switch (method) {
      case 'initialize': {
        if (notification) {
          return null;
        }
        const requested =
          typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(
          requested,
        )
          ? (requested as McpProtocolVersion)
          : DEFAULT_PROTOCOL_VERSION;
        return resultResponse(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: SERVER_INSTRUCTIONS,
        });
      }

      case 'notifications/initialized':
      case 'initialized':
      case 'notifications/cancelled':
        return null;

      case 'ping':
        return notification ? null : resultResponse(id, {});

      case 'tools/list':
        return notification ? null : resultResponse(id, { tools: tools.listTools() });

      case 'tools/call': {
        if (notification) {
          return null;
        }
        const name = params.name;
        if (typeof name !== 'string' || name.trim().length === 0) {
          return errorResponse(id, -32602, 'tools/call requires a tool name.');
        }
        const rawArgs = params.arguments;
        if (rawArgs !== undefined && !isRecord(rawArgs)) {
          return errorResponse(id, -32602, 'tools/call arguments must be an object.');
        }
        try {
          const result = await tools.callTool(name, isRecord(rawArgs) ? rawArgs : {});
          return resultResponse(id, formatToolResult(result));
        } catch (error) {
          return resultResponse(id, formatToolResult(errorMessage(error), true));
        }
      }

      default:
        return notification
          ? null
          : errorResponse(id, -32601, `Method not found: ${method}`);
    }
  }

  async function handleSingle(message: unknown): Promise<JsonRpcResponse | null> {
    if (!isRecord(message) || typeof message.method !== 'string') {
      const id = isRecord(message) ? responseId(message.id) : null;
      return errorResponse(id, -32600, 'Invalid Request.');
    }
    try {
      return await handleRequest(message);
    } catch (error) {
      return errorResponse(responseId(message.id), -32603, `Internal error: ${errorMessage(error)}`);
    }
  }

  async function handleMessage(
    message: unknown,
  ): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
    if (Array.isArray(message)) {
      if (message.length === 0) {
        return errorResponse(null, -32600, 'Invalid Request.');
      }
      const responses: JsonRpcResponse[] = [];
      for (const item of message) {
        const response = await handleSingle(item);
        if (response !== null) {
          responses.push(response);
        }
      }
      return responses.length > 0 ? responses : null;
    }
    return handleSingle(message);
  }

  return {
    handleMessage,
    async handleLine(line: string): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        return null;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return errorResponse(null, -32700, 'Parse error: invalid JSON.');
      }
      return handleMessage(parsed);
    },
  };
}
