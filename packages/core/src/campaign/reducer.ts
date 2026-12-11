import {
  CAMPAIGN_SCHEMA_VERSION,
  type Campaign,
  type CampaignRuntimeState,
  type CampaignTransaction,
  type StableId,
} from '@character-state-engine/contracts';
import { deepClone } from '../utils.js';

export class CampaignRuleError extends Error {
  constructor(
    readonly code: string,
    readonly path: string,
    message: string,
    readonly operationId?: StableId,
  ) {
    super(message);
  }
}

const requireText = (
  value: string,
  maximum: number,
  path: string,
  operationId: StableId,
): string => {
  const result = value.trim();
  if (!result || result.length > maximum) {
    throw new CampaignRuleError(
      'CAMPAIGN_TEXT_INVALID',
      path,
      `Text must contain 1-${maximum} characters.`,
      operationId,
    );
  }
  return result;
};

const sourceEvent = (
  transaction: CampaignTransaction,
  eventId: StableId,
  operationId: StableId,
): StableId => {
  if (!transaction.events.some((event) => event.event_id === eventId)) {
    throw new CampaignRuleError(
      'CAMPAIGN_SOURCE_EVENT_MISSING',
      '$.operations[].source_event_id',
      'Operation source_event_id must reference this transaction.',
      operationId,
    );
  }
  return eventId;
};

const participantSet = (campaign: Campaign): Set<StableId> =>
  new Set(Object.keys(campaign.participants));

function requireParticipants(
  values: StableId[],
  participants: Set<StableId>,
  path: string,
  operationId: StableId,
): void {
  const missing = values.find((value) => !participants.has(value));
  if (missing) {
    throw new CampaignRuleError(
      'CAMPAIGN_PARTICIPANT_MISSING',
      path,
      `Unknown campaign participant: ${missing}.`,
      operationId,
    );
  }
}

const objectiveTransitions: Record<string, string[]> = {
  locked: ['available', 'abandoned'],
  available: ['active', 'failed', 'abandoned'],
  active: ['completed', 'failed', 'abandoned'],
  completed: [],
  failed: [],
  abandoned: [],
};

