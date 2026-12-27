/** Tool registry types shared by the MCP protocol layer and registered tools. */

export type ToolArguments = Record<string, unknown>;

export type ToolHandler = (args: ToolArguments) => unknown | Promise<unknown>;

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolDefinition extends ToolDescriptor {
  handler: ToolHandler;
}

export interface ToolRegistry {
  listTools(): ToolDescriptor[];
  callTool(name: string, args?: ToolArguments): Promise<unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Builds a registry with unique tool names; handlers are awaited by `callTool`. */
export function createToolRegistry(definitions: readonly ToolDefinition[] = []): ToolRegistry {
  const byName = new Map<string, ToolDefinition>();
  for (const definition of definitions) {
    if (typeof definition.name !== 'string' || definition.name.trim().length === 0) {
      throw new Error('Tool name must be a non-empty string.');
    }
    if (byName.has(definition.name)) {
      throw new Error(`Duplicate tool name: "${definition.name}".`);
    }
    byName.set(definition.name, definition);
  }

  return {
    listTools(): ToolDescriptor[] {
      return Array.from(byName.values(), (definition) => ({
        name: definition.name,
        description: definition.description,
        inputSchema: definition.inputSchema,
      }));
    },

    async callTool(name: string, args: ToolArguments = {}): Promise<unknown> {
      const definition = byName.get(name);
      if (definition === undefined) {
        throw new Error(`Unknown tool: "${name}".`);
      }
      const safeArgs = isRecord(args) ? args : {};
      return definition.handler(safeArgs);
    },
  };
}
