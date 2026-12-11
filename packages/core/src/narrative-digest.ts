import type {
  NarrativeDigest,
  NarrativeDigestLevel,
  StableId,
} from '@character-state-engine/contracts';
import type { PromptBlock } from './prompt-packer.js';
import { approximateTokenCount } from './token-counter.js';
import { stableId } from './utils.js';

export const DEFAULT_DIGEST_BATCH_SIZE = 12;
export const DEFAULT_DIGEST_KEEP_VISIBLE = 4;
export const DEFAULT_DIGEST_MIN_CHILDREN = 5;

export interface DigestSourceMessage {
  message_id: StableId;
  chronological_index: number;
  text: string;
  actor_id: StableId | null;
  is_system?: boolean;
}

export interface DigestBatch {
  batch_index: number;
  messages: DigestSourceMessage[];
}

export function planDigestBatches(
  messages: readonly DigestSourceMessage[],
  batchSize = DEFAULT_DIGEST_BATCH_SIZE,
): DigestBatch[] {
  if (!Number.isInteger(batchSize) || batchSize < 2 || batchSize > 50) {
    throw new Error('NARRATIVE_DIGEST_BATCH_SIZE_INVALID');
  }
  const eligible = messages
    .filter((message) => !message.is_system && message.text.trim())
    .sort((left, right) =>
      left.chronological_index - right.chronological_index ||
      left.message_id.localeCompare(right.message_id));
  const batches: DigestBatch[] = [];
  for (let index = 0; index < eligible.length; index += batchSize) {
    batches.push({
      batch_index: batches.length,
      messages: eligible.slice(index, index + batchSize),
    });
  }
  return batches;
}

/** Remove model scratchpads without greedily consuming later prose. */
export function stripDigestReasoning(text: string): string {
  return text
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/giu, '')
    .replace(/(?:^|\n)\s*(?:Thoughts?|Reasoning)\s*:[\s\S]*?(?=\n\s*\n|$)/giu, '\n')
    .replace(/```(?:thinking|reasoning)[\s\S]*?```/giu, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

export interface CreateNarrativeDigestInput {
  instance_id: StableId;
  chat_binding_id: StableId;
  level?: NarrativeDigestLevel;
  actor_scope?: 'all' | StableId[];
  covered_message_ids?: StableId[];
  covered_digest_ids?: StableId[];
  chronological_index?: number;
  text: string;
  derived_from_revision: number;
  guard_flags?: string[];
  now?: string;
}

export function createNarrativeDigest(
  input: CreateNarrativeDigestInput,
): NarrativeDigest {
  const now = input.now ?? new Date().toISOString();
  const text = stripDigestReasoning(input.text);
  if (!text) throw new Error('NARRATIVE_DIGEST_EMPTY');
  const coveredMessageIds = [...new Set(input.covered_message_ids ?? [])].sort();
  const coveredDigestIds = [...new Set(input.covered_digest_ids ?? [])].sort();
  const level = input.level ?? 1;
  return {
    contract_version: '1.0.0',
    digest_id: stableId('digest', [
      input.instance_id,
      input.chat_binding_id,
      level,
      input.actor_scope === 'all'
        ? 'all'
        : [...new Set(input.actor_scope ?? [])].sort().join(','),
      input.derived_from_revision,
      ...coveredMessageIds,
      ...coveredDigestIds,
    ].join(':')),
    instance_id: input.instance_id,
    chat_binding_id: input.chat_binding_id,
    status: 'fresh',
    level,
    actor_scope: input.actor_scope === 'all'
      ? 'all'
      : [...new Set(input.actor_scope ?? [])].sort(),
    covered_message_ids: coveredMessageIds,
    covered_digest_ids: coveredDigestIds,
    ...(input.chronological_index === undefined
      ? {}
      : { chronological_index: input.chronological_index }),
    text,
    derived_from_revision: input.derived_from_revision,
    guard_flags: [...new Set(input.guard_flags ?? [])].sort(),
    token_estimate: approximateTokenCount(text),
    superseded_by: null,
    edited_by_user: false,
    created_at: now,
    updated_at: now,
  };
}

export function supersedeNarrativeDigests(
  digests: readonly NarrativeDigest[],
  replacementId: StableId,
  now = new Date().toISOString(),
): NarrativeDigest[] {
  return digests.map((digest) => ({
    ...digest,
    status: 'superseded',
    superseded_by: replacementId,
    updated_at: now,
  }));
}

export function expandNarrativeDigestHierarchy(
  parent: NarrativeDigest,
  children: readonly NarrativeDigest[],
  now = new Date().toISOString(),
): { parent: NarrativeDigest; children: NarrativeDigest[] } {
  const childIds = new Set(parent.covered_digest_ids);
  if (
    parent.status !== 'fresh' ||
    children.length === 0 ||
    children.some((child) => !childIds.has(child.digest_id))
  ) {
    throw new Error('NARRATIVE_DIGEST_EXPANSION_INVALID');
  }
  return {
    parent: {
      ...parent,
      status: 'superseded',
      superseded_by: null,
      updated_at: now,
    },
    children: children.map((child) => ({
      ...child,
      status: 'fresh',
      superseded_by: null,
      updated_at: now,
    })),
  };
}

export function expandNarrativeDigest(
  digest: NarrativeDigest,
  byId: ReadonlyMap<StableId, NarrativeDigest>,
): StableId[] {
  const result = new Set<StableId>(digest.covered_message_ids);
  const visited = new Set<StableId>();
  const visit = (id: StableId): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const child = byId.get(id);
    if (!child) return;
    child.covered_message_ids.forEach((messageId) => result.add(messageId));
    child.covered_digest_ids.forEach(visit);
  };
  digest.covered_digest_ids.forEach(visit);
  return [...result].sort();
}

