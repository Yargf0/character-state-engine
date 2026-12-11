import {
  SCHEMA_VERSION,
  type CommitRecord,
  type DomainRulesConfig,
  type MemoryEntry,
  type Operation,
  type RelationshipConfig,
  type RuntimeState,
  type StableId,
  type ValidatedTransaction,
} from '@character-state-engine/contracts';
import { defaultDomainRules } from './domain.js';
import { assertRuntimeInvariants } from './invariants.js';
import { applyRuntimeRelationshipDelta } from './relationship-dynamics.js';
import { setDeclaredRelationshipStatus } from './relationship-model-v2.js';
import { assertNever, deepClone, stableId } from './utils.js';

export interface ReducedState {
  state: RuntimeState;
  memories: Record<StableId, MemoryEntry>;
}

function advanceClock(time: string, minutes: number): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time);
  const current = match ? Number(match[1]) * 60 + Number(match[2]) : 0;
  const next = (current + minutes) % 1440;
  return `${Math.floor(next / 60).toString().padStart(2, '0')}:${(next % 60)
    .toString()
    .padStart(2, '0')}`;
}

export function generatedMemoryId(
  transactionId: StableId,
  operationId: StableId,
): StableId {
  return stableId('mem', `${transactionId}_${operationId}`);
}

export function applyOperationToDraft(
  state: RuntimeState,
  memories: Record<StableId, MemoryEntry>,
  operation: Operation,
  transaction: ValidatedTransaction,
  records: CommitRecord[],
  domainRules: DomainRulesConfig = defaultDomainRules,
): void {
  switch (operation.op) {
      case 'add_relationship_delta': {
        const metric = operation.payload.scale;
        const domainModifier = operation.payload.delta >= 0
          ? domainRules.relationshipModifiers.positive
          : domainRules.relationshipModifiers.negative;
        const sourceEvent = transaction.events.find(
          (event) => event.event_id === operation.source_event_id,
        );
        const major = domainRules.events.some(
          (definition) =>
            definition.id === sourceEvent?.event_type &&
            definition.significance === 'major',
        );
        applyRuntimeRelationshipDelta(
          state.relationship,
          metric,
          operation.payload.delta * domainModifier,
          operation.payload.novelty_key,
          operation.source_event_id,
          operation.operation_id,
          major,
        );
        break;
      }
      case 'set_emotion':
        state.emotion = deepClone(operation.payload);
        break;
      case 'set_goal':
        state.goals[operation.payload.horizon] = operation.payload.goal;
        break;
      case 'set_behavior':
        state.behavior = {
          ...state.behavior,
          ...deepClone(operation.payload),
        };
        break;
      case 'set_relationship_flag':
        {
          state.relationship.explicit_flags[operation.payload.flag_id] = operation.payload.value;
          if (!state.relationship.flag_evidence_event_ids.includes(operation.source_event_id)) {
            state.relationship.flag_evidence_event_ids.push(operation.source_event_id);
          }
        }
        break;
      case 'set_relationship_status':
        setDeclaredRelationshipStatus(
          state.relationship,
          operation.payload.declared_status,
          operation.payload.custom_status,
          'explicit_fact',
          operation.confidence,
          [operation.source_event_id],
        );
        break;
      case 'set_location':
        state.scene.location_id = operation.payload.location_id;
        break;
      case 'set_time':
        state.scene.time = operation.payload.time;
        break;
      case 'advance_time':
        state.scene.time = advanceClock(state.scene.time, operation.payload.minutes);
        break;
      case 'set_scene_danger':
        state.scene.danger = operation.payload.danger;
        state.scene.danger_cause = operation.payload.danger_cause;
        break;
      case 'set_world_flag':
        state.world.flags[operation.payload.flag_id] = operation.payload.value;
        break;
      case 'add_item': {
        const existing = state.inventory.find(
          (item) => item.item_id === operation.payload.item_id,
        );
        if (existing) {
          existing.quantity += operation.payload.quantity;
          existing.condition = operation.payload.condition;
        } else {
          state.inventory.push(deepClone(operation.payload));
        }
        break;
      }
      case 'remove_item': {
        const existing = state.inventory.find(
          (item) => item.item_id === operation.payload.item_id,
        );
        if (existing) {
          existing.quantity -= operation.payload.quantity;
          if (existing.quantity === 0) {
            state.inventory = state.inventory.filter(
              (item) => item.item_id !== operation.payload.item_id,
            );
          }
        }
        break;
      }
      case 'add_status':
        state.statuses = state.statuses.filter(
          (status) => status.status_id !== operation.payload.status_id,
        );
        state.statuses.push(deepClone(operation.payload));
        break;
      case 'remove_status':
        state.statuses = state.statuses.filter(
          (status) => status.status_id !== operation.payload.status_id,
        );
        break;
      case 'start_quest':
        state.quests.push({
          ...deepClone(operation.payload),
          status: 'active',
        });
        break;
      case 'advance_quest': {
        const quest = state.quests.find(
          (item) => item.quest_id === operation.payload.quest_id,
        );
        if (quest) {
          quest.stage = operation.payload.stage;
        }
        break;
      }
      case 'complete_quest':
      case 'fail_quest': {
        const quest = state.quests.find(
          (item) => item.quest_id === operation.payload.quest_id,
        );
        if (quest) {
          quest.status = operation.op === 'complete_quest' ? 'completed' : 'failed';
        }
        break;
      }
      case 'create_memory': {
        const memoryId = generatedMemoryId(
          transaction.transaction_id,
          operation.operation_id,
        );
        memories[memoryId] = {
          schema_version: SCHEMA_VERSION,
          memory_id: memoryId,
          character_id: state.character_id,
          memory_type:
            operation.payload.memory_type === 'semantic_proposal'
              ? 'semantic'
              : operation.payload.memory_type,
          status:
            operation.payload.memory_type === 'semantic_proposal'
              ? 'proposed'
              : 'accepted',
          participants: [...operation.payload.participants],
          event: operation.payload.event,
          emotional_meaning: operation.payload.emotional_meaning,
          consequence: operation.payload.consequence,
          knowledge_scope: { ...operation.payload.knowledge_scope },
          importance: operation.payload.importance,
          salience: operation.payload.importance === 'critical' ? 1 : operation.payload.importance === 'high' ? 0.8 : operation.payload.importance === 'medium' ? 0.5 : 0.25,
          recall_cues: [...operation.payload.recall_cues],
          source_event_ids: [operation.source_event_id],
          occurred_at: {
            message_id: transaction.source_message_id,
            world_time: state.scene.time,
          },
          created_revision: state.revision + 1,
          last_recalled_revision: null,
          recall_count: 0,
          supersedes: [],
        };
        break;
      }
      case 'update_memory': {
        const memory = memories[operation.payload.memory_id];
        if (memory) {
          memory.status = operation.payload.status;
          memory.consequence = operation.payload.consequence;
          memory.recall_cues = [...operation.payload.recall_cues];
        }
        break;
      }
      default:
        assertNever(operation);
  }
}

