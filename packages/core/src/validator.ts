import {
  CONFIDENCE_THRESHOLDS,
  EVALUATOR_MEMORY_EVENT_MAX_LENGTH,
  EVALUATOR_MEMORY_RECALL_CUE_MAX_LENGTH,
  EVALUATOR_MEMORY_RECALL_CUE_MIN_LENGTH,
  EVALUATOR_MEMORY_RECALL_CUES_MAX,
  EVALUATOR_MEMORY_STATUSES,
  eventProposalSchema,
  OPERATION_NAMES,
  PROPOSAL_SCHEMA_VERSION,
  SCHEMA_VERSION,
  type EngineAggregate,
  type DomainRulesConfig,
  type EventProposal,
  type MemoryEntry,
  type Operation,
  type ProposalContext,
  type RuntimeState,
  type StableId,
  type ValidatedTransaction,
  type ValidationIssue,
  type ValidationReport,
} from '@character-state-engine/contracts';
import { defaultDomainRules } from './domain.js';
import { assertRuntimeInvariants } from './invariants.js';
import {
  applyOperationToDraft,
  generatedMemoryId,
} from './reducer.js';
import { deepClone, isRecord, stableId } from './utils.js';
import { validateJsonSchema } from './schema-validator.js';

const ID_PATTERN = /^[a-z][a-z0-9_]{2,63}$/;

function issue(
  code: string,
  path: string,
  message: string,
  operationId?: string,
): ValidationIssue {
  return operationId
    ? { code, path, message, operation_id: operationId }
    : { code, path, message };
}

function exactKeys(
  value: unknown,
  required: string[],
  path: string,
  operationId: string,
): ValidationIssue[] {
  if (!isRecord(value)) {
    return [issue('PAYLOAD_TYPE', path, 'Payload must be an object.', operationId)];
  }
  const allowed = new Set(required);
  const issues: ValidationIssue[] = [];
  for (const key of required) {
    if (!(key in value)) {
      issues.push(issue('PAYLOAD_REQUIRED', `${path}.${key}`, 'Missing required field.', operationId));
    }
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      issues.push(issue('PAYLOAD_UNKNOWN', `${path}.${key}`, 'Unknown field.', operationId));
    }
  }
  return issues;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function validText(value: unknown, maximum = 400): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum;
}

function validNullableText(value: unknown, maximum = 400): boolean {
  return value === null || (typeof value === 'string' && value.length <= maximum);
}

