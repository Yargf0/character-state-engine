import type { JsonValue, StableId } from './index.js';

export const KNOWLEDGE_INTEROP_VERSION = '1.0.0' as const;

export type KnowledgeSourceType = 'reference_entries' | 'notes';
export type KnowledgeEntityKind = 'character' | 'place' | 'entity';

export interface KnowledgeActorScope {
  kind: 'global' | 'actors' | 'campaign';
  actor_ids: StableId[];
  campaign_id: StableId | null;
}

export interface EntityAliasRecord {
  entity_id: StableId;
  kind: KnowledgeEntityKind;
  canonical_name: string;
  aliases: string[];
  actor_scope: KnowledgeActorScope;
}

export interface EntityResolutionCandidate {
  entity_id: StableId;
  canonical_name: string;
  match: 'exact' | 'normalized' | 'morphological';
  confidence: number;
}

export interface EntityResolution {
  query: string;
  status: 'matched' | 'review' | 'unmatched';
  entity_id: StableId | null;
  candidates: EntityResolutionCandidate[];
  reason: 'unique_exact' | 'ambiguous_alias' | 'fuzzy_match' | 'no_match';
}

export interface StagedKnowledgeEntry {
  staging_version: typeof KNOWLEDGE_INTEROP_VERSION;
  staging_id: StableId;
  source_type: KnowledgeSourceType;
  source_id: string;
  source_hash: string;
  content_hash: string;
  title: string;
  content: string;
  actor_scope: KnowledgeActorScope;
  confidence: number;
  provenance: {
    imported_at: string;
    file_name: string | null;
    field_path: string;
    untrusted: true;
  };
  resolved_entities: EntityResolution[];
}

export type KnowledgeDiffStatus = 'new' | 'changed' | 'unchanged' | 'conflict';

export interface KnowledgeImportDiff {
  entry: StagedKnowledgeEntry;
  status: KnowledgeDiffStatus;
  previous_entry_id: StableId | null;
  reason: string;
}

export interface KnowledgeImportBatch {
  staging_version: typeof KNOWLEDGE_INTEROP_VERSION;
  batch_id: StableId;
  source_type: KnowledgeSourceType;
  source_hash: string;
  created_at: string;
  entries: StagedKnowledgeEntry[];
  diff: KnowledgeImportDiff[];
  status: 'preview' | 'applied' | 'rolled_back';
}

/** Separate author-owned layer. It is intentionally not part of EngineAggregate. */
export interface AcceptedKnowledgeLayer {
  layer_version: typeof KNOWLEDGE_INTEROP_VERSION;
  entries: StagedKnowledgeEntry[];
  arcs: NarrativeArc[];
  audit: KnowledgeInteropAudit[];
}

export interface KnowledgeInteropAudit {
  audit_id: StableId;
  action: 'import_applied' | 'import_rolled_back' | 'arc_created' | 'arc_updated';
  batch_id: StableId | null;
  entry_ids: StableId[];
  timestamp: string;
  details: Record<string, JsonValue>;
}

export interface NarrativeArc {
  arc_id: StableId;
  title: string;
  note: string;
  status: 'idea' | 'active' | 'resolved' | 'abandoned';
  source_entry_ids: StableId[];
  author_confirmed: true;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeMaintenanceSuggestion {
  suggestion_id: StableId;
  kind: 'duplicate' | 'stale' | 'possible_contradiction';
  entry_ids: StableId[];
  reason: string;
  confidence: number;
  disposition: 'proposal_only';
}
