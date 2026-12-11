import type {
  CampaignRuntimeState,
  CharacterBelief,
  IntentionalDivergence,
  MessageSourceRef,
  ObservedEvent,
  StableId,
} from '@character-state-engine/contracts';
import { sha256, stableId } from '../utils.js';

export interface EpistemicRevealTransition {
  knower_id: StableId;
  fact_id: StableId;
  invalidated_belief_id: StableId;
  replacement_belief_id: StableId;
  from: 'false_belief';
  to: 'confirmed' | 'partial';
  proposition: string;
  revision: number;
}

export interface DerivedSceneSecret {
  fact_id: StableId;
  proposition: string;
  knows_actor_ids: StableId[];
  does_not_know_actor_ids: StableId[];
  focus_status:
    | CharacterBelief['epistemic_status']
    | 'unaware';
}

export async function buildEpistemicTriggerEvents(
  reveals: readonly EpistemicRevealTransition[],
  scope: {
    campaign_id: StableId;
    branch_id: StableId;
    scene_id: StableId;
  },
  sourceRefs: readonly MessageSourceRef[],
  createdAt: string,
): Promise<ObservedEvent[]> {
  return Promise.all(
    reveals.map(async (reveal) => {
      const identity = {
        ...scope,
        revision: reveal.revision,
        knower_id: reveal.knower_id,
        fact_id: reveal.fact_id,
        from: reveal.from,
        to: reveal.to,
      };
      return {
        ledger_version: '1.0.0',
        event_id: stableId(
          'event_knowledge_scope_changed',
          JSON.stringify(identity),
        ),
        identity_key: await sha256(identity),
        event_type: 'knowledge_scope_changed',
        summary: `Knowledge changed from ${reveal.from} to ${reveal.to}.`,
        scope: {
          ...scope,
          character_instance_ids: [],
        },
        actor_id: reveal.knower_id,
        target_ids: [reveal.fact_id],
        participant_ids: [reveal.knower_id],
        witness_ids: [reveal.knower_id],
        absent_character_ids: [],
        secrecy: 'secret',
        source_refs: [...sourceRefs],
        confidence: 1,
        created_at: createdAt,
      } satisfies ObservedEvent;
    }),
  );
}

const active = (belief: CharacterBelief): boolean =>
  belief.invalidated_at_revision === null;

/**
 * Pure campaign → guard adapter. RuntimeState remains deliberately absent from
 * this module: campaign truth and character knowledge stay separate.
 */
export function buildEpistemicSnapshot(
  state: CampaignRuntimeState,
  actorId: StableId,
): IntentionalDivergence[] {
  return Object.values(state.beliefs)
    .filter(
      (belief) =>
        belief.knower_id === actorId &&
        active(belief) &&
        (belief.epistemic_status === 'false_belief' ||
          belief.epistemic_status === 'rumor'),
    )
    .map((belief) => ({
      belief_id: belief.belief_id,
      fact_id: belief.fact_id,
      knower_id: belief.knower_id,
      epistemic_status: belief.epistemic_status as 'false_belief' | 'rumor',
      believed_proposition: belief.proposition,
      canonical_proposition:
        belief.fact_id === null
          ? null
          : state.facts[belief.fact_id]?.invalidated_at_revision === null
            ? state.facts[belief.fact_id]?.proposition ?? null
            : null,
      valid_from_revision: belief.valid_from_revision,
    }))
    .sort((left, right) => left.belief_id.localeCompare(right.belief_id));
}

/** A reveal requires both invalidating the false belief and installing truth. */
export function deriveEpistemicReveals(
  before: CampaignRuntimeState,
  after: CampaignRuntimeState,
): EpistemicRevealTransition[] {
  const replacements = Object.values(after.beliefs).filter(
    (belief) =>
      active(belief) &&
      (belief.epistemic_status === 'confirmed' ||
        belief.epistemic_status === 'partial'),
  );
  return Object.values(before.beliefs)
    .filter(
      (belief) =>
        active(belief) &&
        belief.epistemic_status === 'false_belief' &&
        belief.fact_id !== null &&
        after.beliefs[belief.belief_id]?.invalidated_at_revision !== null,
    )
    .flatMap((belief) => {
      const replacement = replacements.find(
        (candidate) =>
          candidate.knower_id === belief.knower_id &&
          candidate.fact_id === belief.fact_id &&
          candidate.valid_from_revision === after.revision,
      );
      return replacement && belief.fact_id
        ? [{
            knower_id: belief.knower_id,
            fact_id: belief.fact_id,
            invalidated_belief_id: belief.belief_id,
            replacement_belief_id: replacement.belief_id,
            from: 'false_belief' as const,
            to: replacement.epistemic_status as 'confirmed' | 'partial',
            proposition: replacement.proposition,
            revision: after.revision,
          }]
        : [];
    })
    .sort((left, right) =>
      left.knower_id === right.knower_id
        ? left.fact_id.localeCompare(right.fact_id)
        : left.knower_id.localeCompare(right.knower_id),
    );
}

/** Recomputed from the head; never persisted and therefore replay-safe. */
export function deriveSceneSecrets(
  state: CampaignRuntimeState,
  presentActorIds: readonly StableId[],
  focusActorId: StableId,
): DerivedSceneSecret[] {
  const present = [...new Set(presentActorIds)].sort();
  return Object.values(state.facts)
    .filter((fact) => fact.invalidated_at_revision === null)
    .map((fact) => {
      const beliefs = Object.values(state.beliefs).filter(
        (belief) =>
          belief.fact_id === fact.fact_id &&
          active(belief),
      );
      const knows = present.filter((actorId) =>
        beliefs.some(
          (belief) =>
            belief.knower_id === actorId &&
            (belief.epistemic_status === 'confirmed' ||
              belief.epistemic_status === 'partial'),
        ),
      );
      const focus =
        beliefs.find((belief) => belief.knower_id === focusActorId)
          ?.epistemic_status ?? 'unaware';
      return {
        fact_id: fact.fact_id,
        proposition: fact.proposition,
        knows_actor_ids: knows,
        does_not_know_actor_ids: present.filter(
          (actorId) => !knows.includes(actorId),
        ),
        focus_status: focus as DerivedSceneSecret['focus_status'],
      };
    })
    .filter(
      (secret) =>
        secret.knows_actor_ids.length > 0 &&
        secret.does_not_know_actor_ids.length > 0,
    )
    .sort((left, right) => left.fact_id.localeCompare(right.fact_id));
}