export function staleDigestsAfterDivergence(
  digests: readonly NarrativeDigest[],
  changedMessageIds: ReadonlySet<StableId>,
  canonicalRevision: number,
  now = new Date().toISOString(),
): NarrativeDigest[] {
  return digests.map((digest) => {
    if (
      digest.status !== 'fresh' ||
      (!digest.covered_message_ids.some((id) => changedMessageIds.has(id)) &&
        digest.derived_from_revision <= canonicalRevision)
    ) return digest;
    return { ...digest, status: 'stale', updated_at: now };
  });
}

const HARD_GUARD_FLAGS = new Set([
  'PREMATURE_REVELATION',
  'ABSENT_ACTOR_ACTS',
  'MISSING_ITEM_USED',
  'STATUS_CONTRADICTION',
  'CONFLICT_IGNORED',
  'KNOWLEDGE_LEAK',
  'LOCATION_CONTRADICTION',
]);

export function digestIsPromptEligible(
  digest: NarrativeDigest,
  actorId?: StableId,
): boolean {
  return digest.status === 'fresh' &&
    !digest.guard_flags.some((flag) => HARD_GUARD_FLAGS.has(flag)) &&
    (digest.actor_scope === 'all' ||
      actorId === undefined ||
      digest.actor_scope.includes(actorId));
}

export function narrativeDigestPromptBlocks(
  digests: readonly NarrativeDigest[],
  actorId?: StableId,
): PromptBlock[] {
  const ordered = digests
    .filter((digest) => digestIsPromptEligible(digest))
    .sort((left, right) =>
      (left.chronological_index ?? Number.MAX_SAFE_INTEGER) -
        (right.chronological_index ?? Number.MAX_SAFE_INTEGER) ||
      left.created_at.localeCompare(right.created_at) ||
      left.digest_id.localeCompare(right.digest_id));
  const blocks: PromptBlock[] = [];
  let hiddenRun: NarrativeDigest[] = [];
  const flushGap = (): void => {
    if (hiddenRun.length === 0) return;
    blocks.push({
      id: `digest:gap:${hiddenRun.map((digest) => digest.digest_id).join(':')}`,
      priority: 32,
      mandatory: false,
      text: '[Earlier scene omitted: this character was not present or does not know what happened.]',
      minimumText: '[Earlier scene omitted: knowledge unknown.]',
      softTokenLimit: 24,
      layer: 'digest',
    });
    hiddenRun = [];
  };
  for (const digest of ordered) {
    const visible = actorId === undefined ||
      digest.actor_scope === 'all' ||
      digest.actor_scope.includes(actorId);
    if (!visible) {
      hiddenRun.push(digest);
      continue;
    }
    flushGap();
    blocks.push({
      id: `digest:${digest.digest_id}`,
      priority: 30 + digest.level,
      mandatory: false,
      text: digest.text,
      minimumText: digest.text,
      softTokenLimit: Math.max(32, digest.token_estimate),
      layer: 'digest',
    });
  }
  flushGap();
  return blocks;
}