function validateProposalEnvelope(
  value: unknown,
  allowAssistantOnlySource = false,
): ValidationIssue[] {
  const schemaErrors = validateJsonSchema(eventProposalSchema, value);
  if (schemaErrors.length > 0) {
    return schemaErrors.map((error) =>
      issue(
        'SCHEMA_INVALID',
        error.path,
        `${error.keyword}: ${error.message}`,
      ),
    );
  }
  if (!isRecord(value)) {
    return [issue('SCHEMA_INVALID', '$', 'Proposal must be an object.')];
  }
  const issues: ValidationIssue[] = [];
  const required = [
    'schema_version',
    'proposal_id',
    'character_id',
    'base_revision',
    'source_message_ids',
    'events',
    'operations',
  ];
  // 1.7: side-channel guard'а разрешён, но остаётся необязательным — движок его
  // не читает, схема выше уже проверила форму.
  const allowed = new Set([...required, 'continuity_violations']);
  for (const key of required) {
    if (!(key in value)) {
      issues.push(
        issue('SCHEMA_INVALID', `$.${key}`, 'Missing required property.'),
      );
    }
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      issues.push(
        issue('SCHEMA_INVALID', `$.${key}`, 'Unexpected property.'),
      );
    }
  }
  if (value.schema_version !== PROPOSAL_SCHEMA_VERSION) {
    issues.push(
      issue('SCHEMA_INVALID', '$.schema_version', 'Unsupported proposal schema.'),
    );
  }
  if (!validId(value.proposal_id) || !validId(value.character_id)) {
    issues.push(
      issue('SCHEMA_INVALID', '$.proposal_id', 'Invalid proposal or character ID.'),
    );
  }
  if (
    !Number.isInteger(value.base_revision) ||
    Number(value.base_revision) < 0
  ) {
    issues.push(
      issue('SCHEMA_INVALID', '$.base_revision', 'Invalid base revision.'),
    );
  }
  if (
    !Array.isArray(value.source_message_ids) ||
    value.source_message_ids.length < (allowAssistantOnlySource ? 1 : 2) ||
    // The canonical proposal schema allows a six-turn evaluation window:
    // user + assistant provenance for each turn, up to twelve source ids.
    value.source_message_ids.length > 12 ||
    value.source_message_ids.some((id) => !validId(id)) ||
    new Set(value.source_message_ids).size !== value.source_message_ids.length
  ) {
    issues.push(
      issue('SCHEMA_INVALID', '$.source_message_ids', 'Invalid source message IDs.'),
    );
  }
  if (!Array.isArray(value.events) || value.events.length > 8) {
    issues.push(issue('SCHEMA_INVALID', '$.events', 'Invalid events array.'));
  } else {
    for (const [index, event] of value.events.entries()) {
      if (
        !isRecord(event) ||
        !validId(event.event_id) ||
        !validId(event.event_type) ||
        !validText(event.summary, 400) ||
        !Array.isArray(event.witnesses) ||
        event.witnesses.length > 12 ||
        event.witnesses.some((id) => !validId(id)) ||
        new Set(event.witnesses).size !== event.witnesses.length ||
        typeof event.confidence !== 'number' ||
        event.confidence < 0 ||
        event.confidence > 1 ||
        Object.keys(event).some(
          (key) =>
            !['event_id', 'event_type', 'summary', 'witnesses', 'confidence'].includes(
              key,
            ),
        )
      ) {
        issues.push(
          issue('SCHEMA_INVALID', `$.events[${index}]`, 'Invalid event object.'),
        );
      }
    }
  }
  if (!Array.isArray(value.operations) || value.operations.length > 32) {
    issues.push(
      issue('SCHEMA_INVALID', '$.operations', 'Invalid operations array.'),
    );
  } else {
    for (const [index, operation] of value.operations.entries()) {
      if (
        !isRecord(operation) ||
        !validId(operation.operation_id) ||
        !validId(operation.source_event_id) ||
        typeof operation.op !== 'string' ||
        !OPERATION_NAMES.includes(operation.op as (typeof OPERATION_NAMES)[number]) ||
        !validText(operation.reason, 400) ||
        !Array.isArray(operation.evidence_message_ids) ||
        operation.evidence_message_ids.length < 1 ||
        operation.evidence_message_ids.length > 8 ||
        operation.evidence_message_ids.some((id) => !validId(id)) ||
        new Set(operation.evidence_message_ids).size !==
          operation.evidence_message_ids.length ||
        typeof operation.confidence !== 'number' ||
        operation.confidence < 0 ||
        operation.confidence > 1 ||
        !isRecord(operation.payload) ||
        (operation.actor_id !== undefined && !validId(operation.actor_id)) ||
        (operation.target_actor_id !== undefined &&
          !validId(operation.target_actor_id)) ||
        Object.keys(operation).some(
          (key) =>
            ![
              'operation_id',
              'source_event_id',
              'op',
              'reason',
              'evidence_message_ids',
              'confidence',
              'payload',
              'actor_id',
              'target_actor_id',
            ].includes(key),
        )
      ) {
        issues.push(
          issue(
            'SCHEMA_INVALID',
            `$.operations[${index}]`,
            'Invalid operation envelope.',
            typeof operation?.operation_id === 'string'
              ? operation.operation_id
              : undefined,
          ),
        );
      }
    }
  }
  return issues;
}

