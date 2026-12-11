import { describe, expect, it } from 'vitest';
import {
  CONTINUITY_QUOTE_MAX_LENGTH,
  CONTINUITY_VIOLATIONS_MAX,
  canonicalPointer,
  defaultContinuityExplanationKey,
  isContinuityViolationCode,
  normalizeContinuityExplanationKey,
  redactContinuityViolations,
  resolveCanonicalPointer,
  sanitizeContinuityViolations,
  withoutContinuityViolations,
  type ContinuityViolation,
} from './continuity.js';
import type { RuntimeState, StableId } from './index.js';

function state(): RuntimeState {
  return {
    schema_version: '1.1.0',
    character_id: 'mara_voss',
    revision: 7,
    last_processed_message_id: 'msg_0042',
    scene: {
      location_id: 'north_gate',
      time: '21:10',
      danger: 'calm',
      danger_cause: null,
      present_character_ids: ['mara_voss', 'user'],
    },
    relationship: {
      values: { trust: 50, respect: 50, attachment: 50, resentment: 0 },
      stage: 'strangers',
      flags: {},
    } as unknown as RuntimeState['relationship'],
    emotion: {
      primary: 'calm',
      secondary: null,
      intensity: 'low',
      cause: null,
      expires_after_turns: null,
    },
    behavior: {
      openness: 'moderate',
      initiative: 'moderate',
      approach: 'measured',
      outward_style: 'clipped',
      hidden_impulse: null,
    },
    goals: { immediate: null, interpersonal: null, long_term: null },
    working_state: {},
    arc: {},
    world: { flags: { 'gate/sealed': true } },
    inventory: [
      { item_id: 'rope_coil', name: 'моток троса', quantity: 1, condition: null },
    ],
    statuses: [],
    quests: [],
  };
}

const context = {
  state: state(),
  trustedMessageIds: ['msg_0041', 'msg_0042'] as StableId[],
  fallbackMessageId: 'msg_0042' as StableId,
};

function violation(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    code: 'MISSING_ITEM_USED',
    detected_by: 'evaluator',
    evidence_message_ids: ['msg_0042'],
    canonical_refs: ['/inventory'],
    confidence: 0.8,
    explanation_key: 'continuity.missing_item_used',
    ...overrides,
  };
}

describe('resolveCanonicalPointer (1.7 G1)', () => {
  it('resolves object and array paths that exist on head', () => {
    const head = state();
    expect(resolveCanonicalPointer(head, '/scene/location_id').value).toBe(
      'north_gate',
    );
    expect(resolveCanonicalPointer(head, '/inventory/0/item_id').value).toBe(
      'rope_coil',
    );
    expect(resolveCanonicalPointer(head, '').found).toBe(true);
  });

  it('reports missing paths instead of throwing', () => {
    const head = state();
    expect(resolveCanonicalPointer(head, '/inventory/7').found).toBe(false);
    expect(resolveCanonicalPointer(head, '/scene/nope').found).toBe(false);
    expect(resolveCanonicalPointer(head, 'scene/time').found).toBe(false);
    expect(resolveCanonicalPointer(head, '/inventory/first').found).toBe(false);
    expect(resolveCanonicalPointer(head, '/constructor/name').found).toBe(false);
  });

  it('round-trips escaped segments through canonicalPointer', () => {
    const head = state();
    const pointer = canonicalPointer('world', 'flags', 'gate/sealed');
    expect(pointer).toBe('/world/flags/gate~1sealed');
    expect(resolveCanonicalPointer(head, pointer).value).toBe(true);
  });
});

describe('normalizeContinuityExplanationKey (1.7 G1)', () => {
  it('keeps a known key that belongs to its own class', () => {
    expect(
      normalizeContinuityExplanationKey(
        'MISSING_ITEM_USED',
        'continuity.missing_item_used.destroyed',
      ),
    ).toBe('continuity.missing_item_used.destroyed');
  });

  it('falls back to the class key for foreign or invented keys', () => {
    expect(
      normalizeContinuityExplanationKey(
        'MISSING_ITEM_USED',
        'continuity.knowledge_leak',
      ),
    ).toBe('continuity.missing_item_used');
    expect(
      normalizeContinuityExplanationKey('KNOWLEDGE_LEAK', 'ui.settings.title'),
    ).toBe('continuity.knowledge_leak');
    expect(normalizeContinuityExplanationKey('CONFLICT_IGNORED', 42)).toBe(
      defaultContinuityExplanationKey('CONFLICT_IGNORED'),
    );
  });

  it('recognises only the fixed v1 code enum', () => {
    expect(isContinuityViolationCode('ABSENT_ACTOR_ACTS')).toBe(true);
    expect(isContinuityViolationCode('VIBES_OFF')).toBe(false);
  });
});

