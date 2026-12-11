import type { StableId } from './index.js';

export const NARRATIVE_DIGEST_VERSION = '1.0.0' as const;

export type NarrativeDigestStatus = 'fresh' | 'stale' | 'superseded';
export type NarrativeDigestLevel = 1 | 2 | 3;

/**
 * Disposable narrative context derived from chat messages.
 *
 * A digest is deliberately not canonical state and is never an evaluator
 * memory. Deleting every digest must only reduce prompt quality, never change
 * reducer or replay results.
 */
export interface NarrativeDigest {
  contract_version: typeof NARRATIVE_DIGEST_VERSION;
  digest_id: StableId;
  instance_id: StableId;
  chat_binding_id: StableId;
  status: NarrativeDigestStatus;
  level: NarrativeDigestLevel;
  actor_scope: 'all' | StableId[];
  covered_message_ids: StableId[];
  covered_digest_ids: StableId[];
  /** Derived source ordering hint; never a canonical message index. */
  chronological_index?: number;
  text: string;
  derived_from_revision: number;
  guard_flags: string[];
  token_estimate: number;
  superseded_by: StableId | null;
  edited_by_user: boolean;
  created_at: string;
  updated_at: string;
}

export interface NarrativeDigestStorageAdapter {
  loadNarrativeDigest(digestId: StableId): Promise<NarrativeDigest | null>;
  saveNarrativeDigest(digest: NarrativeDigest): Promise<void>;
  listNarrativeDigests(filter: {
    instance_id: StableId;
    statuses?: NarrativeDigestStatus[];
    levels?: NarrativeDigestLevel[];
  }): Promise<NarrativeDigest[]>;
  removeNarrativeDigest(digestId: StableId): Promise<void>;
}
