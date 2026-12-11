import {
  CONTINUITY_EXPLANATION_KEYS,
  CONTINUITY_QUOTE_MAX_LENGTH,
  CONTINUITY_VIOLATION_CODES,
  CONTINUITY_VIOLATIONS_MAX,
} from './continuity.js';
import {
  EVALUATOR_MEMORY_EVENT_MAX_LENGTH,
  EVALUATOR_MEMORY_RECALL_CUE_MAX_LENGTH,
  EVALUATOR_MEMORY_RECALL_CUE_MIN_LENGTH,
  EVALUATOR_MEMORY_RECALL_CUES_MAX,
  EVALUATOR_MEMORY_STATUSES,
} from './proposal-constraints.js';

const stableId = {
  type: 'string',
  pattern: '^[a-z][a-z0-9_]{2,63}$',
};
const nullableText = (maximum: number) => ({
  anyOf: [
    { type: 'null' },
    { type: 'string', minLength: 1, maxLength: maximum },
  ],
});
const exactObject = (
  required: string[],
  properties: Record<string, unknown>,
) => ({
  type: 'object',
  additionalProperties: false,
  required,
  properties,
});

const payloads: Record<string, ReturnType<typeof exactObject>> = {
  add_relationship_delta: exactObject(
    ['scale', 'delta', 'novelty_key'],
    {
      scale: { enum: ['warmth', 'trust', 'respect', 'attachment', 'emotional_intimacy', 'physical_intimacy', 'safety', 'resentment', 'romantic_attraction', 'sexual_attraction', 'dependency', 'possessiveness', 'power_balance'] },
      delta: { type: 'integer', minimum: -10, maximum: 10 },
      novelty_key: stableId,
    },
  ),
  set_emotion: exactObject(
    ['primary', 'secondary', 'intensity', 'cause', 'expires_after_turns'],
    {
      primary: { type: 'string', minLength: 1, maxLength: 60 },
      secondary: nullableText(60),
      intensity: {
        enum: ['none', 'low', 'moderate', 'high', 'overwhelming'],
      },
      cause: nullableText(240),
      expires_after_turns: {
        anyOf: [
          { type: 'null' },
          { type: 'integer', minimum: 0, maximum: 20 },
        ],
      },
    },
  ),
  set_goal: exactObject(['horizon', 'goal'], {
    horizon: { enum: ['immediate', 'interpersonal', 'long_term'] },
    goal: nullableText(300),
  }),
  set_behavior: exactObject(
    ['openness', 'initiative', 'approach', 'outward_style'],
    {
      openness: { enum: ['none', 'low', 'moderate', 'high', 'overwhelming'] },
      initiative: { enum: ['none', 'low', 'moderate', 'high', 'overwhelming'] },
      approach: { type: 'string', minLength: 1, maxLength: 120 },
      outward_style: { type: 'string', minLength: 1, maxLength: 300 },
    },
  ),
  set_relationship_flag: exactObject(['flag_id', 'value'], {
    flag_id: stableId,
    value: { type: 'boolean' },
  }),
  set_relationship_status: exactObject(['declared_status', 'custom_status'], {
    declared_status: {
      enum: ['strangers', 'acquaintances', 'friends', 'family', 'dating', 'partners', 'spouses', 'ex_partners', 'rivals', 'enemies', 'allies', 'custom'],
    },
    custom_status: nullableText(120),
  }),
  set_location: exactObject(['location_id'], { location_id: stableId }),
  set_time: exactObject(['time'], {
    time: { type: 'string', pattern: '^(?:[01]\\d|2[0-3]):[0-5]\\d$' },
  }),
  advance_time: exactObject(['minutes'], {
    minutes: { type: 'integer', minimum: 1, maximum: 1440 },
  }),
  set_scene_danger: exactObject(['danger', 'danger_cause'], {
    danger: { type: 'string', minLength: 1, maxLength: 80 },
    danger_cause: nullableText(240),
  }),
  set_world_flag: exactObject(['flag_id', 'value'], {
    flag_id: stableId,
    value: {
      anyOf: [
        { type: 'string' },
        { type: 'number' },
        { type: 'boolean' },
        { type: 'null' },
      ],
    },
  }),
  add_item: exactObject(
    ['item_id', 'name', 'quantity', 'condition'],
    {
      item_id: stableId,
      name: { type: 'string', minLength: 1, maxLength: 100 },
      quantity: { type: 'integer', minimum: 1, maximum: 9999 },
      condition: nullableText(100),
    },
  ),
  remove_item: exactObject(['item_id', 'quantity'], {
    item_id: stableId,
    quantity: { type: 'integer', minimum: 1, maximum: 9999 },
  }),
  add_status: exactObject(['status_id', 'intensity', 'cause'], {
    status_id: stableId,
    intensity: { enum: ['low', 'moderate', 'high', 'critical'] },
    cause: { type: 'string', minLength: 1, maxLength: 200 },
  }),
  remove_status: exactObject(['status_id'], { status_id: stableId }),
  start_quest: exactObject(['quest_id', 'title', 'stage'], {
    quest_id: stableId,
    title: { type: 'string', minLength: 1, maxLength: 140 },
    stage: stableId,
  }),
  advance_quest: exactObject(['quest_id', 'stage'], {
    quest_id: stableId,
    stage: stableId,
  }),
  complete_quest: exactObject(['quest_id'], { quest_id: stableId }),
  fail_quest: exactObject(['quest_id'], { quest_id: stableId }),
  create_memory: exactObject(
    [
      'memory_type',
      'participants',
      'event',
      'emotional_meaning',
      'consequence',
      'importance',
      'recall_cues',
      'knowledge_scope',
    ],
    {
      memory_type: { enum: ['episodic', 'semantic_proposal'] },
      participants: {
        type: 'array',
        minItems: 1,
        maxItems: 12,
        uniqueItems: true,
        items: stableId,
      },
      event: { type: 'string', minLength: 1, maxLength: EVALUATOR_MEMORY_EVENT_MAX_LENGTH },
      emotional_meaning: nullableText(300),
      consequence: nullableText(300),
      importance: { enum: ['low', 'medium', 'high', 'critical'] },
      recall_cues: {
        type: 'array',
        minItems: 1,
        maxItems: EVALUATOR_MEMORY_RECALL_CUES_MAX,
        uniqueItems: true,
        items: {
          type: 'string',
          minLength: EVALUATOR_MEMORY_RECALL_CUE_MIN_LENGTH,
          maxLength: EVALUATOR_MEMORY_RECALL_CUE_MAX_LENGTH,
        },
      },
      knowledge_scope: {
        type: 'object',
        minProperties: 1,
        maxProperties: 20,
        propertyNames: stableId,
        additionalProperties: {
          enum: ['full', 'partial', 'rumor', 'unknown'],
        },
      },
    },
  ),
  update_memory: exactObject(
    ['memory_id', 'status', 'consequence', 'recall_cues'],
    {
      memory_id: stableId,
      status: {
        enum: EVALUATOR_MEMORY_STATUSES,
      },
      consequence: nullableText(300),
      recall_cues: {
        type: 'array',
        maxItems: EVALUATOR_MEMORY_RECALL_CUES_MAX,
        uniqueItems: true,
        items: {
          type: 'string',
          minLength: EVALUATOR_MEMORY_RECALL_CUE_MIN_LENGTH,
          maxLength: EVALUATOR_MEMORY_RECALL_CUE_MAX_LENGTH,
        },
      },
    },
  ),
};

