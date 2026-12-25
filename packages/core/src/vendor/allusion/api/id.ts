// Vendored from Allusion (feature/write-grant @ 39191d0). GPL-3.0-only. Do not edit directly; see packages/core/UPSTREAM.md.

export type ID = string;

export function generateId(): ID {
  // Generates a v4 UUID
  return globalThis.crypto.randomUUID();
}
