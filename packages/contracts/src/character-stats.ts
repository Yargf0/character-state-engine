import type { StableId } from './index.js';

/**
 * 1.6.4 (WI-B2) — user-defined character stats (mana / reputation / corruption).
 *
 * Stats live in a SEPARATE layer from canonical state: they never appear inside
 * RuntimeState (relationship/emotion/…), so the canonical schema_version is
 * unchanged and canonical invariants are untouched. Two modes:
 *
 *  - `manual` — the user is the only writer (via UI); values persist with an
 *    audit ledger. The evaluator never reads or writes them.
 *  - `derived` — read-only, computed by a deterministic formula over a
 *    WHITELISTED set of canonical fields. No arbitrary expressions: only the
 *    safe, serializable primitives below. Recomputed from the head on every
 *    read, so replay reproduces the value exactly.
 */
export const CHARACTER_STATS_CONTRACT_VERSION = '1.0.0' as const;

export type StatType = 'numeric' | 'enum' | 'bool' | 'text';
export type StatMode = 'manual' | 'derived';
export type StatValue = number | string | boolean;

/** Whitelisted numeric canonical fields a derived formula may read. */
export type StatCanonicalField =
  | 'relationship.trust'
  | 'relationship.respect'
  | 'relationship.attachment'
  | 'relationship.resentment'
  | 'emotion.intensity'
  | 'revision';

/** Whitelisted canonical collections a derived `count` may size. */
export type StatCanonicalCollection =
  | 'memories'
  | 'inventory'
  | 'statuses'
  | 'quests';

export type DerivedStatFormula =
  | {
      op: 'linear_map';
      field: StatCanonicalField;
      in_min: number;
      in_max: number;
      out_min: number;
      out_max: number;
    }
  | {
      op: 'threshold_enum';
      field: StatCanonicalField;
      /** Ascending `at` cut-points; the label applies at or above `at`. */
      thresholds: Array<{ at: number; label: string }>;
      default_label: string;
    }
  | { op: 'count'; collection: StatCanonicalCollection };

export interface StatDefinition {
  stat_id: StableId;
  name: string;
  type: StatType;
  mode: StatMode;
  /** Present for numeric stats (bounds + UI step). */
  numeric?: { min: number; max: number; step: number };
  /** Present for enum stats. */
  enum_options?: string[];
  /** Present iff mode === 'derived'. */
  formula?: DerivedStatFormula;
  /** When true the stat is projected into the prompt as an NL line. */
  show_in_prompt: boolean;
  prompt_label?: string;
  created_at: string;
}

export interface StatLedgerEntry {
  entry_id: StableId;
  stat_id: StableId;
  previous: StatValue | null;
  next: StatValue;
  reason: string;
  revision: number;
  recorded_at: string;
}

export interface CharacterStatsSheet {
  contract_version: typeof CHARACTER_STATS_CONTRACT_VERSION;
  instance_id: StableId;
  definitions: StatDefinition[];
  /** Source of truth for manual stats only; derived values are never stored. */
  manual_values: Record<StableId, StatValue>;
  ledger: StatLedgerEntry[];
  updated_at: string;
}

/** Localized-at-UI validation error codes. */
export type StatValidationCode =
  | 'STAT_NAME_REQUIRED'
  | 'STAT_NUMERIC_BOUNDS_INVALID'
  | 'STAT_ENUM_OPTIONS_REQUIRED'
  | 'STAT_DERIVED_FORMULA_REQUIRED'
  | 'STAT_DERIVED_FIELD_UNKNOWN'
  | 'STAT_THRESHOLDS_INVALID'
  | 'STAT_MANUAL_ON_DERIVED'
  | 'STAT_VALUE_OUT_OF_RANGE'
  | 'STAT_DUPLICATE_ID';

export type StatValidationResult =
  | { ok: true }
  | { ok: false; code: StatValidationCode };

export type StatPresetKind = 'mana' | 'reputation' | 'corruption';