const operationEnvelope = {
  operation_id: stableId,
  source_event_id: stableId,
  reason: { type: 'string', minLength: 1, maxLength: 400 },
  evidence_message_ids: {
    type: 'array',
    minItems: 1,
    maxItems: 8,
    uniqueItems: true,
    items: stableId,
  },
  confidence: { type: 'number', minimum: 0, maximum: 1 },
  // 1.5.2 group addressing — optional; the trusted binder fills/validates them.
  actor_id: stableId,
  target_actor_id: stableId,
};

const operationVariants = Object.entries(payloads).map(
  ([operationName, payload]) =>
    exactObject(
      [
        'operation_id',
        'op',
        'source_event_id',
        'reason',
        'evidence_message_ids',
        'confidence',
        'payload',
      ],
      {
        ...operationEnvelope,
        op: { const: operationName },
        payload,
      },
    ),
);

export const eventProposalOperationSchema = {
  oneOf: operationVariants,
};

// 1.7 Continuity Guard — аддитивный side-channel; поле опционально, так что
// прежние proposal'ы остаются валидными, а reducer его вовсе не видит.
const continuityViolationSchema = exactObject(
  [
    'code',
    'detected_by',
    'evidence_message_ids',
    'canonical_refs',
    'confidence',
    'explanation_key',
  ],
  {
    code: { enum: [...CONTINUITY_VIOLATION_CODES] },
    detected_by: { enum: ['deterministic', 'evaluator'] },
    evidence_message_ids: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      uniqueItems: true,
      items: stableId,
    },
    canonical_refs: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      uniqueItems: true,
      items: { type: 'string', minLength: 1, maxLength: 200 },
    },
    quote: {
      type: 'string',
      minLength: 1,
      maxLength: CONTINUITY_QUOTE_MAX_LENGTH,
    },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    explanation_key: { enum: [...CONTINUITY_EXPLANATION_KEYS] },
  },
);

