import type {
  DomainRulesConfig,
  EventDefinition,
  OperationName,
} from '@character-state-engine/contracts';

export const INCAPACITATING_STATUS_IDS: ReadonlySet<string> = new Set([
  'dead',
  'deceased',
  'killed',
  'unconscious',
  'knocked_out',
  'coma',
  'comatose',
]);

export const FATAL_STATUS_IDS: ReadonlySet<string> = new Set([
  'dead',
  'deceased',
  'killed',
]);

const event = (
  id: string,
  significance: EventDefinition['significance'],
  maxRelationshipDelta: number,
  allowedOperations: OperationName[],
): EventDefinition => ({
  id,
  significance,
  maxRelationshipDelta,
  allowedOperations,
});

const emotionMemory: OperationName[] = [
  'set_emotion',
  'create_memory',
];
const relationshipMemory: OperationName[] = [
  'add_relationship_delta',
  'set_relationship_flag',
  'set_emotion',
  'create_memory',
];
const relationshipStatusMemory: OperationName[] = [
  'set_relationship_status',
  'create_memory',
];

/**
 * 1.6.4 B6/B8 — «наблюдаемая сцена»: то, что видно прямо в реплике и что
 * детерминированный код всё равно перепроверяет. Слабая локальная модель
 * выбирает `event_type` по настроению реплики, а не по нужной ей операции, и
 * живой прогон 1.6.3 показал это прямо: на сценарии «Насилие» модель предложила
 * `set_emotion`, `add_status` и `create_memory` под одним ярлыком
 * `behavior_change` — валидатор доменов справедливо оставил только
 * `set_behavior`, и место, намерение, опасность и память остались пустыми.
 *
 * Поэтому три самых частых ярлыка получают полный наблюдаемый набор. Граница
 * НЕ размывается: отношения, инвентарь, статусы и квесты под этими ярлыками
 * по-прежнему запрещены — ослабляется сцена, не источник истины.
 */
export const OBSERVABLE_SCENE_OPERATIONS: readonly OperationName[] = [
  'set_emotion',
  'set_behavior',
  'set_goal',
  'set_location',
  'set_time',
  'advance_time',
  'set_scene_danger',
  'create_memory',
];

/**
 * Version of the built-in event catalogue below.
 *
 * The catalogue decides which operations an event type is allowed to carry, so
 * it silently decides what a frozen corpus annotation is able to assert. Two
 * runs that disagree are only comparable if both name the catalogue they ran
 * against. `scripts/corpus/lib/prompt.mjs` mirrors this constant and
 * `corpus.fixture.test.ts` (Q1-CAT-004) pins the two together.
 *
 * Raise it whenever an event's allowed operations or its maximum relationship
 * delta change. Adding an event type is a minor bump; removing or narrowing one
 * invalidates annotations and is a major bump.
 */
export const DOMAIN_CATALOGUE_VERSION = '1.4.0';

/**
 * The built-in rules are deliberately conservative. A character package may
 * extend this catalogue, but an event can only mutate the domains named here.
 */
export const defaultDomainRules: DomainRulesConfig = {
  events: [
    event('no_change', 'none', 0, []),
    event('small_talk', 'ordinary', 1, [...OBSERVABLE_SCENE_OPERATIONS]),
    {
      ...event('relationship_status_declared', 'major', 0, relationshipStatusMemory),
      requiredOperations: ['set_relationship_status'],
    },
    event('behavior_change', 'ordinary', 0, [...OBSERVABLE_SCENE_OPERATIONS]),
    event('scene_change', 'ordinary', 0, [...OBSERVABLE_SCENE_OPERATIONS]),
    event('affection_expressed', 'ordinary', 3, relationshipMemory),
    event('physical_intimacy_confirmed', 'meaningful', 5, relationshipMemory),
    event('submission_acknowledged', 'meaningful', 4, relationshipMemory),
    event('kept_promise', 'meaningful', 5, relationshipMemory),
    event('kept_small_promise', 'ordinary', 3, relationshipMemory),
    event('major_promise_kept', 'major', 8, relationshipMemory),
    {
      ...event('betrayal', 'major', 10, relationshipMemory),
      requiredOperations: ['set_relationship_flag'],
    },
    event('apology', 'ordinary', 2, emotionMemory),
    event('hostility', 'meaningful', 5, relationshipMemory),
    event('restitution', 'meaningful', 5, relationshipMemory),
    event('shared_danger', 'meaningful', 5, [
      ...relationshipMemory,
      'add_status',
      'remove_status',
      'set_world_flag',
    ]),
    event('common_enemy', 'meaningful', 4, relationshipMemory),
    {
      ...event(
        'shared_vulnerability',
        'meaningful',
        5,
        relationshipMemory,
      ),
      requiredOperations: ['set_relationship_flag'],
    },
    event('reliable_help', 'meaningful', 4, relationshipMemory),
    event('costly_support', 'major', 8, relationshipMemory),
    event('useful_cooperation', 'ordinary', 3, relationshipMemory),
    event('item_transfer', 'ordinary', 2, [
      'add_item',
      'remove_item',
      'add_relationship_delta',
      'set_emotion',
      'create_memory',
    ]),
    event('secret_reveal', 'meaningful', 4, relationshipMemory),
    event('location_change', 'ordinary', 0, [
      'set_location',
      'set_time',
      'advance_time',
      'set_scene_danger',
      'create_memory',
    ]),
    event('quest_progress', 'meaningful', 2, [
      'start_quest',
      'advance_quest',
      'complete_quest',
      'fail_quest',
      'set_goal',
      'create_memory',
    ]),
    event('world_change', 'meaningful', 0, [
      'set_world_flag',
      'set_time',
      'advance_time',
      'set_scene_danger',
      'create_memory',
    ]),
    event('status_change', 'ordinary', 0, [
      'add_status',
      'remove_status',
      'set_emotion',
      'create_memory',
    ]),
    event('user_correction', 'major', 10, [
      'add_relationship_delta',
      'set_relationship_flag',
      'set_emotion',
      'set_goal',
      'set_behavior',
      'set_location',
      'set_time',
      'advance_time',
      'set_scene_danger',
      'set_world_flag',
      'add_item',
      'remove_item',
      'add_status',
      'remove_status',
      'start_quest',
      'advance_quest',
      'complete_quest',
      'fail_quest',
      'create_memory',
      'update_memory',
    ]),
  ],
  declaredWorldFlags: [
    'document_recovered',
    'route_open',
    'danger_active',
  ],
  declaredRelationshipFlags: [
    'major_unresolved_betrayal',
    'shared_vulnerability',
    'romantic_interest_acknowledged',
    'restitution_completed',
  ],
  // Generic RP chats have dynamic locations; explicit policy prevents an
  // accidental fail-open. Character packages can switch to reject and provide
  // a closed graph.
  locationTransitions: {},
  unknownLocationPolicy: 'allow_dynamic',
  questTransitions: {},
  unknownQuestStagePolicy: 'allow_dynamic',
  relationshipModifiers: {
    positive: 1,
    negative: 1.15,
  },
};