export interface AutoHideMessage {
  message_id: StableId;
  chronological_index: number;
  is_system?: boolean;
  already_hidden?: boolean;
}

/**
 * Only fully covered, clean, saved digest ranges are eligible. The most recent
 * messages remain visible and the operation is opt-in at the caller.
 */
export function messagesEligibleForAutoHide(
  messages: readonly AutoHideMessage[],
  digests: readonly NarrativeDigest[],
  keepVisible = DEFAULT_DIGEST_KEEP_VISIBLE,
): StableId[] {
  const ordered = messages
    .filter((message) => !message.is_system)
    .sort((left, right) => left.chronological_index - right.chronological_index);
  const protectedIds = new Set(
    ordered.slice(-Math.max(0, Math.floor(keepVisible)))
      .map((message) => message.message_id),
  );
  const byId = new Map(digests.map((digest) => [digest.digest_id, digest]));
  const covered = new Set(
    digests
      .filter((digest) => digestIsPromptEligible(digest))
      .flatMap((digest) => expandNarrativeDigest(digest, byId)),
  );
  return ordered
    .filter((message) =>
      !message.already_hidden &&
      covered.has(message.message_id) &&
      !protectedIds.has(message.message_id))
    .map((message) => message.message_id);
}

export type NarrativeContextLayer =
  | 'pinned'
  | 'recent'
  | 'retrieved'
  | 'digest'
  | 'opportunistic';

export interface NarrativeContextItem {
  id: StableId;
  layer: NarrativeContextLayer;
  text: string;
  token_estimate: number;
  chronological_index: number;
}

export interface NarrativeLayerBudgets {
  pinned: number;
  recent: number;
  retrieved: number;
  digest: number;
  opportunistic: number;
}

export interface NarrativeContextSelection {
  selected: NarrativeContextItem[];
  omitted_ids: StableId[];
  tokens_by_layer: Record<NarrativeContextLayer, number>;
  total_tokens: number;
}

export interface NarrativeDigestWorkPlan {
  uncovered_messages: number;
  level_1_calls: number;
  level_2_calls: number;
  level_3_calls: number;
  total_calls: number;
  first_uncovered_index: number | null;
  last_uncovered_index: number | null;
}

