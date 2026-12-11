/**
 * 1.5.2 S6 — group prompt projection.
 *
 * Builds the generation prompt for ONE focal actor of a group, reusing the 1.2
 * NL templates ({@link relationshipDimensions}, band labels — no raw numbers,
 * policy 1.2.3) and the existing {@link PromptBlock} budgeting shape (packed by
 * the shared prompt-packer downstream — no new packer mechanism).
 *
 * Hard privacy rule (1.5.2 §4): the focal actor's `hidden_impulse` and other
 * private fields NEVER appear, and only `focus→X` relationship edges are shown —
 * never `X→Y` for X ≠ focus. Others' relationships are visible to the model only
 * through the focal actor's own observable behavior and memories. These are
 * enforced structurally: this module only ever reads `actors[focus]` and
 * `relationships[pairKey(focus, X)]`.
 */
import type {
  GroupRuntimeState,
  MemoryEntry,
  StableId,
} from '@character-state-engine/contracts';
import { ACTOR_USER, pairKey } from '@character-state-engine/contracts';
import { relationshipDimensions } from './prompt.js';
import type { PromptBlock } from './prompt-packer.js';

export interface GroupPromptProjectionContext {
  group: GroupRuntimeState;
  /** Speaker of the next generation — the only actor whose interior is exposed. */
  focusActorId: StableId;
  /** Display names for present actors; ids are used as a fallback. */
  actorNames?: Record<string, string>;
  /** The focal actor's already-retrieved memories (retrieval is per-actor). */
  memories?: readonly MemoryEntry[];
  /** Optional soft token limits per block id; sensible defaults otherwise. */
  softTokenLimits?: Partial<Record<GroupPromptBlockId, number>>;
  /** Prompt language for deterministic knowledge-gap markers. */
  promptLanguage?: 'en' | 'ru';
}

export type GroupPromptBlockId =
  | 'focus_state'
  | 'focus_relationships'
  | 'scene'
  | 'focus_knowledge';

export interface GroupPromptProjection {
  blocks: PromptBlock[];
  text: string;
  memories: MemoryEntry[];
}

const DEFAULT_SOFT_LIMITS: Record<GroupPromptBlockId, number> = {
  focus_state: 220,
  focus_relationships: 160,
  scene: 120,
  focus_knowledge: 400,
};

/**
 * Knowledge-scope qualifier for the focal actor. `false_belief` is intentionally
 * absent here — the memory model exposes full/partial/rumor/unknown only; the
 * false_belief epistemic status arrives with 1.8 Epistemic Drama.
 */
function knowledgeQualifier(
  scope: 'full' | 'partial' | 'rumor' | 'unknown',
): string {
  switch (scope) {
    case 'full':
      return ''; // confirmed — no qualifier
    case 'partial':
      return ' [knowledge=partial; treat as incomplete]';
    case 'rumor':
      return ' [knowledge=rumor; treat as unverified hearsay]';
    case 'unknown':
      return ' [knowledge=unknown; do not assume]';
  }
}

function makeBlock(
  id: GroupPromptBlockId,
  title: string,
  lines: string[],
  options: {
    priority: number;
    mandatory: boolean;
    minimumLineCount: number;
    softTokenLimit: number;
  },
): PromptBlock | null {
  const populated = lines.filter(Boolean);
  if (populated.length === 0) {
    return null;
  }
  const heading = `[${title}]`;
  const text = [heading, ...populated].join('\n');
  const minimumText = [heading, ...populated.slice(0, options.minimumLineCount)]
    .filter(Boolean)
    .join('\n');
  return {
    id,
    priority: options.priority,
    mandatory: options.mandatory,
    text,
    minimumText,
    softTokenLimit: Math.max(8, options.softTokenLimit),
  };
}

