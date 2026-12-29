// Vendored from Allusion (feature/file-groups @ f1fa631). GPL-3.0-only. Do not edit directly; see packages/core/UPSTREAM.md.

export type ID = string;

export function generateId(): ID {
  // Generates a v4 UUID
  return globalThis.crypto.randomUUID();
}
