export { CharacterEngine } from './engine.js';
export {
  upgradeAggregateRelationshipState,
  upgradeRuntimeRelationshipState,
} from './engine.js';
export {
  defaultDomainRules,
  DOMAIN_CATALOGUE_VERSION,
  FATAL_STATUS_IDS,
  INCAPACITATING_STATUS_IDS,
  OBSERVABLE_SCENE_OPERATIONS,
} from './domain.js';
export type {
  OpeningBaselineCalibration,
  ProcessResult,
  ProcessStatus,
  RelationshipEdit,
  RollbackResult,
} from './engine.js';
export { InMemoryStorage, RevisionConflictError } from './storage.js';
export { applyTransaction } from './reducer.js';
export {
  canonicalizeGroupState,
  createNeutralPairRelationship,
  ensurePairRelationship,
  getRelationship,
  groupStateFromSolo,
  projectGroupToSolo,
  removeActor,
  setPresentActors,
  setRelationship,
  upsertActor,
} from './group-state.js';
export { applyGroupOperation, replayGroupTransactions } from './group-reducer.js';
export type { ReducedGroupState } from './group-reducer.js';
export { migrateSoloToGroup, migrateGroupToSolo } from './group-migration.js';
export type {
  SoloToGroupParams,
  GroupToSoloParams,
} from './group-migration.js';
export { partitionProposalByConfidence } from './proposal-partition.js';
export type { ConfidencePartition } from './proposal-partition.js';
export { retrieveMemories } from './memory.js';
export type { RetrievalOptions, RetrievedMemory } from './memory.js';
export {
  HybridRetrievalProvider,
  LexicalRetrievalProvider,
  memoryText,
  memoryTopicTag,
  VectorRetrievalProvider,
} from './retrieval-v2.js';
export type { VectorSearchAdapter, VectorSearchHit } from './retrieval-v2.js';
export {
  EMBEDDING_CACHE_FORMAT_VERSION,
  EmbeddingVectorAdapter,
} from './embedding-retrieval.js';
export type {
  EmbeddingCacheRecord,
  EmbeddingCacheStore,
  EmbeddingProvider,
  EmbeddingModelInfo,
} from './embedding-retrieval.js';
export {
  emptyStatsSheet,
  computeDerivedValue,
  validateStatDefinition,
  addStatDefinition,
  removeStatDefinition,
  setManualStat,
  readStat,
  resolveStats,
  projectStatsToPrompt,
  statPreset,
} from './character-stats.js';
export type { ResolvedStat, StatMutationResult } from './character-stats.js';
export {
  findMemoryDuplicateClusters,
  previewMemoryMerge,
} from './memory-maintenance.js';
export { PROMPT_BUDGET_PROFILES, projectPromptState, renderPromptState } from './prompt.js';
export { formatPromptValue } from './prompt.js';
export { projectPromptBlocks } from './prompt-projection.js';
export { projectGroupPromptBlocks } from './group-prompt-projection.js';
export type {
  GroupPromptBlockId,
  GroupPromptProjection,
  GroupPromptProjectionContext,
} from './group-prompt-projection.js';
export type { CharacterPromptProjection, PromptProjectionBlock, PromptProjectionRow } from './prompt-projection.js';
export type { PromptRenderResult } from './prompt.js';
export { packPrompt, PromptBudgetError } from './prompt-packer.js';
export { approximateTokenCount, createTokenCounter } from './token-counter.js';
export {
  buildMemoryHealthReport,
  type MemoryHealthInput,
} from './memory-health.js';
export type {
  PackedPrompt,
  PromptBlock,
  PromptBlockDiagnostic,
  PromptEnvelope,
  PromptPackingDiagnostics,
  TokenCounter,
} from './prompt-packer.js';
export {
  assertRuntimeInvariants,
  dryRunTransaction,
  validateEventProposal,
} from './validator.js';
export type { DryRunResult } from './validator.js';
export { validateJsonSchema } from './schema-validator.js';
export type { SchemaValidationError } from './schema-validator.js';
export {
  canCharacterKnowEvent,
  createKnowledgeTransfer,
  directKnowledgeForWitnesses,
  eventLedgerHash,
  knowledgeTransferIdentityKey,
  observedEventIdentityKey,
  resolveObservedEvent,
} from './event-ledger.js';
export type { ObservedEventCandidate } from './event-ledger.js';
export {
  createRedactedExecutionTrace,
  providerFingerprint,
} from './provider-diagnostics.js';
export type { ExecutionTraceInput } from './provider-diagnostics.js';
export {
  applyTrackerPatch,
  trackerPredicateMatches,
  TrackerValidationError,
  validateTrackerInstance,
  validateTrackerTemplate,
  evaluateTrackerTrigger,
  normalizeTrackerTrigger,
} from './trackers.js';
export { CampaignEngine } from './campaign/engine.js';
export type {
  CampaignBindingInput,
  BranchCleanupPreview,
  BranchComparison,
  CampaignParticipantInput,
  CampaignRollbackResult,
  CampaignSnapshot,
  CreateCampaignInput,
  ForkCampaignInput,
  HandoffCommitResult,
} from './campaign/engine.js';
export {
  applyCampaignTransaction,
  assertCampaignInvariants,
  CampaignRuleError,
} from './campaign/reducer.js';
export { validateSceneHandoffProposal } from './campaign/validator.js';
export { InMemoryCampaignStorage } from './campaign/storage.js';
export {
  buildEpistemicSnapshot,
  buildEpistemicTriggerEvents,
  deriveEpistemicReveals,
  deriveSceneSecrets,
} from './campaign/epistemic-snapshot.js';
export type {
  DerivedSceneSecret,
  EpistemicRevealTransition,
} from './campaign/epistemic-snapshot.js';
export {
  packCampaignPrompt,
  projectCampaignPrompt,
  renderCampaignPromptBlocks,
} from './campaign/prompt.js';
export {
  builtInTrackerTemplates,
  CampaignTrackerEngine,
  migrateLegacyCampaignTrackers,
} from './campaign/tracker-engine.js';
export type {
  CampaignPromptBlock,
  CampaignPromptProjection,
  CampaignPromptProjectionContext,
  PackedCampaignPrompt,
} from './campaign/prompt.js';
export {
  relationshipStatusGuidance,
} from './relationship.js';
export {
  applyAcceptedRelationshipEvidence,
  consolidateRelationshipEvidence,
  normalizeRelationshipEvidenceCandidate,
  RELATIONSHIP_EVENT_TYPES,
} from './relationship-evidence.js';
export type { RawRelationshipEvidenceCandidate } from './relationship-evidence.js';
export {
  applyRelationshipStatusPreset,
  createUnknownRelationship,
  ensureRelationship,
  levelForRange,
  relationshipIssues,
  relationshipValue,
  relationshipValueFromLevel,
  relationshipValueFromNumber,
  RELATIONSHIP_DIMENSIONS,
  RELATIONSHIP_LEVEL_RANGES,
  RELATIONSHIP_OPTIONAL_DIMENSIONS,
  RELATIONSHIP_STATUS_PRESETS,
  setDeclaredRelationshipStatus,
  unknownRelationshipValue,
  upgradePersistedRelationship,
} from './relationship-model-v2.js';
export {
  applyRuntimeRelationshipDelta,
  replayRelationshipDynamics,
} from './relationship-dynamics.js';
export type {
  RelationshipDynamicsDiagnostics,
  RelationshipDynamicsResult,
} from './relationship-dynamics.js';
export {
  buildRelationshipExplainability,
  exportRelationshipJournal,
  RELATIONSHIP_JOURNAL_VERSION,
} from './relationship-explainability.js';
export type {
  RelationshipDimensionExplanation,
  RelationshipExplainability,
  RelationshipJournalExport,
  RelationshipRevisionExplanation,
  RelationshipTimelineEntry,
} from './relationship-explainability.js';
export {
  buildGuardLexicon,
  checkContinuity,
  checkContinuityAsync,
  GUARD_RULES_VERSION,
  resetGuardLexiconCache,
} from './continuity-guard.js';
export type {
  ContinuityCheckOptions,
  GuardLexicon,
  GuardLexiconSource,
  SemanticContinuityCheck,
} from './continuity-guard.js';
export {
  backfillBatchSatisfied,
  backfillRecords,
  chatBackfillDiff,
  clampBackfillBatchSize,
  DEFAULT_BACKFILL_BATCH_SIZE,
  MAX_BACKFILL_BATCH_SIZE,
  MIN_BACKFILL_BATCH_SIZE,
  pendingBackfillTurns,
  planChatBackfillBatches,
  stampBackfillOrigin,
} from './backfill.js';
export {
  activeReplayDecisionsForTurn,
  applyMemoryProtectedDecision,
  applyRelationshipPatches,
  buildProtectedManifest,
  operationSemanticTarget,
  protectedDecisionIssues,
  relationshipPatches,
  PROTECTED_DECISION_BYTES_LIMIT,
  PROTECTED_DECISION_LIMIT,
} from './protected-decisions.js';
export type { ProtectedManifest } from './protected-decisions.js';
export {
  createNarrativeDigest,
  DEFAULT_DIGEST_BATCH_SIZE,
  DEFAULT_DIGEST_KEEP_VISIBLE,
  DEFAULT_DIGEST_MIN_CHILDREN,
  digestIsPromptEligible,
  expandNarrativeDigest,
  expandNarrativeDigestHierarchy,
  messagesEligibleForAutoHide,
  narrativeDigestPromptBlocks,
  planDigestBatches,
  planNarrativeDigestWork,
  selectNarrativeContext,
  staleDigestsAfterDivergence,
  stripDigestReasoning,
  supersedeNarrativeDigests,
} from './narrative-digest.js';
export {
  normalizeEntityName,
  resolveEntity,
  resolveEntities,
} from './entity-resolver.js';
export {
  applyKnowledgeImport,
  emptyKnowledgeLayer,
  rollbackKnowledgeImport,
  stageKnowledgeImport,
  suggestKnowledgeMaintenance,
} from './knowledge-interop.js';
export type { StageKnowledgeInput } from './knowledge-interop.js';
export { createNarrativeArc } from './narrative-arc.js';
export {
  buildTemporalGraph,
  evaluateTemporalGraphGate,
  graphAwareRetrievalSignal,
  traverseTemporalGraph,
} from './temporal-graph.js';
export type {
  TemporalBenchmarkCase,
  TemporalGraphBuildInput,
} from './temporal-graph.js';
export type {
  AutoHideMessage,
  CreateNarrativeDigestInput,
  DigestBatch,
  DigestSourceMessage,
  NarrativeContextItem,
  NarrativeContextLayer,
  NarrativeContextSelection,
  NarrativeDigestWorkPlan,
  NarrativeLayerBudgets,
} from './narrative-digest.js';
export {
  clamp,
  deepClone,
  isJsonValue,
  sha256,
  stableId,
  stableUnicodeId,
  stableStringify,
} from './utils.js';
export {
  OBSERVATION_PREDICATE_CATALOG_V3,
  observationPredicateV3,
} from './predicate-catalog-v3.js';
export {
  OBSERVATION_PREDICATE_RETRIEVAL_HINTS_V3,
  PREDICATE_RETRIEVER_V3_VERSION,
  normalizePredicateRetrievalTextV3,
  retrievePredicateCandidatesForSpansV3,
  retrievePredicateCandidatesV3,
  tokenizePredicateRetrievalTextV3,
} from './predicate-retriever-v3.js';
export {
  atomicEvidenceRangesV3,
  normalizeEvidenceV3,
} from './evidence-v3.js';
export type {
  EvidenceParticipantV3,
  NormalizeEvidenceOptionsV3,
} from './evidence-v3.js';
export {
  analyzeObservationQualifiersV3,
} from './qualifier-v3.js';
export type { ObservationQualifiersV3 } from './qualifier-v3.js';
export {
  bindExtractionToObservationsV3,
  extractionIdV3,
  resolveObservationConflictsV3,
  validateExtractionDecisionsV3,
} from './observation-binding-v3.js';
export type {
  BoundObservationBatchV3,
  ConflictResolutionV3,
  ExtractionValidationV3,
} from './observation-binding-v3.js';
export {
  applyHealthTransitionsV3,
  HEALTH_LIFECYCLE_RULE_VERSION_V3,
  reduceHealthObservationsV3,
} from './health-lifecycle-v3.js';
export {
  augmentInventoryEvidenceV3,
} from './inventory-grounding-v3.js';
export {
  applyInventoryTransitionsV3,
  INVENTORY_LIFECYCLE_RULE_VERSION_V3,
  reduceInventoryObservationsV3,
} from './inventory-lifecycle-v3.js';
export {
  applyObservationTransitionsV3,
  reduceObservationDomainsV3,
} from './observation-reducer-v3.js';
export { augmentSceneEvidenceV3 } from './scene-grounding-v3.js';
export {
  applySceneTransitionsV3,
  currentSceneStateV3,
  reduceSceneObservationsV3,
  SCENE_LIFECYCLE_RULE_VERSION_V3,
} from './scene-lifecycle-v3.js';
export { augmentQuestGoalEvidenceV3 } from './quest-goal-grounding-v3.js';
export {
  applyQuestGoalTransitionsV3,
  QUEST_GOAL_LIFECYCLE_RULE_VERSION_V3,
  reduceQuestGoalObservationsV3,
} from './quest-goal-lifecycle-v3.js';
export { augmentSocialAffectEvidenceV3 } from './social-affect-grounding-v3.js';
export {
  applySocialAffectTransitionsV3,
  reduceSocialAffectObservationsV3,
  socialAffectObservedRecordsV3,
  SOCIAL_AFFECT_LIFECYCLE_RULE_VERSION_V3,
} from './social-affect-lifecycle-v3.js';
export { augmentMemoryPolicyEvidenceV3 } from './memory-policy-grounding-v3.js';
export {
  applyMemoryPolicyTransitionsV3,
  memoryPolicyRecordsV3,
  MEMORY_POLICY_RULE_VERSION_V3,
  reduceMemoryPolicyObservationsV3,
} from './memory-policy-v3.js';
export {
  appendEvidenceBatchV3,
  appendObservationEvaluationV3,
  applyShadowEvaluationV3,
  commitCanonicalTransitionsV3,
  createEngineAggregateV3,
  createEngineAggregateV3FromProjection,
  emptyCharacterProjectionV3,
  exportCharacterEngineBundleV3,
  invalidateEvidenceV3,
  importCharacterEngineBundleV3,
  migrateV2AggregateToV3,
  projectHealthTransitionsToV2Operations,
  projectInventoryTransitionsToV2Operations,
  projectQuestGoalTransitionsToV2Operations,
  projectSocialAffectTransitionsToV2Operations,
  projectSceneTransitionsToV2Operations,
  replayFromObservationsV3,
  validateEngineAggregateV3,
} from './observation-ledger-v3.js';
export type { LegacyProjectionContextV3 } from './observation-ledger-v3.js';