export function projectGroupPromptBlocks(
  context: GroupPromptProjectionContext,
): GroupPromptProjection {
  const { group, focusActorId } = context;
  const nameOf = (id: string): string =>
    context.actorNames?.[id] ?? id;
  const softLimit = (id: GroupPromptBlockId): number =>
    context.softTokenLimits?.[id] ?? DEFAULT_SOFT_LIMITS[id];

  const focus = group.actors[focusActorId];
  if (!focus) {
    throw new Error('GROUP_FOCUS_ACTOR_NOT_FOUND');
  }

  // 1. Focal per-actor state — emotion, intent, statuses. Never hidden_impulse.
  const focusStateLines = [
    `Focus: ${nameOf(focusActorId)}`,
    `Emotion: ${focus.emotion.primary}; intensity=${focus.emotion.intensity}; cause=${focus.emotion.cause ?? 'none'}`,
    `Approach: ${focus.behavior.approach}; openness=${focus.behavior.openness}; initiative=${focus.behavior.initiative}`,
    focus.behavior.outward_style
      ? `Outward style: ${focus.behavior.outward_style}`
      : '',
    focus.goals.immediate ? `Immediate goal: ${focus.goals.immediate}` : '',
    focus.goals.interpersonal
      ? `Interpersonal goal: ${focus.goals.interpersonal}`
      : '',
    focus.goals.long_term ? `Long-term goal: ${focus.goals.long_term}` : '',
    ...focus.statuses.map(
      (status) => `- Status ${status.status_id}: ${status.intensity}; ${status.cause}`,
    ),
  ];

  // 2. Only focus→X directed edges, as NL labels without numbers.
  const others = [
    ...group.present_actor_ids.filter((id) => id !== focusActorId),
    ...(focusActorId === ACTOR_USER ? [] : [ACTOR_USER]),
  ];
  const seen = new Set<string>();
  const relationshipLines: string[] = [];
  for (const other of others) {
    if (other === focusActorId || seen.has(other)) {
      continue;
    }
    seen.add(other);
    const edge = group.relationships[pairKey(focusActorId, other)];
    if (!edge) {
      continue;
    }
    relationshipLines.push(
      `- ${nameOf(other)}: ${edge.declared_status}; ${relationshipDimensions(edge.dimensions)}`,
    );
  }

  // 3. Shared scene.
  const sceneLines = [
    `Location: ${group.scene.location_id}`,
    `World time: ${group.scene.time}`,
    `Danger: ${group.scene.danger}${group.scene.danger_cause ? ` (${group.scene.danger_cause})` : ''}`,
    `Present: ${group.present_actor_ids.map(nameOf).join(', ')}`,
  ];

  // 4. Focal knowledge with scope qualifiers, strictly by the focal actor's scope.
  const memories = [...(context.memories ?? [])];
  const gapMarker =
    context.promptLanguage === 'ru'
      ? '- [Здесь хронологический разрыв: персонаж не участвовал и не обязан знать пропущенное.]'
      : '- [Chronological gap: this character was absent and should not know the omitted events.]';
  const knowledgeLines: string[] = [];
  let hiddenRun = false;
  let visibleCount = 0;
  for (const memory of memories) {
    const scope = memory.knowledge_scope[focusActorId] ?? 'unknown';
    if (scope === 'unknown') {
      hiddenRun = visibleCount > 0;
      continue;
    }
    if (hiddenRun) {
      knowledgeLines.push(gapMarker);
      hiddenRun = false;
    }
    const meaning = memory.emotional_meaning
      ? ` — ${memory.emotional_meaning}`
      : '';
    knowledgeLines.push(
      `- ${memory.event}${knowledgeQualifier(scope)}${meaning}`,
    );
    visibleCount += 1;
  }

  const blocks = [
    makeBlock('focus_state', 'FOCUS STATE', focusStateLines, {
      priority: 0,
      mandatory: true,
      minimumLineCount: 2,
      softTokenLimit: softLimit('focus_state'),
    }),
    makeBlock('scene', 'SCENE', sceneLines, {
      priority: 0,
      mandatory: true,
      minimumLineCount: 3,
      softTokenLimit: softLimit('scene'),
    }),
    makeBlock(
      'focus_relationships',
      'FOCUS RELATIONSHIPS',
      relationshipLines,
      {
        priority: 1,
        mandatory: false,
        minimumLineCount: 0,
        softTokenLimit: softLimit('focus_relationships'),
      },
    ),
    makeBlock('focus_knowledge', 'FOCUS KNOWLEDGE', knowledgeLines, {
      priority: 1,
      mandatory: false,
      minimumLineCount: 0,
      softTokenLimit: softLimit('focus_knowledge'),
    }),
  ].filter((block): block is PromptBlock => block !== null);

  const text = [
    '[Character Engine: group focus projection]',
    ...blocks.map((block) => block.text),
    '[/Character Engine]',
  ].join('\n\n');

  return { blocks, text, memories };
}
