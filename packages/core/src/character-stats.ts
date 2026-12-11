// 1.6.4 (WI-B2) — deterministic character-stats engine.
//
// Pure, canonical-safe functions over a CharacterStatsSheet. Manual stats are
// user-owned (with an audit ledger); derived stats are recomputed from the head
// via a small set of safe primitives, so a from-scratch replay reproduces them
// exactly. Nothing here mutates canonical state, and the evaluator never calls
// it — the LLM neither reads nor writes stats.
import {
  CHARACTER_STATS_CONTRACT_VERSION,
  type CharacterStatsSheet,
  type DerivedStatFormula,
  type EngineAggregate,
  type StatCanonicalCollection,
  type StatCanonicalField,
  type StatDefinition,
  type StatLedgerEntry,
  type StatPresetKind,
  type StatValidationCode,
  type StatValidationResult,
  type StatValue,
  type StableId,
} from '@character-state-engine/contracts';
import { stableId } from './utils.js';

/** Result of a sheet mutation: the next sheet, or a localizable failure code. */
export type StatMutationResult =
  | { ok: true; sheet: CharacterStatsSheet }
  | { ok: false; code: StatValidationCode };

const EMOTION_INTENSITY: Record<string, number> = {
  none: 0,
  low: 1,
  moderate: 2,
  high: 3,
  overwhelming: 4,
};

const DERIVED_FIELDS: ReadonlySet<StatCanonicalField> = new Set([
  'relationship.trust',
  'relationship.respect',
  'relationship.attachment',
  'relationship.resentment',
  'emotion.intensity',
  'revision',
]);

export function emptyStatsSheet(
  instanceId: StableId,
  now = () => new Date().toISOString(),
): CharacterStatsSheet {
  return {
    contract_version: CHARACTER_STATS_CONTRACT_VERSION,
    instance_id: instanceId,
    definitions: [],
    manual_values: {},
    ledger: [],
    updated_at: now(),
  };
}

/** Read a whitelisted numeric canonical field from the head. */
function readCanonicalField(
  field: StatCanonicalField,
  aggregate: EngineAggregate,
): number {
  const state = aggregate.head.state;
  const midpoint = (key: 'trust' | 'respect' | 'attachment' | 'resentment') => {
    const value = state.relationship.dimensions[key];
    return value.state === 'known' && value.min !== null && value.max !== null
      ? (value.min + value.max) / 2
      : 0;
  };
  switch (field) {
    case 'relationship.trust':
      return midpoint('trust');
    case 'relationship.respect':
      return midpoint('respect');
    case 'relationship.attachment':
      return midpoint('attachment');
    case 'relationship.resentment':
      return midpoint('resentment');
    case 'emotion.intensity':
      return EMOTION_INTENSITY[state.emotion.intensity] ?? 0;
    case 'revision':
      return aggregate.head.revision;
    default:
      return 0;
  }
}

function readCanonicalCollectionSize(
  collection: StatCanonicalCollection,
  aggregate: EngineAggregate,
): number {
  const state = aggregate.head.state;
  switch (collection) {
    case 'memories':
      return Object.keys(aggregate.head.memories).length;
    case 'inventory':
      return state.inventory.length;
    case 'statuses':
      return state.statuses.length;
    case 'quests':
      return state.quests.length;
    default:
      return 0;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Deterministic evaluation of a derived formula against the head. */
export function computeDerivedValue(
  formula: DerivedStatFormula,
  aggregate: EngineAggregate,
): StatValue {
  if (formula.op === 'count') {
    return readCanonicalCollectionSize(formula.collection, aggregate);
  }
  const input = readCanonicalField(formula.field, aggregate);
  if (formula.op === 'linear_map') {
    const { in_min, in_max, out_min, out_max } = formula;
    if (in_max === in_min) return out_min;
    const t = (input - in_min) / (in_max - in_min);
    const mapped = out_min + t * (out_max - out_min);
    const lo = Math.min(out_min, out_max);
    const hi = Math.max(out_min, out_max);
    return Math.round(clamp(mapped, lo, hi) * 1000) / 1000;
  }
  // threshold_enum: highest `at` at or below input wins.
  let label = formula.default_label;
  for (const threshold of [...formula.thresholds].sort((a, b) => a.at - b.at)) {
    if (input >= threshold.at) label = threshold.label;
  }
  return label;
}

/** Validate a definition's shape. Returns a localizable error code on failure. */
export function validateStatDefinition(def: StatDefinition): StatValidationResult {
  if (!def.name || !def.name.trim()) return { ok: false, code: 'STAT_NAME_REQUIRED' };
  if (def.type === 'numeric') {
    const n = def.numeric;
    if (!n || !Number.isFinite(n.min) || !Number.isFinite(n.max) || n.max <= n.min || n.step <= 0) {
      return { ok: false, code: 'STAT_NUMERIC_BOUNDS_INVALID' };
    }
  }
  if (def.type === 'enum' && (!def.enum_options || def.enum_options.length < 2)) {
    return { ok: false, code: 'STAT_ENUM_OPTIONS_REQUIRED' };
  }
  if (def.mode === 'derived') {
    if (!def.formula) return { ok: false, code: 'STAT_DERIVED_FORMULA_REQUIRED' };
    if (def.formula.op !== 'count' && !DERIVED_FIELDS.has(def.formula.field)) {
      return { ok: false, code: 'STAT_DERIVED_FIELD_UNKNOWN' };
    }
    if (def.formula.op === 'threshold_enum' && def.formula.thresholds.length === 0) {
      return { ok: false, code: 'STAT_THRESHOLDS_INVALID' };
    }
  }
  return { ok: true };
}

/** Coerce/validate a manual value against its definition. */
function validateManualValue(def: StatDefinition, value: StatValue): StatValidationResult {
  if (def.mode === 'derived') return { ok: false, code: 'STAT_MANUAL_ON_DERIVED' };
  if (def.type === 'numeric') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, code: 'STAT_VALUE_OUT_OF_RANGE' };
    }
    const n = def.numeric!;
    if (value < n.min || value > n.max) return { ok: false, code: 'STAT_VALUE_OUT_OF_RANGE' };
  }
  if (def.type === 'enum') {
    if (typeof value !== 'string' || !def.enum_options!.includes(value)) {
      return { ok: false, code: 'STAT_VALUE_OUT_OF_RANGE' };
    }
  }
  if (def.type === 'bool' && typeof value !== 'boolean') {
    return { ok: false, code: 'STAT_VALUE_OUT_OF_RANGE' };
  }
  if (def.type === 'text' && typeof value !== 'string') {
    return { ok: false, code: 'STAT_VALUE_OUT_OF_RANGE' };
  }
  return { ok: true };
}