describe('sanitizeContinuityViolations (1.7 G1)', () => {
  it('accepts a well-formed violation and forces the evaluator detector', () => {
    const [result] = sanitizeContinuityViolations([violation({
      detected_by: 'deterministic',
    })], context);
    expect(result?.code).toBe('MISSING_ITEM_USED');
    expect(result?.detected_by).toBe('evaluator');
    expect(result?.confidence).toBe(0.8);
  });

  it('drops unknown codes without touching the rest of the list', () => {
    const result = sanitizeContinuityViolations(
      [violation({ code: 'MODEL_INVENTED_CODE' }), violation()],
      context,
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.code).toBe('MISSING_ITEM_USED');
  });

  it('drops violations whose canonical refs do not exist on head', () => {
    expect(
      sanitizeContinuityViolations(
        [violation({ canonical_refs: ['/inventory/9', '/nope'] })],
        context,
      ),
    ).toHaveLength(0);
  });

  it('keeps only the refs that resolve', () => {
    const [result] = sanitizeContinuityViolations(
      [violation({ canonical_refs: ['/nope', '/scene/location_id'] })],
      context,
    );
    expect(result?.canonical_refs).toEqual(['/scene/location_id']);
  });

  it('rebinds evidence outside the interaction window to the answer message', () => {
    const [result] = sanitizeContinuityViolations(
      [violation({ evidence_message_ids: ['msg_0001', 'msg_0041'] })],
      context,
    );
    expect(result?.evidence_message_ids).toEqual(['msg_0041']);

    const [fallback] = sanitizeContinuityViolations(
      [violation({ evidence_message_ids: ['msg_9999'] })],
      context,
    );
    expect(fallback?.evidence_message_ids).toEqual(['msg_0042']);
  });

  it('clamps confidence and drops non-numeric confidence', () => {
    expect(
      sanitizeContinuityViolations([violation({ confidence: 4 })], context)[0]
        ?.confidence,
    ).toBe(1);
    expect(
      sanitizeContinuityViolations([violation({ confidence: -1 })], context)[0]
        ?.confidence,
    ).toBe(0);
    expect(
      sanitizeContinuityViolations([violation({ confidence: 'high' })], context),
    ).toHaveLength(0);
  });

  it('truncates the quote to the UI budget', () => {
    const [result] = sanitizeContinuityViolations(
      [violation({ quote: `  ${'я'.repeat(400)}  ` })],
      context,
    );
    expect(result?.quote).toHaveLength(CONTINUITY_QUOTE_MAX_LENGTH);
  });

  it('deduplicates by code plus canonical refs and caps the list', () => {
    expect(
      sanitizeContinuityViolations([violation(), violation()], context),
    ).toHaveLength(1);
    const many = Array.from({ length: 20 }, (_, index) =>
      violation({ canonical_refs: [canonicalPointer('inventory', 0), `/scene/${index % 2 === 0 ? 'time' : 'danger'}`] }),
    );
    expect(
      sanitizeContinuityViolations(many, context).length,
    ).toBeLessThanOrEqual(CONTINUITY_VIOLATIONS_MAX);
  });

  it('returns an empty list for garbage instead of throwing', () => {
    expect(sanitizeContinuityViolations(undefined, context)).toEqual([]);
    expect(sanitizeContinuityViolations('nope', context)).toEqual([]);
    expect(
      sanitizeContinuityViolations([null, 7, [], { code: 1 }], context),
    ).toEqual([]);
  });
});

describe('continuity side-channel hygiene (1.7 G1)', () => {
  it('redacts chat quotes before anything is persisted', () => {
    const violations: ContinuityViolation[] = [
      {
        code: 'ABSENT_ACTOR_ACTS',
        detected_by: 'deterministic',
        evidence_message_ids: ['msg_0042'],
        canonical_refs: ['/scene/present_character_ids'],
        quote: 'PRIVATE CHAT TEXT',
        confidence: 1,
        explanation_key: 'continuity.absent_actor_acts',
      },
    ];
    const redacted = redactContinuityViolations(violations);
    expect(JSON.stringify(redacted)).not.toContain('PRIVATE CHAT TEXT');
    expect(redacted[0]?.canonical_refs).toEqual(['/scene/present_character_ids']);
    expect(violations[0]?.quote).toBe('PRIVATE CHAT TEXT');
  });

  it('strips the side-channel from a proposal and leaves others untouched', () => {
    const proposal = { proposal_id: 'p', continuity_violations: [] };
    expect(withoutContinuityViolations(proposal)).toEqual({ proposal_id: 'p' });
    const clean = { proposal_id: 'p' };
    expect(withoutContinuityViolations(clean)).toBe(clean);
    expect(withoutContinuityViolations(null)).toBeNull();
  });
});
