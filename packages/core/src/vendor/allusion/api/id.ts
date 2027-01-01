// Vendored from Allusion (master @ ef6db88). GPL-3.0-only. Do not edit directly; see packages/core/UPSTREAM.md.

export type ID = string;

export function generateId(): ID {
  // Generates a v4 UUID
  return globalThis.crypto.randomUUID();
}