export function planNarrativeDigestWork(
  messages: readonly DigestSourceMessage[],
  digests: readonly NarrativeDigest[],
  batchSize = DEFAULT_DIGEST_BATCH_SIZE,
  minChildren = DEFAULT_DIGEST_MIN_CHILDREN,
): NarrativeDigestWorkPlan {
  if (!Number.isInteger(minChildren) || minChildren < 2 || minChildren > 20) {
    throw new Error('NARRATIVE_DIGEST_MIN_CHILDREN_INVALID');
  }
  const byId = new Map(digests.map((digest) => [digest.digest_id, digest]));
  const covered = new Set(
    digests
      .filter((digest) => digest.status !== 'stale')
      .flatMap((digest) => expandNarrativeDigest(digest, byId)),
  );
  const uncovered = messages
    .filter((message) =>
      !message.is_system &&
      message.text.trim() &&
      !covered.has(message.message_id))
    .sort((left, right) => left.chronological_index - right.chronological_index);
  const level1 = Math.ceil(uncovered.length / batchSize);
  const coveredLevel1 = new Set(
    digests
      .filter((digest) => digest.status === 'fresh' && digest.level >= 2)
      .flatMap((digest) => digest.covered_digest_ids),
  );
  const availableLevel1 =
    digests.filter((digest) =>
      digest.status === 'fresh' &&
      digest.level === 1 &&
      !coveredLevel1.has(digest.digest_id)).length + level1;
  const level2 =
    availableLevel1 >= minChildren
      ? Math.ceil(availableLevel1 / minChildren)
      : 0;
  const coveredLevel2 = new Set(
    digests
      .filter((digest) => digest.status === 'fresh' && digest.level === 3)
      .flatMap((digest) => digest.covered_digest_ids),
  );
  const availableLevel2 =
    digests.filter((digest) =>
      digest.status === 'fresh' &&
      digest.level === 2 &&
      !coveredLevel2.has(digest.digest_id)).length + level2;
  const level3 =
    availableLevel2 >= minChildren
      ? Math.ceil(availableLevel2 / minChildren)
      : 0;
  return {
    uncovered_messages: uncovered.length,
    level_1_calls: level1,
    level_2_calls: level2,
    level_3_calls: level3,
    total_calls: level1 + level2 + level3,
    first_uncovered_index: uncovered[0]?.chronological_index ?? null,
    last_uncovered_index: uncovered.at(-1)?.chronological_index ?? null,
  };
}

const LAYER_ORDER: NarrativeContextLayer[] = [
  'pinned',
  'recent',
  'retrieved',
  'digest',
  'opportunistic',
];

/**
 * Deterministic layered selector. Unspent allowance spills forward, while the
 * final output is restored to chronology so a prompt never becomes a collage
 * ordered by retrieval score.
 */
export function selectNarrativeContext(
  items: readonly NarrativeContextItem[],
  budgets: NarrativeLayerBudgets,
  hardCap: number,
): NarrativeContextSelection {
  if (!Number.isInteger(hardCap) || hardCap < 0) {
    throw new Error('NARRATIVE_CONTEXT_BUDGET_INVALID');
  }
  const selected: NarrativeContextItem[] = [];
  const selectedIds = new Set<StableId>();
  const tokensByLayer = Object.fromEntries(
    LAYER_ORDER.map((layer) => [layer, 0]),
  ) as Record<NarrativeContextLayer, number>;
  let spill = 0;
  let total = 0;
  for (const layer of LAYER_ORDER) {
    const cap = Math.max(0, Math.floor(budgets[layer])) + spill;
    let used = 0;
    for (const item of items
      .filter((candidate) => candidate.layer === layer)
      .sort((left, right) =>
        left.chronological_index - right.chronological_index ||
        left.id.localeCompare(right.id))) {
      const cost = Math.max(0, Math.floor(item.token_estimate));
      if (used + cost > cap || total + cost > hardCap) continue;
      selected.push(item);
      selectedIds.add(item.id);
      used += cost;
      total += cost;
    }
    tokensByLayer[layer] = used;
    spill = Math.max(0, cap - used);
  }
  // Layer caps are soft. A final deterministic pass uses otherwise stranded
  // hard-budget capacity without evicting anything already admitted.
  for (const item of items
    .filter((candidate) =>
      candidate.layer !== 'pinned' && !selectedIds.has(candidate.id))
    .sort((left, right) =>
      LAYER_ORDER.indexOf(left.layer) - LAYER_ORDER.indexOf(right.layer) ||
      left.chronological_index - right.chronological_index ||
      left.id.localeCompare(right.id))) {
    const cost = Math.max(0, Math.floor(item.token_estimate));
    if (total + cost > hardCap) continue;
    selected.push(item);
    selectedIds.add(item.id);
    tokensByLayer[item.layer] += cost;
    total += cost;
  }
  selected.sort((left, right) =>
    left.chronological_index - right.chronological_index ||
    left.id.localeCompare(right.id));
  return {
    selected,
    omitted_ids: items
      .filter((item) => !selectedIds.has(item.id))
      .map((item) => item.id),
    tokens_by_layer: tokensByLayer,
    total_tokens: total,
  };
}
