// Public entry point for @allusion-tools/core.

export {
  BackendAdapter,
  closeSharedBackend,
  getSharedBackend,
  openBackendAdapter,
} from './backend/backendAdapter.ts';
export type { BackendAdapterOptions, FileReadOptions } from './backend/backendAdapter.ts';
export {
  SUPPORTED_MIGRATIONS,
  SUPPORTED_PROTOCOL_VERSION,
  inspectDatabase,
} from './backend/databaseCompatibility.ts';
export type {
  CompatibilityReason,
  DatabaseCompatibilityReport,
  DatabaseStatus,
  ProtocolClassification,
} from './backend/databaseCompatibility.ts';
export type {
  GuardedWriteOptions,
  WriteSession,
  WriteSessionOptions,
} from './backend/writeProtocolAdapter.ts';
export type {
  ApplyTagPlanInput,
  RecountTagResult,
  RecountTagsOptions,
  RecountTagsResult,
  TagCreateInput,
  TagMergeInput,
  TagMoveInput,
  TagPlanAction,
  TagPlanActionResult,
  TagPlanAssignAction,
  TagPlanCreateAction,
  TagPlanDeleteAction,
  TagPlanMergeAction,
  TagPlanMoveAction,
  TagPlanRecountAction,
  TagPlanRef,
  TagPlanRemoveAction,
  TagPlanResult,
  TagPlanUpdateAction,
  TagUpdateInput,
} from './backend/commands/tags.ts';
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
export * from './dto.ts';
export { parseDateValue, serializeDateForJson, serializeForJson } from './serialization.ts';
export type { DateAsString } from './serialization.ts';