export function applyCampaignTransaction(
  input: CampaignRuntimeState,
  transaction: CampaignTransaction,
  campaign: Campaign,
): CampaignRuntimeState {
  const state = deepClone(input);
  state.trackers ??= {};
  state.tracker_triggers ??= {};
  const participants = participantSet(campaign);
  for (const operation of transaction.operations) {
    sourceEvent(transaction, operation.source_event_id, operation.operation_id);
    switch (operation.op) {
      case 'set_campaign_flag': {
        if (
          typeof operation.payload.value === 'string' &&
          operation.payload.value.length > 500
        ) {
          throw new CampaignRuleError(
            'CAMPAIGN_FLAG_VALUE_TOO_LONG',
            '$.operations[].payload.value',
            'String campaign flags are limited to 500 characters.',
            operation.operation_id,
          );
        }
        state.world.flags[operation.payload.flag_id] = operation.payload.value;
        break;
      }
      case 'set_location_state': {
        state.world.locations[operation.payload.location_id] = requireText(
          operation.payload.state,
          300,
          '$.operations[].payload.state',
          operation.operation_id,
        );
        break;
      }
      case 'add_objective': {
        const objective = deepClone(operation.payload.objective);
        if (state.objectives[objective.objective_id]) {
          throw new CampaignRuleError(
            'CAMPAIGN_OBJECTIVE_EXISTS',
            '$.operations[].payload.objective.objective_id',
            'Objective already exists.',
            operation.operation_id,
          );
        }
        if (
          objective.parent_id &&
          !state.objectives[objective.parent_id]
        ) {
          throw new CampaignRuleError(
            'CAMPAIGN_OBJECTIVE_PARENT_MISSING',
            '$.operations[].payload.objective.parent_id',
            'Objective parent does not exist.',
            operation.operation_id,
          );
        }
        if (
          objective.parent_id === objective.objective_id ||
          objective.prerequisite_ids.includes(objective.objective_id)
        ) {
          throw new CampaignRuleError(
            'CAMPAIGN_OBJECTIVE_CYCLE',
            '$.operations[].payload.objective',
            'Objective cannot reference itself.',
            operation.operation_id,
          );
        }
        const missing = objective.prerequisite_ids.find(
          (id) => !state.objectives[id],
        );
        if (missing) {
          throw new CampaignRuleError(
            'CAMPAIGN_OBJECTIVE_PREREQUISITE_MISSING',
            '$.operations[].payload.objective.prerequisite_ids',
            `Objective prerequisite does not exist: ${missing}.`,
            operation.operation_id,
          );
        }
        objective.title = requireText(
          objective.title,
          140,
          '$.operations[].payload.objective.title',
          operation.operation_id,
        );
        objective.description = objective.description.trim().slice(0, 1000);
        state.objectives[objective.objective_id] = objective;
        break;
      }
      case 'set_objective_status': {
        const objective = state.objectives[operation.payload.objective_id];
        if (!objective) {
          throw new CampaignRuleError(
            'CAMPAIGN_OBJECTIVE_MISSING',
            '$.operations[].payload.objective_id',
            'Objective does not exist.',
            operation.operation_id,
          );
        }
        if (objective.status !== operation.payload.status) {
          const allowed = objectiveTransitions[objective.status] ?? [];
          if (!allowed.includes(operation.payload.status)) {
            throw new CampaignRuleError(
              'CAMPAIGN_OBJECTIVE_TRANSITION_INVALID',
              '$.operations[].payload.status',
              `${objective.status} cannot transition to ${operation.payload.status}.`,
              operation.operation_id,
            );
          }
        }
        if (['active', 'completed'].includes(operation.payload.status)) {
          const blocked = objective.prerequisite_ids.find(
            (id) => state.objectives[id]?.status !== 'completed',
          );
          if (blocked) {
            throw new CampaignRuleError(
              'CAMPAIGN_OBJECTIVE_PREREQUISITE_INCOMPLETE',
              '$.operations[].payload.status',
              `Prerequisite is not completed: ${blocked}.`,
              operation.operation_id,
            );
          }
        }
        if (
          operation.payload.status === 'completed' &&
          objective.completion_policy === 'all_children'
        ) {
          const incomplete = Object.values(state.objectives).find(
            (candidate) =>
              candidate.parent_id === objective.objective_id &&
              candidate.status !== 'completed',
          );
          if (incomplete) {
            throw new CampaignRuleError(
              'CAMPAIGN_OBJECTIVE_CHILD_INCOMPLETE',
              '$.operations[].payload.status',
              `Child objective is not completed: ${incomplete.objective_id}.`,
              operation.operation_id,
            );
          }
        }
        objective.status = operation.payload.status;
        if (
          operation.payload.status === 'completed' &&
          !objective.evidence_event_ids.includes(operation.source_event_id)
        ) {
          objective.evidence_event_ids.push(operation.source_event_id);
        }
        break;
      }
      case 'register_item': {
        const item = deepClone(operation.payload.item);
        if (state.items[item.item_id]) {
          throw new CampaignRuleError(
            'CAMPAIGN_ITEM_EXISTS',
            '$.operations[].payload.item.item_id',
            'Item already exists.',
            operation.operation_id,
          );
        }
        const owners = Object.keys(item.holdings);
        if (
          owners.length === 0 ||
          Object.values(item.holdings).some(
            (quantity) => !Number.isInteger(quantity) || quantity <= 0,
          )
        ) {
          throw new CampaignRuleError(
            'CAMPAIGN_ITEM_HOLDINGS_INVALID',
            '$.operations[].payload.item.holdings',
            'Item holdings must contain positive integer quantities.',
            operation.operation_id,
          );
        }
        requireParticipants(
          owners,
          participants,
          '$.operations[].payload.item.holdings',
          operation.operation_id,
        );
        item.name = requireText(
          item.name,
          100,
          '$.operations[].payload.item.name',
          operation.operation_id,
        );
        state.items[item.item_id] = item;
        break;
      }
      case 'transfer_item': {
        const item = state.items[operation.payload.item_id];
        if (!item) {
          throw new CampaignRuleError(
            'CAMPAIGN_ITEM_MISSING',
            '$.operations[].payload.item_id',
            'Item does not exist.',
            operation.operation_id,
          );
        }
        requireParticipants(
          [
            operation.payload.from_owner_id,
            operation.payload.to_owner_id,
          ],
          participants,
          '$.operations[].payload',
          operation.operation_id,
        );
        if (
          !Number.isInteger(operation.payload.quantity) ||
          operation.payload.quantity <= 0
        ) {
          throw new CampaignRuleError(
            'CAMPAIGN_TRANSFER_QUANTITY_INVALID',
            '$.operations[].payload.quantity',
            'Transfer quantity must be a positive integer.',
            operation.operation_id,
          );
        }
        const available =
          item.holdings[operation.payload.from_owner_id] ?? 0;
        if (available < operation.payload.quantity) {
          throw new CampaignRuleError(
            'CAMPAIGN_TRANSFER_INSUFFICIENT',
            '$.operations[].payload.quantity',
            'Source owner does not hold enough quantity.',
            operation.operation_id,
          );
        }
        const remaining = available - operation.payload.quantity;
        if (remaining === 0) {
          delete item.holdings[operation.payload.from_owner_id];
        } else {
          item.holdings[operation.payload.from_owner_id] = remaining;
        }
        item.holdings[operation.payload.to_owner_id] =
          (item.holdings[operation.payload.to_owner_id] ?? 0) +
          operation.payload.quantity;
        break;
      }
      case 'assert_world_fact': {
        if (state.facts[operation.payload.fact_id]) {
          throw new CampaignRuleError(
            'CAMPAIGN_FACT_EXISTS',
            '$.operations[].payload.fact_id',
            'World fact already exists.',
            operation.operation_id,
          );
        }
        state.facts[operation.payload.fact_id] = {
          fact_id: operation.payload.fact_id,
          proposition: requireText(
            operation.payload.proposition,
            500,
            '$.operations[].payload.proposition',
            operation.operation_id,
          ),
          subject_ids: [...new Set(operation.payload.subject_ids)],
          confidence: operation.payload.confidence,
          source_event_ids: [operation.source_event_id],
          source_refs: deepClone(operation.evidence_source_refs),
          valid_from_revision: state.revision + 1,
          invalidated_at_revision: null,
        };
        break;
      }
      case 'invalidate_world_fact': {
        const fact = state.facts[operation.payload.fact_id];
        if (!fact || fact.invalidated_at_revision !== null) {
          throw new CampaignRuleError(
            'CAMPAIGN_FACT_MISSING',
            '$.operations[].payload.fact_id',
            'Active world fact does not exist.',
            operation.operation_id,
          );
        }
        fact.invalidated_at_revision = state.revision + 1;
        break;
      }
      case 'set_character_belief': {
        if (state.beliefs[operation.payload.belief_id]) {
          throw new CampaignRuleError(
            'CAMPAIGN_BELIEF_EXISTS',
            '$.operations[].payload.belief_id',
            'Character belief already exists.',
            operation.operation_id,
          );
        }
        requireParticipants(
          [operation.payload.knower_id],
          participants,
          '$.operations[].payload.knower_id',
          operation.operation_id,
        );
        if (
          operation.payload.fact_id &&
          !state.facts[operation.payload.fact_id]
        ) {
          throw new CampaignRuleError(
            'CAMPAIGN_BELIEF_FACT_MISSING',
            '$.operations[].payload.fact_id',
            'Referenced world fact does not exist.',
            operation.operation_id,
          );
        }
        state.beliefs[operation.payload.belief_id] = {
          ...deepClone(operation.payload),
          proposition: requireText(
            operation.payload.proposition,
            500,
            '$.operations[].payload.proposition',
            operation.operation_id,
          ),
          source_event_ids: [operation.source_event_id],
          source_refs: deepClone(operation.evidence_source_refs),
          valid_from_revision: state.revision + 1,
          invalidated_at_revision: null,
        };
        break;
      }
      case 'invalidate_character_belief': {
        const belief = state.beliefs[operation.payload.belief_id];
        if (!belief || belief.invalidated_at_revision !== null) {
          throw new CampaignRuleError(
            'CAMPAIGN_BELIEF_MISSING',
            '$.operations[].payload.belief_id',
            'Active belief does not exist.',
            operation.operation_id,
          );
        }
        belief.invalidated_at_revision = state.revision + 1;
        break;
      }
      case 'create_unresolved_thread': {
        if (state.unresolved_threads[operation.payload.thread_id]) {
          throw new CampaignRuleError(
            'CAMPAIGN_THREAD_EXISTS',
            '$.operations[].payload.thread_id',
            'Unresolved thread already exists.',
            operation.operation_id,
          );
        }
        requireParticipants(
          operation.payload.participant_ids,
          participants,
          '$.operations[].payload.participant_ids',
          operation.operation_id,
        );
        state.unresolved_threads[operation.payload.thread_id] = {
          thread_id: operation.payload.thread_id,
          title: requireText(
            operation.payload.title,
            140,
            '$.operations[].payload.title',
            operation.operation_id,
          ),
          description: requireText(
            operation.payload.description,
            1000,
            '$.operations[].payload.description',
            operation.operation_id,
          ),
          status: 'open',
          urgency: operation.payload.urgency,
          participant_ids: [...new Set(operation.payload.participant_ids)],
          source_event_ids: [operation.source_event_id],
          resolution_event_ids: [],
        };
        break;
      }
      case 'resolve_unresolved_thread': {
        const thread =
          state.unresolved_threads[operation.payload.thread_id];
        if (!thread || thread.status !== 'open') {
          throw new CampaignRuleError(
            'CAMPAIGN_THREAD_MISSING',
            '$.operations[].payload.thread_id',
            'Open unresolved thread does not exist.',
            operation.operation_id,
          );
        }
        thread.status = 'resolved';
        thread.resolution_event_ids.push(operation.source_event_id);
        break;
      }
      case 'expire_unresolved_thread': {
        const thread =
          state.unresolved_threads[operation.payload.thread_id];
        if (!thread || thread.status !== 'open') {
          throw new CampaignRuleError(
            'CAMPAIGN_THREAD_NOT_OPEN',
            '$.operations[].payload.thread_id',
            'Only an open thread can expire.',
            operation.operation_id,
          );
        }
        thread.status = 'expired';
        thread.resolution_event_ids.push(operation.source_event_id);
        break;
      }
    }
  }
  state.schema_version = CAMPAIGN_SCHEMA_VERSION;
  state.revision += 1;
  return state;
}

