// Public entry point for @allusion-tools/core.

export {
  BackendAdapter,
  closeSharedBackend,
  getSharedBackend,
  openBackendAdapter,
} from './backend/backendAdapter.ts';
export type { BackendAdapterOptions } from './backend/backendAdapter.ts';
export type {
  GuardedWriteOptions,
  WriteSession,
  WriteSessionOptions,
} from './backend/writeProtocolAdapter.ts';
export { AllusionProfiles, resolveCoreConfig } from './config/coreConfig.ts';
export type {
  AllusionProfile,
  CoreConfig,
  CoreConfigInput,
  CoreConfigLayout,
  CoreConfigPathSource,
  CoreConfigReadOnlySource,
} from './config/coreConfig.ts';
export type {
  ProtocolInitOptions,
  WriteRefusal,
  WriteRefusalReason,
} from './vendor/allusion/backend/writeProtocol.ts';
