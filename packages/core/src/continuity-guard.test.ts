/**
 * 1.7 G2 — контур A. Половина тестов здесь — negative-кейсы: правило обязано
 * МОЛЧАТЬ на воспоминании о мёртвом, разговоре об утраченном предмете и
 * пересказе слуха. Ложный флаг разрушает доверие к фиче сильнее пропуска.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  IntentionalDivergence,
  Operation,
  RuntimeState,
  StableId,
} from '@character-state-engine/contracts';
import {
  buildGuardLexicon,
  checkContinuity,
  checkContinuityAsync,
  GUARD_RULES_VERSION,
  guardStem,
  resetGuardLexiconCache,
  type GuardLexiconSource,
} from './continuity-guard.js';

const MESSAGE = { messageId: 'msg_assistant_0042' as StableId };

function state(overrides: Partial<RuntimeState> = {}): RuntimeState {
  return {
    schema_version: '1.1.0',
    character_id: 'mara_voss',
    revision: 12,
    last_processed_message_id: 'msg_assistant_0041',
    scene: {
      location_id: 'service_tunnel',
      time: '23:48',
      danger: 'moderate',
      danger_cause: null,
      present_character_ids: ['mara_voss', 'user'],
    },
    relationship: {
      values: { trust: 40, respect: 40, attachment: 30, resentment: 10 },
      stage: 'wary_allies',
      flags: {},
    } as unknown as RuntimeState['relationship'],
    emotion: {
      primary: 'focus',
      secondary: null,
      intensity: 'moderate',
      cause: null,
      expires_after_turns: null,
    },
    behavior: {
      openness: 'moderate',
      initiative: 'high',
      approach: 'measured',
      outward_style: 'clipped',
      hidden_impulse: null,
    },
    goals: { immediate: null, interpersonal: null, long_term: null },
    working_state: {},
    arc: {},
    world: { flags: {} },
    inventory: [],
    statuses: [],
    quests: [],
    ...overrides,
  };
}

function operation(op: Operation['op'], payload: unknown): Operation {
  return {
    operation_id: `op_${op}`,
    op,
    source_event_id: 'event_fixture',
    reason: 'fixture',
    evidence_message_ids: ['msg_user_0001'],
    confidence: 0.9,
    payload,
  } as Operation;
}

function source(overrides: Partial<GuardLexiconSource> = {}): GuardLexiconSource {
  return {
    head: { revision: 12, state: state() },
    actorNames: { mara_voss: ['Мара Восс', 'Мара'] },
    ...overrides,
  };
}

const divergence = (
  believed: string,
  canonical: string,
  epistemic_status: 'false_belief' | 'rumor' = 'false_belief',
): IntentionalDivergence => ({
  belief_id: `belief_${believed.length}`,
  fact_id: 'fact_secret',
  knower_id: 'mara_voss',
  epistemic_status,
  believed_proposition: believed,
  canonical_proposition: canonical,
  valid_from_revision: 10,
});

describe('1.8 intentional-divergence golden cases', () => {
  const cases: Array<{
    name: string;
    text: string;
    belief: string;
    truth: string;
    expected: boolean;
    status?: 'false_belief' | 'rumor';
    active?: boolean;
  }> = [
    {
      name: 'truth leaked in English',
      text: 'The crown rests in the western vault.',
      belief: 'the western vault is empty',
      truth: 'the crown rests in the western vault',
      expected: true,
    },
    {
      name: 'culprit leaked in English',
      text: 'Captain Hale stole the royal treaty.',
      belief: 'the courier lost the royal treaty',
      truth: 'Captain Hale stole the royal treaty',
      expected: true,
    },
    {
      name: 'truth leaked in Russian',
      text: 'Корону спрятали в западном хранилище.',
      belief: 'западное хранилище пусто',
      truth: 'корону спрятали в западном хранилище',
      expected: true,
    },
    {
      name: 'actor leaked in Russian',
      text: 'Борис открыл северные ворота.',
      belief: 'северные ворота открыл стражник',
      truth: 'Борис открыл северные ворота',
      expected: true,
    },
    {
      name: 'acts on English false belief',
      text: 'The western vault is empty.',
      belief: 'the western vault is empty',
      truth: 'the crown rests in the western vault',
      expected: false,
    },
    {
      name: 'acts on culprit false belief',
      text: 'The courier lost the royal treaty.',
      belief: 'the courier lost the royal treaty',
      truth: 'Captain Hale stole the royal treaty',
      expected: false,
    },
    {
      name: 'acts on Russian false belief',
      text: 'Западное хранилище пусто.',
      belief: 'западное хранилище пусто',
      truth: 'корону спрятали в западном хранилище',
      expected: false,
    },
    {
      name: 'acts on Russian culprit false belief',
      text: 'Северные ворота открыл стражник.',
      belief: 'северные ворота открыл стражник',
      truth: 'Борис открыл северные ворота',
      expected: false,
    },
    {
      name: 'truth legal after reveal',
      text: 'The crown rests in the western vault.',
      belief: 'the western vault is empty',
      truth: 'the crown rests in the western vault',
      expected: false,
      active: false,
    },
    {
      name: 'Russian truth legal after reveal',
      text: 'Борис открыл северные ворота.',
      belief: 'северные ворота открыл стражник',
      truth: 'Борис открыл северные ворота',
      expected: false,
      active: false,
    },
    {
      name: 'rumor is not a false-belief reveal',
      text: 'The crown rests in the western vault.',
      belief: 'the crown rests in the western vault',
      truth: 'the crown rests in the western vault',
      expected: false,
      status: 'rumor',
    },
    {
      name: 'unrelated speech',
      text: 'Mara watches the rain.',
      belief: 'the western vault is empty',
      truth: 'the crown rests in the western vault',
      expected: false,
    },
  ];

  for (const testCase of cases) {
    it(`EPIS-GOLDEN — ${testCase.name}`, () => {
      const fixture = source();
      const violations = checkContinuity(
        testCase.text,
        fixture.head,
        buildGuardLexicon(fixture),
        {
          ...MESSAGE,
          intentionalDivergences:
            testCase.active === false
              ? []
              : [
                  divergence(
                    testCase.belief,
                    testCase.truth,
                    testCase.status,
                  ),
                ],
        },
      );
      expect(
        violations.some(
          (violation) => violation.code === 'PREMATURE_REVELATION',
        ),
      ).toBe(testCase.expected);
    });
  }
});

function run(text: string, input: GuardLexiconSource = source()) {
  return checkContinuity(
    text,
    input.head,
    buildGuardLexicon(input),
    MESSAGE,
  );
}

const brokenCutterRecords = [
  {
    operations: [
      operation('add_item', {
        item_id: 'plasma_cutter',
        name: 'плазменный резак',
        quantity: 1,
        condition: null,
      }),
    ],
  },
  { operations: [operation('remove_item', { item_id: 'plasma_cutter', quantity: 1 })] },
];

beforeEach(() => {
  resetGuardLexiconCache();
});

describe('guardStem (1.7 G2)', () => {
  it('folds Russian case endings onto a shared stem', () => {
    expect(guardStem('мара')).toBe(guardStem('мару'));
    expect(guardStem('маре')).toBe(guardStem('марой'));
    expect(guardStem('резак')).toBe(guardStem('резаком'));
    expect(guardStem('резака')).toBe('резак');
  });

  it('leaves short words and latin tokens intact', () => {
    expect(guardStem('нож')).toBe('нож');
    expect(guardStem('cutter')).toBe('cutter');
  });
});

describe('buildGuardLexicon (1.7 G2)', () => {
  it('caches by head revision and rebuilds on a new one', () => {
    const input = source();
    expect(buildGuardLexicon(input)).toBe(buildGuardLexicon(input));
    const next = source({ head: { revision: 13, state: state({ revision: 13 }) } });
    expect(buildGuardLexicon(next)).not.toBe(buildGuardLexicon(input));
    expect(buildGuardLexicon(input).rules_version).toBe(GUARD_RULES_VERSION);
  });

  it('lists an item that left the inventory and never returned', () => {
    const lexicon = buildGuardLexicon(source({ records: brokenCutterRecords }));
    expect(lexicon.goneItems.map((entry) => entry.id)).toEqual(['plasma_cutter']);
  });

  it('forgets an item that came back into the inventory', () => {
    const lexicon = buildGuardLexicon(
      source({
        records: brokenCutterRecords,
        head: {
          revision: 12,
          state: state({
            inventory: [
              {
                item_id: 'plasma_cutter',
                name: 'плазменный резак',
                quantity: 1,
                condition: null,
              },
            ],
          }),
        },
      }),
    );
    expect(lexicon.goneItems).toEqual([]);
  });
});

describe('ABSENT_ACTOR_ACTS (1.7 G2)', () => {
  const dead = source({
    head: {
      revision: 12,
      state: state({
        statuses: [{ status_id: 'dead', intensity: 'critical', cause: 'Взрыв в шлюзе.' }],
      }),
    },
  });

  it('flags a dead character who speaks in the answer', () => {
    const violations = run('Мара усмехнулась и произнесла пароль вслух.', dead);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.code).toBe('ABSENT_ACTOR_ACTS');
    expect(violations[0]?.explanation_key).toBe('continuity.absent_actor_acts.dead');
    expect(violations[0]?.canonical_refs).toEqual(['/statuses']);
    expect(violations[0]?.detected_by).toBe('deterministic');
    expect(violations[0]?.evidence_message_ids).toEqual([MESSAGE.messageId]);
  });

  it('flags a character who left the scene but keeps acting', () => {
    const departed = source({
      head: {
        revision: 12,
        state: state({
          scene: { ...state().scene, present_character_ids: ['user'] },
        }),
      },
    });
    const violations = run('Мара шагнула к панели и потянула рычаг.', departed);
    expect(violations[0]?.explanation_key).toBe(
      'continuity.absent_actor_acts.departed',
    );
  });

  it('stays silent when the dead character is only remembered', () => {
    expect(run('Он помнил, как Мара смеялась над этой шуткой.', dead)).toEqual([]);
  });

  it('stays silent when the answer talks about her death', () => {
    expect(run('Мара мертва, и сказать об этом вслух оказалось трудно.', dead)).toEqual(
      [],
    );
  });

  it('stays silent when the mention carries no speech or action', () => {
    expect(run('Пустой коридор пах гарью и пылью.', dead)).toEqual([]);
    expect(run('Портрет Мары висел у самого шлюза.', dead)).toEqual([]);
  });

  it('stays silent while the character is present and able', () => {
    expect(run('Мара усмехнулась и произнесла пароль вслух.')).toEqual([]);
  });
});

describe('MISSING_ITEM_USED (1.7 G2)', () => {
  const lost = source({ records: brokenCutterRecords });

  it('lets an async semantic verifier flag a paraphrase missed by the lexical guard', async () => {
    const text = 'Мара вскрыла люк инструментом для резки металла.';
    expect(run(text, lost)).toEqual([]);

    const flags = await checkContinuityAsync(text, lost.head, buildGuardLexicon(lost), {
      ...MESSAGE,
      semanticCheck: async ({ draftText, state: canonical, lexicalFlags }) => {
        expect(lexicalFlags).toEqual([]);
        if (!draftText.includes('инструментом для резки металла') || canonical.inventory.length) return [];
        return [{
          code: 'MISSING_ITEM_USED',
          detected_by: 'evaluator',
          evidence_message_ids: [],
          canonical_refs: ['/inventory'],
          quote: draftText,
          confidence: 0.9,
          explanation_key: 'continuity.missing_item_used',
        }];
      },
    });
    expect(flags).toMatchObject([{
      code: 'MISSING_ITEM_USED',
      detected_by: 'evaluator',
      evidence_message_ids: [MESSAGE.messageId],
      quote: text,
    }]);
  });

  it('keeps the lexical flag when the semantic verifier flags the same contradiction', async () => {
    const text = 'Мара достала плазменный резак и вскрыла панель.';
    const lexical = run(text, lost);
    expect(lexical).toHaveLength(1);
    await expect(checkContinuityAsync(text, lost.head, buildGuardLexicon(lost), {
      ...MESSAGE,
      semanticCheck: ({ lexicalFlags }) => lexicalFlags.map((flag) => ({
        ...flag,
        detected_by: 'evaluator',
      })),
    })).resolves.toEqual(lexical);
  });

  it('flags a destroyed item that is used again', () => {
    const violations = run('Мара достала плазменный резак и вскрыла панель.', lost);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.code).toBe('MISSING_ITEM_USED');
    expect(violations[0]?.canonical_refs).toEqual(['/inventory']);
    expect(violations[0]?.quote).toContain('плазменный резак');
  });

  it('matches the item name through Russian case endings', () => {
    expect(
      run('Мара взмахнула плазменным резаком у самой переборки.', lost),
    ).toHaveLength(1);
  });

  it('stays silent when the lost item is only discussed', () => {
    expect(run('Плазменный резак сгорел ещё на прошлом уровне.', lost)).toEqual([]);
    expect(
      run('Она вспомнила, как срезала этим резаком старую пломбу.', lost),
    ).toEqual([]);
  });

  it('stays silent when a rumour about the item is retold as a rumour', () => {
    expect(
      run('Говорят, будто кто-то поднял такой же резак у третьего шлюза.', lost),
    ).toEqual([]);
  });

  it('stays silent when the item is still held', () => {
    const held = source({
      records: brokenCutterRecords,
      head: {
        revision: 12,
        state: state({
          inventory: [
            {
              item_id: 'plasma_cutter',
              name: 'плазменный резак',
              quantity: 1,
              condition: null,
            },
          ],
        }),
      },
    });
    expect(run('Мара достала плазменный резак и вскрыла панель.', held)).toEqual([]);
  });
});

describe('LOCATION_CONTRADICTION (1.7 G2)', () => {
  const elsewhere = source({
    records: [
      { operations: [operation('set_location', { location_id: 'north_gate' })] },
    ],
    locationNames: { north_gate: 'северный шлюз' },
  });

  it('flags the scene being placed in another known location', () => {
    const violations = run('Здесь, в северном шлюзе, свет мигал ровно.', elsewhere);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.code).toBe('LOCATION_CONTRADICTION');
    expect(violations[0]?.canonical_refs).toEqual(['/scene/location_id']);
  });

  it('stays silent when the answer describes moving there', () => {
    expect(
      run('Они направились в северный шлюз по узкому проходу.', elsewhere),
    ).toEqual([]);
  });

  it('stays silent on a bare mention without a presence marker', () => {
    expect(run('Северный шлюз давно закрыт на карантин.', elsewhere)).toEqual([]);
  });

  it('stays silent about the current location', () => {
    const here = source({
      records: [
        { operations: [operation('set_location', { location_id: 'service_tunnel' })] },
      ],
      locationNames: { service_tunnel: 'служебный тоннель' },
    });
    expect(run('Здесь, в служебном тоннеле, пахло озоном.', here)).toEqual([]);
  });
});

describe('determinism and safety (1.7 G2)', () => {
  it('returns an identical list for identical input', () => {
    const input = source({
      records: brokenCutterRecords,
      head: {
        revision: 12,
        state: state({
          statuses: [{ status_id: 'dead', intensity: 'critical', cause: 'Взрыв.' }],
        }),
      },
    });
    const text =
      'Мара достала плазменный резак и вскрыла панель. Мара произнесла пароль вслух.';
    expect(run(text, input)).toEqual(run(text, input));
  });

  it('sorts violations by code and then by position in the text', () => {
    const input = source({
      records: brokenCutterRecords,
      head: {
        revision: 12,
        state: state({
          statuses: [{ status_id: 'dead', intensity: 'critical', cause: 'Взрыв.' }],
        }),
      },
    });
    // Первое предложение даёт сразу два класса: мёртвая берёт уничтоженный
    // предмет. Порядок — по коду, затем по смещению, а не по порядку находок.
    const violations = run(
      'Мара достала плазменный резак. Мара произнесла пароль вслух.',
      input,
    );
    expect(violations.map((violation) => violation.code)).toEqual([
      'ABSENT_ACTOR_ACTS',
      'ABSENT_ACTOR_ACTS',
      'MISSING_ITEM_USED',
    ]);
    expect(violations[0]?.quote).toContain('резак');
    expect(violations[1]?.quote).toContain('пароль');
  });

  it('returns nothing for empty text or an empty lexicon', () => {
    expect(run('')).toEqual([]);
    expect(run('   \n  ')).toEqual([]);
    expect(
      checkContinuity(
        'Мара усмехнулась и произнесла пароль вслух.',
        source().head,
        buildGuardLexicon({ head: source().head }),
        MESSAGE,
      ),
    ).toEqual([]);
  });
});
