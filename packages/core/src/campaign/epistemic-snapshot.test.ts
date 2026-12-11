import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_SCHEMA_VERSION,
  type Campaign,
  type CampaignBranchAggregate,
  type CampaignRuntimeState,
  type CampaignScene,
  type CharacterBelief,
  type WorldFact,
} from '@character-state-engine/contracts';
import {
  buildEpistemicSnapshot,
  buildEpistemicTriggerEvents,
  deriveEpistemicReveals,
  deriveSceneSecrets,
} from './epistemic-snapshot.js';
import { renderCampaignPromptBlocks } from './prompt.js';

const fact = (
  fact_id: string,
  proposition: string,
): WorldFact => ({
  fact_id,
  proposition,
  subject_ids: [],
  confidence: 1,
  source_event_ids: [],
  source_refs: [],
  valid_from_revision: 1,
  invalidated_at_revision: null,
});

const belief = (
  belief_id: string,
  knower_id: string,
  fact_id: string | null,
  proposition: string,
  epistemic_status: CharacterBelief['epistemic_status'],
  invalidated_at_revision: number | null = null,
  valid_from_revision = 1,
): CharacterBelief => ({
  belief_id,
  knower_id,
  fact_id,
  proposition,
  epistemic_status,
  confidence: 1,
  source_event_ids: [],
  source_refs: [],
  valid_from_revision,
  invalidated_at_revision,
});

function state(
  revision = 4,
  beliefs: CharacterBelief[] = [
    belief(
      'belief_empty_vault',
      'mara',
      'fact_crown',
      'the western vault is empty',
      'false_belief',
    ),
    belief(
      'belief_guard_rumor',
      'mara',
      null,
      'the captain fled the city',
      'rumor',
    ),
    belief(
      'belief_foreign_secret',
      'boris',
      'fact_crown',
      'the crown rests in the western vault',
      'confirmed',
    ),
  ],
): CampaignRuntimeState {
  return {
    schema_version: CAMPAIGN_SCHEMA_VERSION,
    campaign_id: 'campaign_epistemic',
    branch_id: 'branch_main',
    revision,
    world: { flags: {}, locations: {} },
    objectives: {},
    items: {},
    facts: {
      fact_crown: fact(
        'fact_crown',
        'the crown rests in the western vault',
      ),
    },
    beliefs: Object.fromEntries(
      beliefs.map((entry) => [entry.belief_id, entry]),
    ),
    unresolved_threads: {},
    trackers: {},
    tracker_triggers: {},
    latest_handoff_id: null,
  };
}

