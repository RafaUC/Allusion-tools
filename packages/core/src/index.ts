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
  ListTagsOptions,
  ListTagsResult,
  RecountTagResult,
  RecountTagsOptions,
  RecountTagsResult,
  SkippedLargeGroup,
  TagAliasCollision,
  TagCandidate,
  TagClosureResult,
  TagCooccurringTag,
  TagContextEntry,
  TagContextOptions,
  TagContextResult,
  TagCreateInput,
  TagMergeInput,
  TagMoveInput,
  TagOverviewEntry,
  TagOverviewOptions,
  TagOverviewResult,
  TagPathNode,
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
  TagQueryRef,
  TagSummary,
  TagTreeNode,
  TagTreeOptions,
  TagTreeResult,
  TagUpdateInput,
  TagWithPath,
  TagsContextCandidateHint,
  TagsContextFoundEntry,
  TagsContextMissingEntry,
  TagsContextOptions,
  TagsContextRelatedTag,
  TagsContextResult,
} from './backend/commands/tags/index.ts';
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
