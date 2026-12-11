import type { StableId } from './index.js';

export const RELATIONSHIP_SELF_REPORT_VERSION = '1.0.0' as const;

export type RelationshipSelfReportLabel =
  | 'unknown'
  | 'stranger'
  | 'acquaintance'
  | 'ally'
  | 'friend'
  | 'romantic_interest'
  | 'romantic_partner'
  | 'committed_partner'
  | 'adversary'
  | 'custom';

export type RelationshipSelfReportFuture =
  | 'unknown'
  | 'distance'
  | 'contact'
  | 'friendship'
  | 'romance'
  | 'partnership'
  | 'commitment'
  | 'control'
  | 'conflict';

export interface RelationshipSelfReportSignals {
  romantic_feelings: boolean | null;
  sexual_attraction: boolean | null;
  desire_for_partnership: boolean | null;
  commitment_intent: boolean | null;
  fear_of_loss: boolean | null;
  shared_vulnerability: boolean | null;
  trust_claimed: boolean | null;
  respect_claimed: boolean | null;
  resentment_claimed: boolean | null;
  mutuality_believed: boolean | null;
  deception_possible: boolean | null;
  ambivalence: boolean | null;
}

/** Parsed, redacted self-report. Raw provider input/output is never persisted. */
export interface RelationshipSelfReportDraft {
  contract_version: typeof RELATIONSHIP_SELF_REPORT_VERSION;
  self_report_id: StableId;
  draft_id: StableId;
  chat_binding_id: StableId;
  character_instance_id: StableId;
  base_revision: number;
  created_at: string;
  source_snapshot_hash: string;
  source_message_ids: StableId[];
  perceived_relationship_label: RelationshipSelfReportLabel;
  signals: RelationshipSelfReportSignals;
  desired_future: RelationshipSelfReportFuture;
  summary: string;
  confidence: number;
  warning_codes: string[];
  response_hash: string;
  parser_version: string;
}

export type ParsedRelationshipSelfReport = Pick<
  RelationshipSelfReportDraft,
  | 'perceived_relationship_label'
  | 'signals'
  | 'desired_future'
  | 'summary'
  | 'confidence'
  | 'source_message_ids'
  | 'warning_codes'
  | 'response_hash'
  | 'parser_version'
>;