export const eventProposalSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://character-engine.local/schema/v1/event_proposal.json',
  title: 'Character Engine v1 — Evaluator Event Proposal',
  ...exactObject(
    [
      'schema_version',
      'proposal_id',
      'character_id',
      'base_revision',
      'source_message_ids',
      'events',
      'operations',
    ],
    {
      schema_version: { const: '1.4.0' },
      proposal_id: stableId,
      character_id: stableId,
      base_revision: { type: 'integer', minimum: 0 },
      source_message_ids: {
        type: 'array',
        // Opening greetings can be an assistant-only interaction. The schema
        // permits that shape; the deterministic validator still requires an
        // explicit trusted ProposalContext flag before accepting one source.
        minItems: 1,
        maxItems: 12,
        uniqueItems: true,
        items: stableId,
      },
      events: {
        type: 'array',
        maxItems: 8,
        items: exactObject(
          [
            'event_id',
            'event_type',
            'summary',
            'witnesses',
            'confidence',
          ],
          {
            event_id: stableId,
            event_type: stableId,
            summary: { type: 'string', minLength: 1, maxLength: 400 },
            witnesses: {
              type: 'array',
              maxItems: 12,
              uniqueItems: true,
              items: stableId,
            },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
          },
        ),
      },
      operations: {
        type: 'array',
        maxItems: 32,
        items: eventProposalOperationSchema,
      },
      continuity_violations: {
        type: 'array',
        maxItems: CONTINUITY_VIOLATIONS_MAX,
        items: continuityViolationSchema,
      },
    },
  ),
};

function toDraft4(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(toDraft4);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (
      ['$schema', '$id', 'unevaluatedProperties', 'dependentRequired'].includes(
        key,
      )
    ) {
      continue;
    }
    if (key === 'const') {
      result.enum = [toDraft4(child)];
      continue;
    }
    result[key] = toDraft4(child);
  }
  return result;
}

/**
 * Compatibility schema for providers that accept a Draft-04 subset.
 * Proposals are still validated against the canonical schema.
 */
export const evaluatorStructuredOutputSchema = {
  name: 'character-state-engineEventProposal',
  description: 'Evidence-based state changes proposed after one turn.',
  strict: true,
  value: {
    $schema: 'http://json-schema.org/draft-04/schema#',
    ...(toDraft4(eventProposalSchema) as Record<string, unknown>),
  },
};
