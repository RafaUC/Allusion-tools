/**
 * Type-only stand-in for Allusion's common/promise module.
 *
 * The vendored `api/data-storage.ts` imports `BatchFetcher`; the runtime promise helpers in
 * upstream `common/promise.ts` are not used by core.
 */
export type BatchFetcher<T, NextOpts> = (opts?: NextOpts) => Promise<{
  items: T[];
  nextOpts?: NextOpts;
}>;