function validateOperationPayload(
  operation: Operation,
  state: RuntimeState,
  memories: Record<string, MemoryEntry>,
  domainRules: DomainRulesConfig,
): ValidationIssue[] {
  const path = `$.operations[${operation.operation_id}].payload`;
  const payload = operation.payload as unknown;
  const invalid = (message: string, suffix = '') =>
    issue('PAYLOAD_VALUE', `${path}${suffix}`, message, operation.operation_id);
  let issues: ValidationIssue[] = [];

  switch (operation.op) {
    case 'add_relationship_delta': {
      issues = exactKeys(payload, ['scale', 'delta', 'novelty_key'], path, operation.operation_id);
      const candidate = operation.payload;
      if (![
        'warmth', 'trust', 'respect', 'attachment', 'emotional_intimacy',
        'physical_intimacy', 'safety', 'resentment', 'romantic_attraction',
        'sexual_attraction', 'dependency', 'possessiveness', 'power_balance',
      ].includes(candidate.scale)) {
        issues.push(invalid('Unknown relationship scale.', '.scale'));
      }
      if (!Number.isInteger(candidate.delta) || candidate.delta < -10 || candidate.delta > 10) {
        issues.push(invalid('Delta must be an integer from -10 to 10.', '.delta'));
      }
      if (!validId(candidate.novelty_key)) {
        issues.push(invalid('Invalid novelty key.', '.novelty_key'));
      }
      break;
    }
    case 'set_emotion': {
      issues = exactKeys(
        payload,
        ['primary', 'secondary', 'intensity', 'cause', 'expires_after_turns'],
        path,
        operation.operation_id,
      );
      const candidate = operation.payload;
      if (!validText(candidate.primary, 60)) {
        issues.push(invalid('Invalid primary emotion.', '.primary'));
      }
      if (!validNullableText(candidate.secondary, 60)) {
        issues.push(invalid('Invalid secondary emotion.', '.secondary'));
      }
      if (!['none', 'low', 'moderate', 'high', 'overwhelming'].includes(candidate.intensity)) {
        issues.push(invalid('Invalid emotion intensity.', '.intensity'));
      }
      if (!validNullableText(candidate.cause, 240)) {
        issues.push(invalid('Invalid emotion cause.', '.cause'));
      }
      if (
        candidate.expires_after_turns !== null &&
        (!Number.isInteger(candidate.expires_after_turns) ||
          candidate.expires_after_turns < 0 ||
          candidate.expires_after_turns > 20)
      ) {
        issues.push(invalid('Expiration must be null or an integer from 0 to 20.', '.expires_after_turns'));
      }
      break;
    }
    case 'set_goal': {
      issues = exactKeys(payload, ['horizon', 'goal'], path, operation.operation_id);
      if (!['immediate', 'interpersonal', 'long_term'].includes(operation.payload.horizon)) {
        issues.push(invalid('Invalid goal horizon.', '.horizon'));
      }
      if (!validNullableText(operation.payload.goal, 300)) {
        issues.push(invalid('Invalid goal text.', '.goal'));
      }
      break;
    }
    case 'set_behavior': {
      issues = exactKeys(
        payload,
        ['openness', 'initiative', 'approach', 'outward_style'],
        path,
        operation.operation_id,
      );
      const levels = ['none', 'low', 'moderate', 'high', 'overwhelming'];
      if (!levels.includes(operation.payload.openness)) {
        issues.push(invalid('Invalid behavior openness.', '.openness'));
      }
      if (!levels.includes(operation.payload.initiative)) {
        issues.push(invalid('Invalid behavior initiative.', '.initiative'));
      }
      if (!validText(operation.payload.approach, 120)) {
        issues.push(invalid('Invalid behavior approach.', '.approach'));
      }
      if (!validText(operation.payload.outward_style, 300)) {
        issues.push(invalid('Invalid outward behavior style.', '.outward_style'));
      }
      break;
    }
    case 'set_relationship_flag': {
      issues = exactKeys(
        payload,
        ['flag_id', 'value'],
        path,
        operation.operation_id,
      );
      if (
        !validId(operation.payload.flag_id) ||
        ['__proto__', 'constructor', 'prototype'].includes(
          operation.payload.flag_id,
        )
      ) {
        issues.push(invalid('Invalid or unsafe relationship flag ID.', '.flag_id'));
      }
      if (
        !domainRules.declaredRelationshipFlags.includes(
          operation.payload.flag_id,
        )
      ) {
        issues.push(
          issue(
            'RELATIONSHIP_FLAG_UNDECLARED',
            `${path}.flag_id`,
            'Relationship flag is not declared by the package rules.',
            operation.operation_id,
          ),
        );
      }
      if (typeof operation.payload.value !== 'boolean') {
        issues.push(invalid('Relationship flag value must be boolean.', '.value'));
      }
      break;
    }
    case 'set_relationship_status': {
      issues = exactKeys(
        payload,
        ['declared_status', 'custom_status'],
        path,
        operation.operation_id,
      );
      const allowed = new Set([
        'strangers', 'acquaintances', 'friends', 'family', 'dating', 'partners',
        'spouses', 'ex_partners', 'rivals', 'enemies', 'allies', 'custom',
      ]);
      if (!allowed.has(operation.payload.declared_status)) {
        issues.push(invalid('Invalid declared relationship status.', '.declared_status'));
      }
      if (
        (operation.payload.declared_status === 'custom' &&
          !validText(operation.payload.custom_status, 120)) ||
        (operation.payload.declared_status !== 'custom' &&
          operation.payload.custom_status !== null)
      ) {
        issues.push(invalid('Custom status must be present only for custom relationships.', '.custom_status'));
      }
      break;
    }
    case 'set_location': {
      issues = exactKeys(payload, ['location_id'], path, operation.operation_id);
      if (!validId(operation.payload.location_id)) {
        issues.push(invalid('Invalid location ID.', '.location_id'));
      }
      const reachable =
        domainRules.locationTransitions[state.scene.location_id];
      if (
        (!reachable &&
          domainRules.unknownLocationPolicy === 'reject') ||
        (reachable &&
        !reachable.includes(operation.payload.location_id)
        )
      ) {
        issues.push(
          issue(
            'LOCATION_UNREACHABLE',
            `${path}.location_id`,
            reachable
              ? 'Location is not reachable from the current scene.'
              : 'Current location has no declared transition graph.',
            operation.operation_id,
          ),
        );
      }
      break;
    }
    case 'set_time': {
      issues = exactKeys(payload, ['time'], path, operation.operation_id);
      if (
        typeof operation.payload.time !== 'string' ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(operation.payload.time)
      ) {
        issues.push(invalid('Time must use 24-hour HH:MM format.', '.time'));
      }
      break;
    }
    case 'advance_time': {
      issues = exactKeys(payload, ['minutes'], path, operation.operation_id);
      if (
        !Number.isInteger(operation.payload.minutes) ||
        operation.payload.minutes < 1 ||
        operation.payload.minutes > 1440
      ) {
        issues.push(invalid('Minutes must be an integer from 1 to 1440.', '.minutes'));
      }
      break;
    }
    case 'set_scene_danger': {
      issues = exactKeys(
        payload,
        ['danger', 'danger_cause'],
        path,
        operation.operation_id,
      );
      if (!validText(operation.payload.danger, 80)) {
        issues.push(invalid('Invalid scene danger label.', '.danger'));
      }
      if (!validNullableText(operation.payload.danger_cause, 240)) {
        issues.push(invalid('Invalid scene danger cause.', '.danger_cause'));
      }
      break;
    }
    case 'set_world_flag': {
      issues = exactKeys(payload, ['flag_id', 'value'], path, operation.operation_id);
      if (!validId(operation.payload.flag_id) || ['__proto__', 'constructor'].includes(operation.payload.flag_id)) {
        issues.push(invalid('Invalid or unsafe flag ID.', '.flag_id'));
      }
      if (
        domainRules.declaredWorldFlags.length > 0 &&
        !domainRules.declaredWorldFlags.includes(operation.payload.flag_id)
      ) {
        issues.push(
          issue(
            'WORLD_FLAG_UNDECLARED',
            `${path}.flag_id`,
            'World flag is not declared by the package rules.',
            operation.operation_id,
          ),
        );
      }
      if (
        !['string', 'number', 'boolean'].includes(typeof operation.payload.value) &&
        operation.payload.value !== null
      ) {
        issues.push(invalid('World flag must be a JSON primitive.', '.value'));
      } else if (
        typeof operation.payload.value === 'number' &&
        !Number.isFinite(operation.payload.value)
      ) {
        issues.push(invalid('World flag number must be finite.', '.value'));
      }
      break;
    }
    case 'add_item': {
      issues = exactKeys(payload, ['item_id', 'name', 'quantity', 'condition'], path, operation.operation_id);
      if (!validId(operation.payload.item_id)) {
        issues.push(invalid('Invalid item ID.', '.item_id'));
      }
      if (!validText(operation.payload.name, 100)) {
        issues.push(invalid('Invalid item name.', '.name'));
      }
      if (
        !Number.isInteger(operation.payload.quantity) ||
        operation.payload.quantity < 1 ||
        operation.payload.quantity > 9999
      ) {
        issues.push(invalid('Item quantity must be from 1 to 9999.', '.quantity'));
      }
      if (!validNullableText(operation.payload.condition, 100)) {
        issues.push(invalid('Invalid item condition.', '.condition'));
      }
      break;
    }
    case 'remove_item': {
      issues = exactKeys(payload, ['item_id', 'quantity'], path, operation.operation_id);
      const current = state.inventory.find((item) => item.item_id === operation.payload.item_id);
      if (!current) {
        issues.push(invalid('Cannot remove a missing item.', '.item_id'));
      } else if (
        !Number.isInteger(operation.payload.quantity) ||
        operation.payload.quantity < 1 ||
        operation.payload.quantity > current.quantity
      ) {
        issues.push(invalid('Removal quantity exceeds inventory.', '.quantity'));
      }
      break;
    }
    case 'add_status': {
      issues = exactKeys(payload, ['status_id', 'intensity', 'cause'], path, operation.operation_id);
      if (!validId(operation.payload.status_id)) {
        issues.push(invalid('Invalid status ID.', '.status_id'));
      }
      if (!['low', 'moderate', 'high', 'critical'].includes(operation.payload.intensity)) {
        issues.push(invalid('Invalid status intensity.', '.intensity'));
      }
      if (!validText(operation.payload.cause, 200)) {
        issues.push(invalid('Invalid status cause.', '.cause'));
      }
      break;
    }
    case 'remove_status': {
      issues = exactKeys(payload, ['status_id'], path, operation.operation_id);
      if (!state.statuses.some((status) => status.status_id === operation.payload.status_id)) {
        issues.push(invalid('Cannot remove a missing status.', '.status_id'));
      }
      break;
    }
    case 'start_quest': {
      issues = exactKeys(payload, ['quest_id', 'title', 'stage'], path, operation.operation_id);
      if (!validId(operation.payload.quest_id) || !validId(operation.payload.stage)) {
        issues.push(invalid('Invalid quest or stage ID.'));
      }
      if (!validText(operation.payload.title, 140)) {
        issues.push(invalid('Invalid quest title.', '.title'));
      }
      if (state.quests.some((quest) => quest.quest_id === operation.payload.quest_id)) {
        issues.push(invalid('Quest already exists.', '.quest_id'));
      }
      const questGraph =
        domainRules.questTransitions[operation.payload.quest_id];
      if (
        questGraph &&
        !Object.hasOwn(questGraph, operation.payload.stage)
      ) {
        issues.push(
          issue(
            'QUEST_INITIAL_STAGE_UNDECLARED',
            `${path}.stage`,
            'Initial quest stage is not declared for this quest.',
            operation.operation_id,
          ),
        );
      } else if (
        !questGraph &&
        domainRules.unknownQuestStagePolicy === 'reject'
      ) {
        issues.push(
          issue(
            'QUEST_UNDECLARED',
            `${path}.quest_id`,
            'Quest has no declared transition graph.',
            operation.operation_id,
          ),
        );
      }
      break;
    }
    case 'advance_quest': {
      issues = exactKeys(payload, ['quest_id', 'stage'], path, operation.operation_id);
      const quest = state.quests.find((item) => item.quest_id === operation.payload.quest_id);
      if (!quest || quest.status !== 'active') {
        issues.push(invalid('Only an active quest can advance.', '.quest_id'));
      }
      if (!validId(operation.payload.stage)) {
        issues.push(invalid('Invalid quest stage.', '.stage'));
      }
      const questGraph = quest
        ? domainRules.questTransitions[quest.quest_id]
        : undefined;
      const reachableStages = quest
        ? questGraph?.[quest.stage]
        : undefined;
      if (
        quest &&
        ((!reachableStages &&
          domainRules.unknownQuestStagePolicy === 'reject') ||
          (reachableStages &&
            !reachableStages.includes(operation.payload.stage)))
      ) {
        issues.push(
          issue(
            'QUEST_STAGE_TRANSITION',
            `${path}.stage`,
            reachableStages
              ? 'Quest cannot skip its declared stage transition.'
              : 'Quest stage has no declared transition graph.',
            operation.operation_id,
          ),
        );
      }
      break;
    }
    case 'complete_quest':
    case 'fail_quest': {
      issues = exactKeys(payload, ['quest_id'], path, operation.operation_id);
      const quest = state.quests.find((item) => item.quest_id === operation.payload.quest_id);
      if (!quest || quest.status !== 'active') {
        issues.push(invalid('Only an active quest can finish.', '.quest_id'));
      }
      break;
    }
    case 'create_memory': {
      issues = exactKeys(
        payload,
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
        path,
        operation.operation_id,
      );
      const candidate = operation.payload;
      const memoryType = String(candidate.memory_type);
      if (!['episodic', 'semantic_proposal'].includes(memoryType)) {
        issues.push(
          issue(
            memoryType === 'canonical'
              ? 'CANONICAL_AUTHORITY_REQUIRED'
              : 'PAYLOAD_VALUE',
            `${path}.memory_type`,
            'Evaluator memory type must be episodic or semantic_proposal.',
            operation.operation_id,
          ),
        );
      }
      if (
        !Array.isArray(candidate.participants) ||
        candidate.participants.length < 1 ||
        candidate.participants.length > 12 ||
        candidate.participants.some((id) => !validId(id))
      ) {
        issues.push(invalid('Invalid memory participants.', '.participants'));
      } else {
        const validParticipants = new Set([
          ...state.scene.present_character_ids,
          state.character_id,
          'user',
        ]);
        if (candidate.participants.some((id) => !validParticipants.has(id))) {
          issues.push(
            issue(
              'MEMORY_PARTICIPANT_SCOPE',
              `${path}.participants`,
              'Memory participant is not present in the interaction.',
              operation.operation_id,
            ),
          );
        }
      }
      if (!validText(candidate.event, EVALUATOR_MEMORY_EVENT_MAX_LENGTH)) {
        issues.push(invalid('Invalid memory event.', '.event'));
      }
      if (!validNullableText(candidate.emotional_meaning, 300)) {
        issues.push(invalid('Invalid emotional meaning.', '.emotional_meaning'));
      }
      if (!validNullableText(candidate.consequence, 300)) {
        issues.push(invalid('Invalid memory consequence.', '.consequence'));
      }
      if (!['low', 'medium', 'high', 'critical'].includes(candidate.importance)) {
        issues.push(invalid('Invalid memory importance.', '.importance'));
      }
      if (
        !Array.isArray(candidate.recall_cues) ||
        candidate.recall_cues.length < 1 ||
        candidate.recall_cues.length > EVALUATOR_MEMORY_RECALL_CUES_MAX ||
        candidate.recall_cues.some(
          (cue) => typeof cue !== 'string' ||
            cue.length < EVALUATOR_MEMORY_RECALL_CUE_MIN_LENGTH ||
            cue.length > EVALUATOR_MEMORY_RECALL_CUE_MAX_LENGTH,
        )
      ) {
        issues.push(invalid('Memory must contain 1–12 recall cues.', '.recall_cues'));
      }
      if (
        !isRecord(candidate.knowledge_scope) ||
        Object.keys(candidate.knowledge_scope).length === 0 ||
        Object.entries(candidate.knowledge_scope).some(
          ([actor, scope]) =>
            !validId(actor) ||
            !['full', 'partial', 'rumor', 'unknown'].includes(String(scope)),
        )
      ) {
        issues.push(invalid('Memory must have a knowledge scope.', '.knowledge_scope'));
      }
      break;
    }
    case 'update_memory': {
      issues = exactKeys(payload, ['memory_id', 'status', 'consequence', 'recall_cues'], path, operation.operation_id);
      if (!memories[operation.payload.memory_id]) {
        issues.push(invalid('Cannot update a missing memory.', '.memory_id'));
      }
      if (
        !EVALUATOR_MEMORY_STATUSES.includes(operation.payload.status)
      ) {
        issues.push(invalid('Invalid memory status.', '.status'));
      }
      if (!validNullableText(operation.payload.consequence, 300)) {
        issues.push(invalid('Invalid memory consequence.', '.consequence'));
      }
      if (
        !Array.isArray(operation.payload.recall_cues) ||
        operation.payload.recall_cues.length > EVALUATOR_MEMORY_RECALL_CUES_MAX ||
        operation.payload.recall_cues.some(
          (cue) => typeof cue !== 'string' ||
            cue.length < EVALUATOR_MEMORY_RECALL_CUE_MIN_LENGTH ||
            cue.length > EVALUATOR_MEMORY_RECALL_CUE_MAX_LENGTH,
        )
      ) {
        issues.push(invalid('Invalid recall cues.', '.recall_cues'));
      }
      break;
    }
    default: {
      const unsupported = operation as never;
      issues.push(issue('OPERATION_UNKNOWN', path, `Unsupported operation ${JSON.stringify(unsupported)}.`));
    }
  }
  return issues;
}

