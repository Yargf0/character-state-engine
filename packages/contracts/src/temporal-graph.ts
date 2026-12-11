import type { StableId } from './index.js';

export const TEMPORAL_GRAPH_VERSION = '1.1.0' as const;

export interface TemporalGraphScope {
  actor_ids: StableId[];
  campaign_id: StableId | null;
  branch_id: StableId | null;
}

export interface TemporalGraphNode {
  node_id: StableId;
  kind: 'actor' | 'event' | 'entity' | 'revision' | 'memory';
  label: string;
  scope: TemporalGraphScope;
  provenance_ids: StableId[];
}

export interface TemporalGraphEdge {
  edge_id: StableId;
  from_node_id: StableId;
  to_node_id: StableId;
  relation: string;
  valid_from_revision: number;
  valid_to_revision: number | null;
  scope: TemporalGraphScope;
  provenance_ids: StableId[];
}

export interface TemporalGraphReadModel {
  graph_version: typeof TEMPORAL_GRAPH_VERSION;
  source_head_hash: string;
  graph_hash: string;
  nodes: TemporalGraphNode[];
  edges: TemporalGraphEdge[];
}

export interface TemporalGraphQuery {
  seed_node_ids: StableId[];
  max_hops: number;
  at_revision: number | null;
  scope: TemporalGraphScope;
}

export interface TemporalGraphResult {
  node_ids: StableId[];
  edge_ids: StableId[];
  provenance_ids: StableId[];
}

export interface TemporalGraphBenchmarkResult {
  baseline_recall: number;
  graph_recall: number;
  baseline_false_positives: number;
  graph_false_positives: number;
  gain: number;
  passed: boolean;
}