describe('1.8 epistemic derived state', () => {
  it('EPIS-001 builds a stable actor-only divergence snapshot', () => {
    const snapshot = buildEpistemicSnapshot(state(), 'mara');
    expect(snapshot.map((entry) => entry.belief_id)).toEqual([
      'belief_empty_vault',
      'belief_guard_rumor',
    ]);
    expect(snapshot[0]?.canonical_proposition).toBe(
      'the crown rests in the western vault',
    );
    expect(JSON.stringify(snapshot)).not.toContain('belief_foreign_secret');
  });

  it('EPIS-002 derives a reveal only from invalidate + truthful replacement', () => {
    const before = state();
    const after = state(5, [
      belief(
        'belief_empty_vault',
        'mara',
        'fact_crown',
        'the western vault is empty',
        'false_belief',
        5,
      ),
      belief(
        'belief_truth',
        'mara',
        'fact_crown',
        'the crown rests in the western vault',
        'confirmed',
        null,
        5,
      ),
    ]);
    expect(deriveEpistemicReveals(before, after)).toMatchObject([
      {
        invalidated_belief_id: 'belief_empty_vault',
        replacement_belief_id: 'belief_truth',
        from: 'false_belief',
        to: 'confirmed',
        revision: 5,
      },
    ]);
    expect(
      deriveEpistemicReveals(
        before,
        state(5, [
          belief(
            'belief_empty_vault',
            'mara',
            'fact_crown',
            'the western vault is empty',
            'false_belief',
            5,
          ),
        ]),
      ),
    ).toEqual([]);
  });

  it('EPIS-003 recomputes the same scene secrets from the same head', () => {
    const first = deriveSceneSecrets(state(), ['mara', 'boris'], 'mara');
    const replay = deriveSceneSecrets(
      structuredClone(state()),
      ['boris', 'mara'],
      'mara',
    );
    expect(replay).toEqual(first);
    expect(first[0]).toMatchObject({
      fact_id: 'fact_crown',
      knows_actor_ids: ['boris'],
      does_not_know_actor_ids: ['mara'],
      focus_status: 'false_belief',
    });
  });

  it('EPIS-004 projects false belief sincerely and hides linked truth', () => {
    const runtime = state();
    const campaign = {
      campaign_id: runtime.campaign_id,
      title: 'Epistemic fixture',
    } as Campaign;
    const branch = {
      branch_id: runtime.branch_id,
      head: { state: runtime },
    } as CampaignBranchAggregate;
    const scene = {
      scene_id: 'scene_1',
      local_state: {
        location_id: 'palace',
        present_character_ids: ['mara', 'boris'],
        immediate_danger: null,
        scene_goal: null,
      },
    } as CampaignScene;
    const text = renderCampaignPromptBlocks(
      campaign,
      branch,
      scene,
      [],
      'mara',
    ).map((block) => block.text).join('\n');
    expect(text).toContain(
      'You are certain that the western vault is empty',
    );
    expect(text).toContain(
      'You heard that the captain fled the city, but have not verified it.',
    );
    expect(text).not.toContain('FALSE_BELIEF');
    expect(text).not.toContain('belief_foreign_secret');
    expect(text).not.toContain('fact.fact_crown');
  });

  it('EPIS-005 keeps the token-costly knowledge boundary opt-in', () => {
    const runtime = state();
    const campaign = { campaign_id: runtime.campaign_id } as Campaign;
    const branch = {
      branch_id: runtime.branch_id,
      head: { state: runtime },
    } as CampaignBranchAggregate;
    const without = renderCampaignPromptBlocks(
      campaign,
      branch,
      null,
      [],
      'mara',
    );
    const withBoundary = renderCampaignPromptBlocks(
      campaign,
      branch,
      null,
      [],
      'mara',
      '',
      { epistemicEmphasis: true },
    );
    expect(without.some((block) => block.id === 'knowledge_boundary')).toBe(
      false,
    );
    expect(withBoundary.find((block) => block.id === 'knowledge_boundary')
      ?.text).toContain('You do not know this');
  });

  it('EPIS-006 emits one deterministic transient tracker event per reveal', async () => {
    const reveals = [{
      knower_id: 'mara',
      fact_id: 'fact_crown',
      invalidated_belief_id: 'belief_empty_vault',
      replacement_belief_id: 'belief_truth',
      from: 'false_belief' as const,
      to: 'confirmed' as const,
      proposition: 'the crown rests in the western vault',
      revision: 5,
    }];
    const input = [
      reveals,
      {
        campaign_id: 'campaign_epistemic',
        branch_id: 'branch_main',
        scene_id: 'scene_1',
      },
      [{
        message_id: 'message_1',
        chat_binding_id: 'binding_1',
        swipe_id: null,
        content_hash: 'a'.repeat(64),
        chronological_index: 1,
        timestamp: null,
        role: 'character' as const,
      }],
      '2026-07-26T00:00:00.000Z',
    ] as const;
    const first = await buildEpistemicTriggerEvents(...input);
    const replay = await buildEpistemicTriggerEvents(...input);
    expect(replay).toEqual(first);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      event_type: 'knowledge_scope_changed',
      actor_id: 'mara',
      target_ids: ['fact_crown'],
      secrecy: 'secret',
    });
  });
});
