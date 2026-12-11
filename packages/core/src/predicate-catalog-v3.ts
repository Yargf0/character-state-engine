import {
  PREDICATE_CATALOG_V3_VERSION,
  type PredicateCatalogV3,
  type PredicateDefinitionV3,
} from '@character-state-engine/contracts';

/**
 * Closed observable vocabulary. Lifecycle code consumes metadata from this
 * catalogue and never matches source prose.
 */
export const OBSERVATION_PREDICATE_CATALOG_V3: PredicateCatalogV3 = {
  catalog_version: PREDICATE_CATALOG_V3_VERSION,
  predicates: [
    { predicate_id: 'health.condition.cold', domain: 'health', temporal_shape: 'state', argument_kinds: [], lifecycle_signal: 'onset', concept_id: 'cold', selection_rule: 'The subject is directly described as cold, chilled, freezing, or suffering harmful cold exposure.', exclusions: ['Wet clothes, cold weather, risk, or needing warmth without an asserted condition.'] },
    { predicate_id: 'health.condition.injury', domain: 'health', temporal_shape: 'state', argument_kinds: [], lifecycle_signal: 'onset', concept_id: 'injury', selection_rule: 'A current bodily injury, wound, bruise, burn, bleeding, or comparable physical harm is directly asserted for the subject.', exclusions: ['Danger, past mistreatment, or possible future harm without a current injury.'] },
    { predicate_id: 'health.symptom.hives', domain: 'health', temporal_shape: 'state', argument_kinds: [], lifecycle_signal: 'symptom', concept_id: 'hives', selection_rule: 'The subject currently has observable hives, urticaria, or a directly stated equivalent such as крапивница or аллергическая сыпь.', exclusions: ['A past or possible rash, a question about allergy, unspecified absent symptoms, or inferring a diagnosis from medication exposure alone.'] },
    { predicate_id: 'health.symptom.cold_shivering', domain: 'health', temporal_shape: 'process', argument_kinds: [], lifecycle_signal: 'symptom', concept_id: 'cold', selection_rule: 'The subject is directly shivering or trembling from cold.', exclusions: ['Cold exposure without shivering; shaking from fear or injury.'] },
    { predicate_id: 'health.symptom.injury_pain', domain: 'health', temporal_shape: 'state', argument_kinds: [], lifecycle_signal: 'symptom', concept_id: 'injury', selection_rule: 'Current pain or an active physical symptom of injury is directly asserted.', exclusions: ['An injury with no stated pain or symptom; past pain.'] },
    { predicate_id: 'health.treatment.warming', domain: 'health', temporal_shape: 'event', argument_kinds: [], lifecycle_signal: 'treatment', concept_id: 'cold', selection_rule: 'The subject actually receives or performs a warming intervention such as heat, dry clothing, a blanket, or a warm drink.', exclusions: ['Needing, planning, or attempting warmth; travel or generic rescue.'] },
    { predicate_id: 'health.treatment.medical', domain: 'health', temporal_shape: 'event', argument_kinds: [], lifecycle_signal: 'treatment', concept_id: 'injury', selection_rule: 'Medical care is actually administered to the subject.', exclusions: ['Going to a hospital, intending care, or being told future healing is needed.'] },
    { predicate_id: 'health.change.cold_improving', domain: 'health', temporal_shape: 'process', argument_kinds: [], lifecycle_signal: 'improving', concept_id: 'cold', selection_rule: 'The subject is explicitly becoming warmer, less cold, or improving from cold.', exclusions: ['Needing warmth, being safe, treatment alone, or no worsening.'] },
    { predicate_id: 'health.change.injury_improving', domain: 'health', temporal_shape: 'process', argument_kinds: [], lifecycle_signal: 'improving', concept_id: 'injury', selection_rule: 'The injury is explicitly healing, improving, or causing less pain.', exclusions: ['Treatment alone, bandaging alone, or promised future healing.'] },
    { predicate_id: 'health.change.cold_recovered', domain: 'health', temporal_shape: 'event', argument_kinds: [], lifecycle_signal: 'resolved', concept_id: 'cold', selection_rule: 'The subject is explicitly recovered from cold, fully warm, or no longer cold.', exclusions: ['Generic safety, escape, shelter, hospital arrival, treatment, or partial improvement.'] },
    { predicate_id: 'health.change.injury_recovered', domain: 'health', temporal_shape: 'event', argument_kinds: [], lifecycle_signal: 'resolved', concept_id: 'injury', selection_rule: 'The subject is explicitly healed or no longer injured.', exclusions: ['Treatment, stitches, bandaging, prognosis, or future healing.'] },
    { predicate_id: 'health.change.hives_resolved', domain: 'health', temporal_shape: 'event', argument_kinds: [], lifecycle_signal: 'resolved', concept_id: 'hives', selection_rule: 'Previously observed hives or urticaria explicitly disappear or the affected skin is explicitly back to normal; Russian equivalents include крапивница or сыпь исчезла and кожа вернулась к норме.', exclusions: ['Medical attention alone, breathing improvement alone, a prognosis, or absence of symptoms before hives occurred.'] },
    {
      predicate_id: 'inventory.possession.observed', domain: 'inventory', temporal_shape: 'state',
      argument_kinds: ['entity'], lifecycle_signal: 'possess', concept_id: null,
      selection_rule: 'The subject currently has physical custody of the referenced concrete item, including a completed acquisition or pickup.',
      exclusions: ['Plans, attempts, offers, nearby objects, abstract gifts, ownership without present custody, and items held by another actor.'],
    },
    {
      predicate_id: 'inventory.transfer.completed', domain: 'inventory', temporal_shape: 'event',
      argument_kinds: ['entity', 'mention'], lifecycle_signal: 'transfer', concept_id: null,
      selection_rule: 'The subject completes transfer of the referenced concrete item to the referenced recipient.',
      exclusions: ['Offers, promises, attempts, interrupted transfers, loans where the subject retains custody, and unspecified recipients.'],
    },
    {
      predicate_id: 'inventory.loss.observed', domain: 'inventory', temporal_shape: 'event',
      argument_kinds: ['entity'], lifecycle_signal: 'lose', concept_id: null,
      selection_rule: 'The subject no longer has the referenced concrete item because it was lost, dropped, left behind, stolen, or otherwise removed from custody.',
      exclusions: ['Risk of loss, searching for an item without confirmed loss, temporary inspection, and future or attempted removal.'],
    },
    {
      predicate_id: 'inventory.destruction.observed', domain: 'inventory', temporal_shape: 'event',
      argument_kinds: ['entity'], lifecycle_signal: 'destroy', concept_id: null,
      selection_rule: 'The referenced concrete item in the subject\'s custody is explicitly destroyed or rendered unusable.',
      exclusions: ['Damage that leaves the item usable, threats, plans, attempts, and destruction of another actor\'s item.'],
    },
    {
      predicate_id: 'danger.active.observed', domain: 'danger', temporal_shape: 'state',
      argument_kinds: ['label'], lifecycle_signal: 'open', concept_id: null,
      selection_rule: 'A concrete danger or hazard is explicitly active in the current scene.',
      exclusions: ['Warnings, plans, hypothetical danger, past danger, vague tension, and a threat that has already ended.'],
    },
    {
      predicate_id: 'danger.resolved.observed', domain: 'danger', temporal_shape: 'event',
      argument_kinds: ['label'], lifecycle_signal: 'resolve', concept_id: null,
      selection_rule: 'A previously active concrete danger is explicitly over, gone, extinguished, or resolved.',
      exclusions: ['Temporary cover, partial improvement, uncertain safety, plans to resolve danger, and generic reassurance.'],
    },
    {
      predicate_id: 'scene.location.current', domain: 'scene', temporal_shape: 'state',
      argument_kinds: ['label'], lifecycle_signal: 'set_location', concept_id: null,
      selection_rule: 'The completed scene movement explicitly establishes the participants current place.',
      exclusions: ['Destinations, plans, attempts, nearby places, furniture, body positions, memories, and hypothetical locations.'],
    },
    {
      predicate_id: 'scene.time.clock', domain: 'scene', temporal_shape: 'state',
      argument_kinds: ['clock_time'], lifecycle_signal: 'set_time', concept_id: null,
      selection_rule: 'The current scene clock time is explicitly stated as a grounded HH:MM value.',
      exclusions: ['Deadlines, quoted historical times, planned meeting times, durations, and uncertain estimates.'],
    },
    {
      predicate_id: 'scene.time.elapsed', domain: 'scene', temporal_shape: 'event',
      argument_kinds: ['duration'], lifecycle_signal: 'advance_time', concept_id: null,
      selection_rule: 'A grounded duration explicitly elapsed in the current scene.',
      exclusions: ['Future waits, expected durations, ages, distances, recurring schedules, and durations that did not elapse.'],
    },
    {
      predicate_id: 'quest.offered', domain: 'quest', temporal_shape: 'event', argument_kinds: ['label'], lifecycle_signal: 'offer', concept_id: null,
      selection_rule: 'A concrete named quest is explicitly offered and has not merely been discussed or imagined.',
      exclusions: ['Requests without a named objective, possible work, plans to offer, and rejected offers.'],
    },
    {
      predicate_id: 'quest.accepted', domain: 'quest', temporal_shape: 'event', argument_kinds: ['label'], lifecycle_signal: 'start', concept_id: null,
      selection_rule: 'A concrete named quest is explicitly accepted or undertaken now.',
      exclusions: ['Considering, declining, attempting to accept, or repeating commitment to an already active quest.'],
    },
    {
      predicate_id: 'quest.progress.observed', domain: 'quest', temporal_shape: 'event', argument_kinds: ['label'], lifecycle_signal: 'advance', concept_id: null,
      selection_rule: 'A grounded new stage or milestone is explicitly reached for an active quest.',
      exclusions: ['Intent, effort without a reached milestone, and updates with no active quest anchor.'],
    },
    {
      predicate_id: 'quest.completed', domain: 'quest', temporal_shape: 'event', argument_kinds: ['label'], lifecycle_signal: 'complete', concept_id: null,
      selection_rule: 'An active named quest is explicitly completed successfully.',
      exclusions: ['Near completion, plans, attempts, and unrelated completed actions.'],
    },
    {
      predicate_id: 'quest.failed', domain: 'quest', temporal_shape: 'event', argument_kinds: ['label'], lifecycle_signal: 'fail', concept_id: null,
      selection_rule: 'An active named quest is explicitly failed or becomes impossible.',
      exclusions: ['Temporary setbacks, risks, predictions, and abandoned personal goals.'],
    },
    {
      predicate_id: 'goal.declared', domain: 'goal', temporal_shape: 'state', argument_kinds: ['label'], lifecycle_signal: 'set', concept_id: null,
      selection_rule: 'The character explicitly adopts a concrete current objective for themself.',
      exclusions: ['Commands to another person, wishes, guesses, conditional intentions, and quest offers.'],
    },
    {
      predicate_id: 'goal.abandoned', domain: 'goal', temporal_shape: 'event', argument_kinds: ['label'], lifecycle_signal: 'clear', concept_id: null,
      selection_rule: 'The character explicitly gives up a currently active objective.',
      exclusions: ['Temporary delay, uncertainty, completion, and another person abandoning a goal.'],
    },
    {
      predicate_id: 'relationship.apology', domain: 'relationship', temporal_shape: 'event', argument_kinds: ['mention'], lifecycle_signal: 'apology', concept_id: null,
      selection_rule: 'The subject explicitly apologizes to a grounded relationship target.',
      exclusions: ['Planned apologies, demands for an apology, quoted apologies by another person, and generic regret with no target.'],
    },
    {
      predicate_id: 'relationship.boundary_violated', domain: 'relationship', temporal_shape: 'event', argument_kinds: ['mention'], lifecycle_signal: 'boundary_violated', concept_id: null,
      selection_rule: 'The subject explicitly crosses or violates a grounded person’s stated boundary.',
      exclusions: ['Possible violations, warnings, disagreements without a boundary, and violations committed by another actor.'],
    },
    {
      predicate_id: 'relationship.repair_action', domain: 'relationship', temporal_shape: 'event', argument_kinds: ['mention'], lifecycle_signal: 'repair_action', concept_id: null,
      selection_rule: 'The subject performs an explicit concrete repair or amends action toward a grounded relationship target.',
      exclusions: ['Promises or plans to repair, apology alone, ordinary help, and inferred forgiveness.'],
    },
    {
      predicate_id: 'emotion.expressed', domain: 'emotion', temporal_shape: 'state', argument_kinds: ['label'], lifecycle_signal: 'express', concept_id: null,
      selection_rule: 'The character explicitly states or visibly expresses a named current emotion.',
      exclusions: ['Inferred inner emotion, another person’s emotion, past or hypothetical emotion, and neutral absence of emotion.'],
    },
    {
      predicate_id: 'behavior.observed', domain: 'behavior', temporal_shape: 'process', argument_kinds: ['label'], lifecycle_signal: 'observe', concept_id: null,
      selection_rule: 'A concrete outward behavior by the character is directly observable in the current completed turn.',
      exclusions: ['Personality inference, intention without action, another actor’s behavior, and a single body position with no behavior.'],
    },
    {
      predicate_id: 'memory.record_requested', domain: 'memory', temporal_shape: 'event', argument_kinds: ['label'], lifecycle_signal: 'propose', concept_id: null,
      selection_rule: 'The speaker explicitly asks the addressed character to remember the exact grounded content now.',
      exclusions: ['Recalling an existing memory, asking whether someone remembers, plans or attempts to remember, quoted instructions, and vague requests with no content.'],
    },
  ],
};

const PREDICATES = new Map(
  OBSERVATION_PREDICATE_CATALOG_V3.predicates.map((predicate) => [predicate.predicate_id, predicate]),
);

export function observationPredicateV3(predicateId: string): PredicateDefinitionV3 | null {
  return PREDICATES.get(predicateId) ?? null;
}
