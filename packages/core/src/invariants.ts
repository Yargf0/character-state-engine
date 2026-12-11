import {
  type MemoryEntry,
  type RuntimeState,
  type ValidationIssue,
} from '@character-state-engine/contracts';
import { relationshipIssues } from './relationship-model-v2.js';

function issue(code: string, path: string, message: string): ValidationIssue {
  return { code, path, message };
}

export function assertRuntimeInvariants(
  state: RuntimeState,
  memories: Record<string, MemoryEntry>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const problem of relationshipIssues(state.relationship)) {
    issues.push(issue(
      'INVARIANT_RELATIONSHIP',
      `$.relationship.${problem}`,
      'Canonical relationship value is invalid.',
    ));
  }
  const itemIds = state.inventory.map((item) => item.item_id);
  if (new Set(itemIds).size !== itemIds.length || state.inventory.some((item) => item.quantity < 1)) {
    issues.push(issue('INVARIANT_INVENTORY', '$.inventory', 'Items must be unique and positive.'));
  }
  const statusIds = state.statuses.map((status) => status.status_id);
  if (new Set(statusIds).size !== statusIds.length) {
    issues.push(issue('INVARIANT_STATUS', '$.statuses', 'Statuses must be unique.'));
  }
  const questIds = state.quests.map((quest) => quest.quest_id);
  if (new Set(questIds).size !== questIds.length) {
    issues.push(issue('INVARIANT_QUEST', '$.quests', 'Quests must be unique.'));
  }
  for (const [memoryId, memory] of Object.entries(memories)) {
    if (memory.memory_id !== memoryId) {
      issues.push(issue('INVARIANT_MEMORY_ID', `$.memories.${memoryId}`, 'Memory key and memory_id must match.'));
    }
    if (memory.character_id !== state.character_id) {
      issues.push(issue('INVARIANT_MEMORY_SCOPE', `$.memories.${memoryId}`, 'Memory belongs to another character.'));
    }
    if (memory.memory_type === 'canonical' && !memory.provenance) {
      issues.push(issue('INVARIANT_CANONICAL_PROVENANCE', `$.memories.${memoryId}.provenance`, 'Canonical memory requires provenance.'));
    }
  }
  return issues;
}