export interface DryRunResult {
  valid: boolean;
  candidateState?: RuntimeState;
  candidateMemories?: Record<StableId, MemoryEntry>;
  issues: ValidationIssue[];
}

function arraysEqual(left: StableId[], right: StableId[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

export function dryRunTransaction(
  aggregate: EngineAggregate,
  transaction: ValidatedTransaction,
  domainRules: DomainRulesConfig = defaultDomainRules,
): DryRunResult {
  const candidateState = deepClone(aggregate.head.state);
  const candidateMemories = deepClone(aggregate.head.memories);
  const issues: ValidationIssue[] = [];

  for (const operation of transaction.operations) {
    const operationIssues = validateOperationPayload(
      operation,
      candidateState,
      candidateMemories,
      domainRules,
    );
    if (operation.op === 'create_memory') {
      const memoryId = generatedMemoryId(
        transaction.transaction_id,
        operation.operation_id,
      );
      if (candidateMemories[memoryId]) {
        operationIssues.push(
          issue(
            'GENERATED_ID_COLLISION',
            `$.operations[${operation.operation_id}].operation_id`,
            `Generated memory ID ${memoryId} already exists.`,
            operation.operation_id,
          ),
        );
      }
    }
    issues.push(...operationIssues);
    if (operationIssues.length > 0) {
      continue;
    }
    try {
      applyOperationToDraft(
        candidateState,
        candidateMemories,
        operation,
        transaction,
        aggregate.records,
        domainRules,
      );
    } catch {
      issues.push(
        issue(
          'DRY_RUN_OPERATION_FAILED',
          `$.operations[${operation.operation_id}]`,
          'Operation could not be safely applied.',
          operation.operation_id,
        ),
      );
    }
  }

  issues.push(...assertRuntimeInvariants(candidateState, candidateMemories));
  return issues.length === 0
    ? { valid: true, candidateState, candidateMemories, issues }
    : { valid: false, issues };
}

export function validateEventProposal(
  proposal: unknown,
  aggregate: EngineAggregate,
  context: ProposalContext,
  domainRules: DomainRulesConfig = defaultDomainRules,
): ValidationReport {
  const shapeIssues = validateProposalEnvelope(
    proposal,
    context.allowAssistantOnlySource === true,
  );
  if (shapeIssues.length > 0) {
    return {
      valid: false,
      confidence_band: 'reject',
      minimum_confidence: 0,
      issues: shapeIssues,
    };
  }
  const candidate = proposal as EventProposal;
  const issues: ValidationIssue[] = [];
  if (
    context.expectedCharacterId !== aggregate.head.state.character_id ||
    candidate.character_id !== context.expectedCharacterId
  ) {
    issues.push(issue('CHARACTER_MISMATCH', '$.character_id', 'Proposal targets another character.'));
  }
  if (
    context.expectedBaseRevision !== aggregate.head.revision ||
    candidate.base_revision !== context.expectedBaseRevision
  ) {
    issues.push(issue('STALE_REVISION', '$.base_revision', 'Proposal was based on a stale revision.'));
  }
  if (
    context.expectedSourceMessageIds.at(-1) !==
      context.expectedAssistantMessageId ||
    (context.expectedAssistantMessageIds?.at(-1) ?? context.expectedAssistantMessageId) !==
      context.expectedAssistantMessageId ||
    (context.expectedAssistantMessageIds ?? [context.expectedAssistantMessageId]).some(
      (id) => !context.expectedSourceMessageIds.includes(id),
    ) ||
    !arraysEqual(
      candidate.source_message_ids,
      context.expectedSourceMessageIds,
    )
  ) {
    issues.push(
      issue(
        'SOURCE_MESSAGE_MISMATCH',
        '$.source_message_ids',
        'Proposal source IDs do not exactly match the trusted interaction window.',
      ),
    );
  }
  if (
    aggregate.records.some(
      (record) =>
        record.status !== 'superseded' &&
        record.proposal_id === candidate.proposal_id,
    ) ||
    aggregate.processed_proposal_ids?.includes(candidate.proposal_id)
  ) {
    issues.push(issue('PROPOSAL_REPLAY', '$.proposal_id', 'Proposal was already processed.'));
  }
  const eventIds = new Set<string>();
  const eventById = new Map(
    candidate.events.map((event) => [event.event_id, event]),
  );
  for (const [index, event] of candidate.events.entries()) {
    if (eventIds.has(event.event_id)) {
      issues.push(
        issue(
          'EVENT_DUPLICATE',
          `$.events[${index}].event_id`,
          'Event IDs must be unique inside a proposal.',
        ),
      );
    }
    eventIds.add(event.event_id);
    if (
      aggregate.records.some(
        (record) =>
          record.status !== 'superseded' &&
          (record.event_id === event.event_id ||
            record.event_ids?.includes(event.event_id)),
      ) ||
      aggregate.processed_event_ids?.includes(event.event_id)
    ) {
      issues.push(
        issue(
          'EVENT_REPLAY',
          `$.events[${index}].event_id`,
          'Event ID was already processed.',
        ),
      );
    }
    if (!domainRules.events.some((definition) => definition.id === event.event_type)) {
      issues.push(
        issue(
          'EVENT_UNKNOWN',
          `$.events[${index}].event_type`,
          'Event type is not declared by the domain ontology.',
        ),
      );
    }
    const definition = domainRules.events.find(
      (item) => item.id === event.event_type,
    );
    for (const requiredOperation of definition?.requiredOperations ?? []) {
      if (
        !candidate.operations.some(
          (operation) =>
            operation.source_event_id === event.event_id &&
            operation.op === requiredOperation,
        )
      ) {
        issues.push(
          issue(
            'EVENT_REQUIRED_OPERATION',
            `$.events[${index}]`,
            `Event requires ${requiredOperation}.`,
          ),
        );
      }
    }
    const requiredFlag =
      event.event_type === 'betrayal'
        ? 'major_unresolved_betrayal'
        : event.event_type === 'shared_vulnerability'
          ? 'shared_vulnerability'
          : null;
    if (
      requiredFlag &&
      !candidate.operations.some(
        (operation) =>
          operation.source_event_id === event.event_id &&
          operation.op === 'set_relationship_flag' &&
          operation.payload.flag_id === requiredFlag &&
          operation.payload.value === true,
      )
    ) {
      issues.push(
        issue(
          'RELATIONSHIP_FLAG_MEANING',
          `$.events[${index}]`,
          `Event must set ${requiredFlag}=true.`,
        ),
      );
    }
  }
  if (
    (candidate.events.length === 0) !==
    (candidate.operations.length === 0)
  ) {
    issues.push(
      issue(
        'NO_CHANGE_SHAPE',
        '$.events',
        'No-change requires both events and operations to be empty.',
      ),
    );
  }
  const sourceSet = new Set(context.expectedSourceMessageIds);
  const operationIds = new Set<string>();
  for (const operation of candidate.operations) {
    if (!OPERATION_NAMES.includes(operation.op)) {
      issues.push(issue('OPERATION_UNKNOWN', '$.operations', 'Unknown operation.', operation.operation_id));
      continue;
    }
    if (operationIds.has(operation.operation_id)) {
      issues.push(issue('OPERATION_DUPLICATE', '$.operations', 'Duplicate operation ID.', operation.operation_id));
    }
    operationIds.add(operation.operation_id);
    const sourceEvent = eventById.get(operation.source_event_id);
    if (!sourceEvent) {
      issues.push(
        issue(
          'OPERATION_EVENT_SCOPE',
          '$.operations',
          'Operation must reference an event from this proposal.',
          operation.operation_id,
        ),
      );
    } else {
      const definition = domainRules.events.find(
        (item) => item.id === sourceEvent.event_type,
      );
      if (definition && !definition.allowedOperations.includes(operation.op)) {
        issues.push(
          issue(
            'EVENT_OPERATION_FORBIDDEN',
            '$.operations',
            'Operation is not allowed for this event type.',
            operation.operation_id,
          ),
        );
      }
      if (
        operation.op === 'add_relationship_delta' &&
        definition &&
        Math.abs(operation.payload.delta) > definition.maxRelationshipDelta
      ) {
        issues.push(
          issue(
            'RELATIONSHIP_DELTA_SIGNIFICANCE',
            '$.operations',
            'Relationship delta exceeds the event significance limit.',
            operation.operation_id,
          ),
        );
      }
      if (
        operation.op === 'add_relationship_delta' &&
        !sourceEvent.witnesses.includes(candidate.character_id)
      ) {
        issues.push(
          issue(
            'RELATIONSHIP_WITNESS',
            '$.events',
            'Character did not witness the relationship event.',
            operation.operation_id,
          ),
        );
      }
      if (
        definition?.requiredWitnesses?.some(
          (witness) => !sourceEvent.witnesses.includes(witness),
        )
      ) {
        issues.push(
          issue(
            'EVENT_REQUIRED_WITNESS',
            '$.events',
            'Event is missing a required witness.',
            operation.operation_id,
          ),
        );
      }
    }
    if (operation.evidence_message_ids.some((id) => !sourceSet.has(id))) {
      issues.push(issue('EVIDENCE_SCOPE', '$.operations', 'Evidence is outside the interaction window.', operation.operation_id));
    }
  }
  const confidences = [
    ...candidate.events.map((event) => event.confidence),
    ...candidate.operations.map((operation) => operation.confidence),
  ];
  const minimumConfidence =
    confidences.length > 0 ? Math.min(...confidences) : 1;
  const confidenceBand =
    minimumConfidence >= CONFIDENCE_THRESHOLDS.autoCommit
      ? 'auto_commit'
      : minimumConfidence >= CONFIDENCE_THRESHOLDS.review
        ? 'review'
        : 'reject';
  const transaction: ValidatedTransaction = {
    schema_version: SCHEMA_VERSION,
    transaction_id: stableId('tx', candidate.proposal_id),
    proposal_id: candidate.proposal_id,
    character_id: candidate.character_id,
    base_revision: candidate.base_revision,
    source_message_id: context.expectedAssistantMessageId,
    source_message_ids: [...context.expectedSourceMessageIds],
    assistant_message_ids: [
      ...(context.expectedAssistantMessageIds ?? [context.expectedAssistantMessageId]),
    ],
    events: structuredClone(candidate.events),
    event_id:
      candidate.events[0]?.event_id ??
      stableId('event_no_change', candidate.proposal_id),
    event_type: candidate.events[0]?.event_type ?? 'no_change',
    policy: 'all_or_nothing',
    operations: structuredClone(candidate.operations),
    created_at: new Date().toISOString(),
  };
  if (issues.length === 0) {
    issues.push(
      ...dryRunTransaction(aggregate, transaction, domainRules).issues,
    );
  }
  return {
    valid: issues.length === 0,
    confidence_band: confidenceBand,
    minimum_confidence: minimumConfidence,
    issues,
    ...(issues.length === 0 ? { transaction } : {}),
  };
}

export { assertRuntimeInvariants } from './invariants.js';