export function finalizeTransactionDraft(
  state: RuntimeState,
  _memories: Record<StableId, MemoryEntry>,
  transaction: ValidatedTransaction,
  _relationshipConfig: RelationshipConfig,
): void {
  state.revision += 1;
  state.last_processed_message_id = transaction.source_message_id;
}

export function applyTransaction(
  currentState: RuntimeState,
  currentMemories: Record<StableId, MemoryEntry>,
  transaction: ValidatedTransaction,
  relationshipConfig: RelationshipConfig,
  records: CommitRecord[],
  domainRules: DomainRulesConfig = defaultDomainRules,
): ReducedState {
  const state = deepClone(currentState);
  const memories = deepClone(currentMemories);
  if (
    state.emotion.expires_after_turns !== null &&
    state.emotion.expires_after_turns > 0
  ) {
    state.emotion.expires_after_turns -= 1;
    if (state.emotion.expires_after_turns === 0) {
      state.emotion = {
        primary: 'neutral',
        secondary: null,
        intensity: 'none',
        cause: null,
        expires_after_turns: null,
      };
    }
  }
  for (const operation of transaction.operations) {
    applyOperationToDraft(
      state,
      memories,
      operation,
      transaction,
      records,
      domainRules,
    );
  }
  finalizeTransactionDraft(state, memories, transaction, relationshipConfig);
  const invariantIssues = assertRuntimeInvariants(state, memories);
  if (invariantIssues.length > 0) {
    throw new Error(
      `Reducer invariant failure: ${invariantIssues.map((item) => item.code).join(', ')}`,
    );
  }
  return { state, memories };
}