/** Add a validated definition; rejects duplicate ids and invalid templates. */
export function addStatDefinition(
  sheet: CharacterStatsSheet,
  def: StatDefinition,
  now = () => new Date().toISOString(),
): StatMutationResult {
  if (sheet.definitions.some((existing) => existing.stat_id === def.stat_id)) {
    return { ok: false, code: 'STAT_DUPLICATE_ID' };
  }
  const validation = validateStatDefinition(def);
  if (!validation.ok) return validation;
  return {
    ok: true,
    sheet: {
      ...sheet,
      definitions: [...sheet.definitions, def],
      updated_at: now(),
    },
  };
}

export function removeStatDefinition(
  sheet: CharacterStatsSheet,
  statId: StableId,
  now = () => new Date().toISOString(),
): CharacterStatsSheet {
  const { [statId]: _removed, ...manual } = sheet.manual_values;
  return {
    ...sheet,
    definitions: sheet.definitions.filter((def) => def.stat_id !== statId),
    manual_values: manual,
    updated_at: now(),
  };
}

/** Set a manual stat value, validated, with an audit ledger entry. */
export function setManualStat(
  sheet: CharacterStatsSheet,
  statId: StableId,
  value: StatValue,
  meta: { reason: string; revision: number },
  now = () => new Date().toISOString(),
): StatMutationResult {
  const def = sheet.definitions.find((entry) => entry.stat_id === statId);
  if (!def) return { ok: false, code: 'STAT_DUPLICATE_ID' };
  const validation = validateManualValue(def, value);
  if (!validation.ok) return validation;
  const previous = sheet.manual_values[statId] ?? null;
  const entry: StatLedgerEntry = {
    entry_id: stableId('stat_ledger', `${statId}:${meta.revision}:${JSON.stringify(value)}`),
    stat_id: statId,
    previous,
    next: value,
    reason: meta.reason,
    revision: meta.revision,
    recorded_at: now(),
  };
  return {
    ok: true,
    sheet: {
      ...sheet,
      manual_values: { ...sheet.manual_values, [statId]: value },
      ledger: [...sheet.ledger.slice(-199), entry],
      updated_at: now(),
    },
  };
}

/** Current value of one stat: stored (manual) or computed (derived). */
export function readStat(
  sheet: CharacterStatsSheet,
  def: StatDefinition,
  aggregate: EngineAggregate,
): StatValue | null {
  if (def.mode === 'derived' && def.formula) {
    return computeDerivedValue(def.formula, aggregate);
  }
  return sheet.manual_values[def.stat_id] ?? null;
}

export interface ResolvedStat {
  def: StatDefinition;
  value: StatValue | null;
}

/** All stats with their current values, in definition order. */
export function resolveStats(
  sheet: CharacterStatsSheet,
  aggregate: EngineAggregate,
): ResolvedStat[] {
  return sheet.definitions.map((def) => ({ def, value: readStat(sheet, def, aggregate) }));
}

/** NL prompt lines for stats the user flagged to show; empty otherwise. */
export function projectStatsToPrompt(
  sheet: CharacterStatsSheet,
  aggregate: EngineAggregate,
): string[] {
  return resolveStats(sheet, aggregate)
    .filter(({ def, value }) => def.show_in_prompt && value !== null)
    .map(({ def, value }) => `${def.prompt_label?.trim() || def.name}: ${value}`);
}

/** Two-click presets. Reputation is derived from canonical trust. */
export function statPreset(
  kind: StatPresetKind,
  now = () => new Date().toISOString(),
): StatDefinition {
  const created_at = now();
  const base = { show_in_prompt: false, created_at } as const;
  switch (kind) {
    case 'mana':
      return {
        ...base,
        stat_id: stableId('stat', `mana:${created_at}`),
        name: 'Мана',
        type: 'numeric',
        mode: 'manual',
        numeric: { min: 0, max: 100, step: 1 },
      };
    case 'corruption':
      return {
        ...base,
        stat_id: stableId('stat', `corruption:${created_at}`),
        name: 'Коррупция',
        type: 'numeric',
        mode: 'manual',
        numeric: { min: 0, max: 100, step: 1 },
      };
    case 'reputation':
      return {
        ...base,
        stat_id: stableId('stat', `reputation:${created_at}`),
        name: 'Репутация',
        type: 'numeric',
        mode: 'derived',
        numeric: { min: 0, max: 100, step: 1 },
        formula: {
          op: 'linear_map',
          field: 'relationship.trust',
          in_min: 0,
          in_max: 100,
          out_min: 0,
          out_max: 100,
        },
      };
    default:
      throw new Error('STAT_PRESET_UNKNOWN');
  }
}