export function assertCampaignInvariants(
  state: CampaignRuntimeState,
  campaign: Campaign,
  expectedBranchId: StableId = state.branch_id,
): string[] {
  const errors: string[] = [];
  const participants = participantSet(campaign);
  if (
    state.campaign_id !== campaign.campaign_id ||
    state.branch_id !== expectedBranchId
  ) {
    errors.push('CAMPAIGN_SCOPE_MISMATCH');
  }
  for (const [id, objective] of Object.entries(state.objectives)) {
    if (id !== objective.objective_id) {
      errors.push('CAMPAIGN_OBJECTIVE_KEY_MISMATCH');
    }
    if (
      objective.parent_id &&
      !state.objectives[objective.parent_id]
    ) {
      errors.push('CAMPAIGN_OBJECTIVE_PARENT_MISSING');
    }
    if (
      objective.prerequisite_ids.some(
        (prerequisite) => !state.objectives[prerequisite],
      )
    ) {
      errors.push('CAMPAIGN_OBJECTIVE_PREREQUISITE_MISSING');
    }
  }
  const visiting = new Set<StableId>();
  const visited = new Set<StableId>();
  const visit = (id: StableId): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    const objective = state.objectives[id];
    const linked = objective
      ? [
          ...(objective.parent_id ? [objective.parent_id] : []),
          ...objective.prerequisite_ids,
        ]
      : [];
    const cyclic = linked.some(visit);
    visiting.delete(id);
    visited.add(id);
    return cyclic;
  };
  if (Object.keys(state.objectives).some(visit)) {
    errors.push('CAMPAIGN_OBJECTIVE_CYCLE');
  }
  for (const [id, item] of Object.entries(state.items)) {
    if (
      id !== item.item_id ||
      Object.entries(item.holdings).some(
        ([owner, quantity]) =>
          !participants.has(owner) ||
          !Number.isInteger(quantity) ||
          quantity <= 0,
      )
    ) {
      errors.push('CAMPAIGN_ITEM_INVARIANT');
    }
  }
  for (const [id, belief] of Object.entries(state.beliefs)) {
    if (
      id !== belief.belief_id ||
      !participants.has(belief.knower_id) ||
      (belief.fact_id !== null && !state.facts[belief.fact_id])
    ) {
      errors.push('CAMPAIGN_BELIEF_INVARIANT');
    }
  }
  for (const thread of Object.values(state.unresolved_threads)) {
    if (thread.participant_ids.some((id) => !participants.has(id))) {
      errors.push('CAMPAIGN_THREAD_PARTICIPANT_MISSING');
    }
  }
  return [...new Set(errors)];
}
