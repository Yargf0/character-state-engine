import { describe, expect, it } from 'vitest';
import type { EngineAggregate, StatDefinition, StableId } from '@character-state-engine/contracts';
import {
  addStatDefinition,
  computeDerivedValue,
  emptyStatsSheet,
  projectStatsToPrompt,
  readStat,
  removeStatDefinition,
  setManualStat,
  statPreset,
  validateStatDefinition,
} from './character-stats.js';
import {
  createUnknownRelationship,
  relationshipValueFromNumber,
} from './relationship-model-v2.js';

const now = () => '2026-07-24T00:00:00.000Z';

function aggregate(overrides: {
  trust?: number;
  intensity?: EngineAggregate['head']['state']['emotion']['intensity'];
  revision?: number;
  inventory?: number;
} = {}): EngineAggregate {
  const relationship = createUnknownRelationship();
  relationship.dimensions.trust = relationshipValueFromNumber(overrides.trust ?? 60);
  const state = {
    schema_version: '2.0.0',
    character_id: 'hero' as StableId,
    revision: overrides.revision ?? 12,
    last_processed_message_id: null,
    scene: { location_id: 'x' as StableId, time: 't', danger: 'low', danger_cause: null, present_character_ids: [] },
    relationship,
    emotion: { primary: 'calm', secondary: null, intensity: overrides.intensity ?? 'moderate', cause: null, expires_after_turns: null },
    behavior: { openness: 'moderate', initiative: 'moderate', approach: 'x', outward_style: 'y', hidden_impulse: null },
    goals: { immediate: null, interpersonal: null, long_term: null },
    working_state: {},
    arc: {},
    world: { flags: {} },
    inventory: Array.from({ length: overrides.inventory ?? 2 }, (_, i) => ({
      item_id: `it_${i}` as StableId, name: `item ${i}`, quantity: 1, condition: null,
    })),
    statuses: [],
    quests: [],
  } as unknown as EngineAggregate['head']['state'];
  return {
    instance_id: 'hero' as StableId,
    character_core: { character_id: 'hero' } as EngineAggregate['character_core'],
    head: {
      checkpoint_id: 'cp' as StableId,
      instance_id: 'hero' as StableId,
      revision: overrides.revision ?? 12,
      state,
      memories: {},
      state_hash: 'h',
      created_at: now(),
    },
    checkpoints: [],
    records: [],
    pending: [],
    processed_message_ids: [],
    divergent_since_message_id: null,
  };
}

describe('character stats (1.6.4)', () => {
  it('STATS-001 derived value is deterministic and reproduces on replay', () => {
    // linear_map trust 0..100 → 0..100 mana-like, then a fresh aggregate rebuild.
    const formula = { op: 'linear_map', field: 'relationship.trust', in_min: 0, in_max: 100, out_min: 0, out_max: 50 } as const;
    const first = computeDerivedValue(formula, aggregate({ trust: 80 }));
    const replay = computeDerivedValue(formula, aggregate({ trust: 80 }));
    expect(first).toBe(40);
    expect(replay).toBe(first);
    // threshold_enum over emotion intensity ordinal.
    const enumFormula = {
      op: 'threshold_enum', field: 'emotion.intensity',
      thresholds: [{ at: 0, label: 'calm' }, { at: 2, label: 'tense' }, { at: 4, label: 'breaking' }],
      default_label: 'calm',
    } as const;
    expect(computeDerivedValue(enumFormula, aggregate({ intensity: 'overwhelming' }))).toBe('breaking');
    expect(computeDerivedValue(enumFormula, aggregate({ intensity: 'low' }))).toBe('calm');
    // count is the collection size at head.
    expect(computeDerivedValue({ op: 'count', collection: 'inventory' }, aggregate({ inventory: 3 }))).toBe(3);
  });

  it('STATS-002 manual value validates, records a ledger entry, and survives reload', () => {
    const mana: StatDefinition = {
      stat_id: 'stat_mana' as StableId, name: 'Mana', type: 'numeric', mode: 'manual',
      numeric: { min: 0, max: 100, step: 1 }, show_in_prompt: false, created_at: now(),
    };
    const added = addStatDefinition(emptyStatsSheet('hero' as StableId, now), mana, now);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const set = setManualStat(added.sheet, 'stat_mana' as StableId, 42, { reason: 'spent', revision: 5 }, now);
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    expect(set.sheet.manual_values['stat_mana']).toBe(42);
    expect(set.sheet.ledger).toHaveLength(1);
    expect(set.sheet.ledger[0]).toMatchObject({ previous: null, next: 42, reason: 'spent' });
    // "Reload": re-read the persisted sheet — the value is stored, not derived.
    expect(readStat(set.sheet, mana, aggregate())).toBe(42);
    // Out-of-range is rejected.
    const bad = setManualStat(set.sheet, 'stat_mana' as StableId, 999, { reason: 'x', revision: 6 }, now);
    expect(bad.ok).toBe(false);
  });

  it('STATS-003 rejects invalid templates with a localizable code', () => {
    expect(validateStatDefinition({ stat_id: 's' as StableId, name: '', type: 'text', mode: 'manual', show_in_prompt: false, created_at: now() }))
      .toEqual({ ok: false, code: 'STAT_NAME_REQUIRED' });
    expect(validateStatDefinition({ stat_id: 's' as StableId, name: 'x', type: 'numeric', mode: 'manual', numeric: { min: 10, max: 5, step: 1 }, show_in_prompt: false, created_at: now() }))
      .toEqual({ ok: false, code: 'STAT_NUMERIC_BOUNDS_INVALID' });
    expect(validateStatDefinition({ stat_id: 's' as StableId, name: 'x', type: 'numeric', mode: 'derived', numeric: { min: 0, max: 1, step: 1 }, show_in_prompt: false, created_at: now() }))
      .toEqual({ ok: false, code: 'STAT_DERIVED_FORMULA_REQUIRED' });
  });

  it('STATS-004 projects only prompt-flagged stats and honours presets', () => {
    let sheet = emptyStatsSheet('hero' as StableId, now);
    const reputation = { ...statPreset('reputation', now), show_in_prompt: true, prompt_label: 'Reputation' };
    const mana = statPreset('mana', now);
    const a1 = addStatDefinition(sheet, reputation, now);
    expect(a1.ok).toBe(true);
    if (!a1.ok) return;
    const a2 = addStatDefinition(a1.sheet, mana, now);
    expect(a2.ok).toBe(true);
    if (!a2.ok) return;
    sheet = a2.sheet;
    // reputation is derived from trust=60 → 60; mana is manual, not shown.
    expect(projectStatsToPrompt(sheet, aggregate({ trust: 60 }))).toEqual(['Reputation: 60']);
    // removing a stat drops its manual value too.
    const pruned = removeStatDefinition(sheet, reputation.stat_id, now);
    expect(pruned.definitions).toHaveLength(1);
  });
});
