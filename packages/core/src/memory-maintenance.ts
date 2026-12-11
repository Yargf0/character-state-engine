import {
  SCHEMA_VERSION,
  type MemoryDuplicateCluster,
  type MemoryEntry,
  type MemoryMergePreview,
  type MemoryRetention,
  type StableId,
} from '@character-state-engine/contracts';
import { deepClone, stableId } from './utils.js';

function normalizedText(memory: MemoryEntry): string {
  return [memory.event, memory.emotional_meaning, memory.consequence]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function terms(memory: MemoryEntry): Set<string> {
  return new Set(normalizedText(memory).split(/\s+/).filter((term) => term.length > 2));
}

function overlap(left: Set<string>, right: Set<string>): number {
  const union = new Set([...left, ...right]);
  if (!union.size) return 0;
  return [...left].filter((term) => right.has(term)).length / union.size;
}

export function findMemoryDuplicateClusters(
  memories: Record<StableId, MemoryEntry>,
): MemoryDuplicateCluster[] {
  const values = Object.values(memories)
    .filter((memory) => !['rejected', 'invalidated', 'superseded'].includes(memory.status))
    .sort((left, right) => left.memory_id.localeCompare(right.memory_id));
  const parent = new Map(values.map((memory) => [memory.memory_id, memory.memory_id]));
  const reasons = new Map<StableId, Set<MemoryDuplicateCluster['reason_codes'][number]>>();
  const root = (id: StableId): StableId => {
    const current = parent.get(id) ?? id;
    if (current === id) return id;
    const resolved = root(current);
    parent.set(id, resolved);
    return resolved;
  };
  const join = (
    left: StableId,
    right: StableId,
    reason: MemoryDuplicateCluster['reason_codes'][number],
  ) => {
    const leftRoot = root(left);
    const rightRoot = root(right);
    if (leftRoot === rightRoot) {
      reasons.set(leftRoot, new Set([...(reasons.get(leftRoot) ?? []), reason]));
      return;
    }
    const canonical = leftRoot.localeCompare(rightRoot) <= 0 ? leftRoot : rightRoot;
    const replaced = canonical === leftRoot ? rightRoot : leftRoot;
    parent.set(replaced, canonical);
    reasons.set(canonical, new Set([
      ...(reasons.get(leftRoot) ?? []),
      ...(reasons.get(rightRoot) ?? []),
      reason,
    ]));
    reasons.delete(replaced);
  };
  for (let leftIndex = 0; leftIndex < values.length; leftIndex += 1) {
    const left = values[leftIndex]!;
    for (let rightIndex = leftIndex + 1; rightIndex < values.length; rightIndex += 1) {
      const right = values[rightIndex]!;
      if (
        left.character_id !== right.character_id ||
        (left.campaign_id ?? null) !== (right.campaign_id ?? null) ||
        (left.branch_id ?? null) !== (right.branch_id ?? null)
      ) continue;
      const sameText = normalizedText(left) === normalizedText(right);
      const sharedSource = left.source_event_ids.some((id) => right.source_event_ids.includes(id));
      const highOverlap = overlap(terms(left), terms(right)) >= 0.82;
      if (sameText) join(left.memory_id, right.memory_id, 'normalized_text');
      else if (sharedSource) join(left.memory_id, right.memory_id, 'shared_source');
      else if (highOverlap) join(left.memory_id, right.memory_id, 'high_overlap');
    }
  }
  const groups = new Map<StableId, StableId[]>();
  values.forEach((memory) => {
    const group = root(memory.memory_id);
    groups.set(group, [...(groups.get(group) ?? []), memory.memory_id]);
  });
  return [...groups.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([group, ids]) => ({
      cluster_id: stableId('memory_cluster', ids.join(':')),
      memory_ids: ids.sort(),
      reason_codes: [...(reasons.get(root(group)) ?? [])].sort(),
    }));
}

const retentionOrder: MemoryRetention[] = ['normal', 'pinned', 'protected', 'never_compact'];
const importanceOrder: MemoryEntry['importance'][] = ['low', 'medium', 'high', 'critical'];
const knowledgeOrder = ['unknown', 'rumor', 'partial', 'full'] as const;

export function previewMemoryMerge(
  source: MemoryEntry[],
  revision: number,
): MemoryMergePreview {
  if (source.length < 2) throw new Error('MEMORY_MERGE_REQUIRES_MULTIPLE');
  const sorted = [...source].sort((left, right) => left.memory_id.localeCompare(right.memory_id));
  const first = sorted[0]!;
  if (sorted.some((memory) =>
    memory.character_id !== first.character_id ||
    (memory.campaign_id ?? null) !== (first.campaign_id ?? null) ||
    (memory.branch_id ?? null) !== (first.branch_id ?? null)
  )) throw new Error('MEMORY_MERGE_SCOPE_MISMATCH');
  const warnings: string[] = [];
  if (new Set(sorted.map((memory) => memory.memory_type)).size > 1) {
    warnings.push('MEMORY_MERGE_MIXED_TYPES');
  }
  const sharedSourceEvent = first.source_event_ids.some((eventId) =>
    sorted.every((memory) => memory.source_event_ids.includes(eventId)),
  );
  const sharedSourceMessage = sorted.every(
    (memory) => memory.occurred_at.message_id === first.occurred_at.message_id,
  );
  if (!sharedSourceEvent && !sharedSourceMessage) {
    // Similarity proposes candidates only. A manual author can still merge
    // them, but the preview must expose that provenance does not prove identity.
    warnings.push('MEMORY_MERGE_NO_SHARED_PROVENANCE');
  }
  const knowledgeActors = new Set(sorted.flatMap((memory) => Object.keys(memory.knowledge_scope)));
  const knowledgeScope = Object.fromEntries([...knowledgeActors].map((actor) => {
    const rank = Math.min(...sorted.map((memory) =>
      knowledgeOrder.indexOf(memory.knowledge_scope[actor] ?? 'unknown')));
    return [actor, knowledgeOrder[Math.max(0, rank)]!];
  }));
  const strongestRetention = sorted.reduce<MemoryRetention>((result, memory) =>
    retentionOrder.indexOf(memory.retention ?? 'normal') > retentionOrder.indexOf(result)
      ? memory.retention ?? 'normal'
      : result, 'normal');
  const strongestImportance = sorted.reduce<MemoryEntry['importance']>((result, memory) =>
    importanceOrder.indexOf(memory.importance) > importanceOrder.indexOf(result)
      ? memory.importance
      : result, 'low');
  const idSeed = sorted.map((memory) => memory.memory_id).join(':');
  const merged: MemoryEntry = {
    ...deepClone(first),
    schema_version: SCHEMA_VERSION,
    memory_id: stableId('memory_merged', `${idSeed}:${revision}`),
    status: sorted.every((memory) => memory.status === 'consolidated')
      ? 'consolidated'
      : sorted.some((memory) => ['accepted', 'active', 'consolidated'].includes(memory.status))
        ? 'accepted'
        : 'proposed',
    event: [...new Set(sorted.map((memory) => memory.event.trim()).filter(Boolean))].join(' / ').slice(0, 4_000),
    emotional_meaning: [...new Set(sorted.map((memory) => memory.emotional_meaning?.trim()).filter((value): value is string => !!value))].join(' / ').slice(0, 2_000) || null,
    consequence: [...new Set(sorted.map((memory) => memory.consequence?.trim()).filter((value): value is string => !!value))].join(' / ').slice(0, 2_000) || null,
    participants: [...new Set(sorted.flatMap((memory) => memory.participants))],
    knowledge_scope: knowledgeScope,
    importance: strongestImportance,
    salience: Math.max(...sorted.map((memory) => memory.salience)),
    recall_cues: [...new Set(sorted.flatMap((memory) => memory.recall_cues))].slice(0, 64),
    alias_terms: [...new Set(sorted.flatMap((memory) => memory.alias_terms ?? []))].slice(0, 64),
    source_event_ids: [...new Set(sorted.flatMap((memory) => memory.source_event_ids))],
    created_revision: revision,
    last_recalled_revision: null,
    recall_count: 0,
    supersedes: sorted.map((memory) => memory.memory_id),
    superseded_by: null,
    retention: strongestRetention,
    ...(first.provenance && sorted.every(
      (memory) => JSON.stringify(memory.provenance) === JSON.stringify(first.provenance),
    )
      ? { provenance: deepClone(first.provenance) }
      : {}),
  };
  return { source_memory_ids: merged.supersedes, merged, warnings };
}
