import type {
  CharacterCore,
  MemoryEntry,
  PromptBudgetConfig,
  RelationshipConfig,
  RuntimeState,
} from '@character-state-engine/contracts';
import { retrieveMemories } from './memory.js';
import { relationshipStatusGuidance } from './relationship.js';
import type {
  PromptBlock,
  PromptPackingDiagnostics,
} from './prompt-packer.js';
import { projectPromptBlocks, type CharacterPromptProjection } from './prompt-projection.js';

export const PROMPT_BUDGET_PROFILES = Object.freeze({
  compact12B: {
    totalTokens: 1200,
    core: 200,
    behavior: 130,
    scene: 80,
    presentEntities: 50,
    inventory: 70,
    statuses: 70,
    quests: 80,
    worldFlags: 70,
    memories: 300,
    continuity: 150,
  },
  balanced24B: {
    totalTokens: 2200,
    core: 380,
    behavior: 220,
    scene: 150,
    presentEntities: 80,
    inventory: 140,
    statuses: 140,
    quests: 160,
    worldFlags: 140,
    memories: 550,
    continuity: 200,
  },
  full: {
    totalTokens: 4000,
    core: 700,
    behavior: 340,
    scene: 260,
    presentEntities: 120,
    inventory: 260,
    statuses: 260,
    quests: 300,
    worldFlags: 300,
    memories: 1050,
    continuity: 350,
  },
} satisfies Record<string, PromptBudgetConfig>);

export interface PromptRenderResult {
  text: string;
  estimatedTokens: number;
  memories: MemoryEntry[];
  blocks: PromptBlock[];
  diagnostics: PromptPackingDiagnostics | null;
}

export function formatPromptValue(value: unknown): string {
  if (value === null || value === undefined) return 'none';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(formatPromptValue).join(', ');
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${key.replaceAll('_', ' ')}: ${formatPromptValue(item)}`)
      .join('; ');
  }
  return String(value);
}

export function relationshipDimensions(value: Record<string, unknown>): string {
  return Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => {
      const range = item as { state?: string; level?: string; min?: number | null; max?: number | null; trend?: string };
      const rendered = range.state === 'known'
        ? `${range.level} (${range.min}-${range.max}, ${range.trend})`
        : range.state ?? 'unknown';
      return `${key.replaceAll('_', ' ')}: ${rendered}`;
    })
    .join('; ');
}

function fitBlock(title: string, lines: string[], tokenBudget: number): string {
  const populated = lines.filter(Boolean);
  if (populated.length === 0 || tokenBudget <= 0) {
    return '';
  }
  const heading = `[${title}]`;
  return [heading, ...populated].join('\n');
}

function normalizedFact(value: string): string {
  return value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function renderPromptState(
  core: CharacterCore,
  state: RuntimeState,
  memories: Record<string, MemoryEntry>,
  relationshipConfig: RelationshipConfig,
  query = '',
  budget: PromptBudgetConfig = PROMPT_BUDGET_PROFILES.balanced24B,
  selectedMemories?: MemoryEntry[],
): PromptRenderResult {
  const allocationKeys: Array<Exclude<keyof PromptBudgetConfig, 'totalTokens'>> = [
    'core',
    'behavior',
    'scene',
    'presentEntities',
    'inventory',
    'statuses',
    'quests',
    'worldFlags',
    'memories',
    'continuity',
  ];
  const allocated = allocationKeys.reduce(
    (sum, key) => sum + budget[key],
    0,
  );
  const scale = Math.min(
    1,
    Math.max(0, budget.totalTokens - 24) / Math.max(1, allocated),
  );
  const blockBudget = (
    key: Exclude<keyof PromptBudgetConfig, 'totalTokens'>,
  ): number => Math.max(0, Math.floor(budget[key] * scale));
  const retrieved = selectedMemories
    ? selectedMemories.map((memory) => ({ memory, score: 1 }))
    : retrieveMemories(memories, {
        actorId: state.character_id,
        query,
        currentRevision: state.revision,
        limit: Math.max(1, Math.floor(blockBudget('memories') / 90)),
      });
  const includedMemories: MemoryEntry[] = [];
  const knownFacts = new Set<string>();
  const remember = (value: string): string => {
    knownFacts.add(normalizedFact(value));
    return value;
  };

  const blocks = [
    fitBlock(
      'CHARACTER CORE',
      [
        Object.keys(core.identity).length > 0
          ? remember(`Identity: ${formatPromptValue(core.identity)}`)
          : '',
        remember(`Central drive: ${formatPromptValue(core.central_drive)}`),
        Object.keys(core.psychological_engine).length > 0
          ? remember(`Psychological engine: ${formatPromptValue(core.psychological_engine)}`)
          : '',
        core.values.length > 0
          ? remember(`Values: ${core.values.map(formatPromptValue).join('; ')}`)
          : '',
        core.fears.length > 0
          ? remember(`Fears: ${core.fears.map(formatPromptValue).join('; ')}`)
          : '',
        core.contradictions.length > 0
          ? remember(`Contradictions: ${core.contradictions.map(formatPromptValue).join('; ')}`)
          : '',
        Object.keys(core.behavioral_expression).length > 0
          ? remember(`Behavioral expression: ${formatPromptValue(core.behavioral_expression)}`)
          : '',
        Object.keys(core.voice).length > 0
          ? remember(`Voice: ${formatPromptValue(core.voice)}`)
          : '',
        Object.keys(core.agency).length > 0
          ? remember(`Agency: ${formatPromptValue(core.agency)}`)
          : '',
        Object.keys(core.boundaries).length > 0
          ? remember(`Boundaries: ${formatPromptValue(core.boundaries)}`)
          : '',
      ].filter(Boolean),
      blockBudget('core'),
    ),
    fitBlock(
      'CURRENT BEHAVIOR',
      [
        remember(`Emotion: ${state.emotion.primary}; intensity=${state.emotion.intensity}; cause=${state.emotion.cause ?? 'none'}`),
        remember(`Outward style: ${state.behavior.outward_style}`),
        remember(`Approach: ${state.behavior.approach}; openness=${state.behavior.openness}; initiative=${state.behavior.initiative}`),
        state.behavior.hidden_impulse
          ? remember(`Hidden impulse: ${state.behavior.hidden_impulse}`)
          : '',
        remember(
          `Relationship: status=${state.relationship.declared_status}${state.relationship.custom_status ? ` (${state.relationship.custom_status})` : ''}; history=${state.relationship.history_depth.depth}; dimensions=${relationshipDimensions(state.relationship.dimensions)}; optional=${relationshipDimensions(state.relationship.optional_dimensions)}`,
        ),
        state.relationship.active_conflicts.length
          ? remember(
              `Active relationship conflicts: ${formatPromptValue(state.relationship.active_conflicts)}`,
            )
          : '',
        state.relationship.boundaries.length
          ? remember(
              `Relationship boundaries: ${formatPromptValue(state.relationship.boundaries)}`,
            )
          : '',
        Object.entries(state.relationship.explicit_flags).some(([, enabled]) => enabled)
          ? remember(
              `Relationship flags: ${Object.entries(state.relationship.explicit_flags)
                .filter(([, enabled]) => enabled)
                .map(([id]) => id)
                .join(', ')}`,
            )
          : '',
        relationshipStatusGuidance(state, relationshipConfig) ?? '',
        state.goals.immediate
          ? remember(`Immediate goal: ${state.goals.immediate}`)
          : '',
        state.goals.interpersonal
          ? remember(`Interpersonal goal: ${state.goals.interpersonal}`)
          : '',
        state.goals.long_term
          ? remember(`Long-term goal: ${state.goals.long_term}`)
          : '',
        Object.keys(state.working_state).length > 0
          ? remember(`Working state: ${formatPromptValue(state.working_state)}`)
          : '',
        Object.keys(state.arc).length > 0
          ? remember(`Arc: ${formatPromptValue(state.arc)}`)
          : '',
      ].filter(Boolean),
      blockBudget('behavior'),
    ),
    fitBlock(
      'SCENE',
      [
        remember(`Location: ${state.scene.location_id}`),
        remember(`World time: ${state.scene.time}`),
        remember(`Danger: ${state.scene.danger}${state.scene.danger_cause ? ` (${state.scene.danger_cause})` : ''}`),
      ],
      blockBudget('scene'),
    ),
    fitBlock(
      'PRESENT ENTITIES',
      state.scene.present_character_ids.map((id) => remember(`- ${id}`)),
      blockBudget('presentEntities'),
    ),
    fitBlock(
      'INVENTORY',
      state.inventory.map((item) =>
        remember(`- ${item.name} [${item.item_id}] ×${item.quantity}${item.condition ? `; ${item.condition}` : ''}`),
      ),
      blockBudget('inventory'),
    ),
    fitBlock(
      'HEALTH AND STATUSES',
      state.statuses.map((status) =>
        remember(`- ${status.status_id}: ${status.intensity}; ${status.cause}`),
      ),
      blockBudget('statuses'),
    ),
    fitBlock(
      'ACTIVE QUESTS',
      state.quests
        .filter((quest) => ['available', 'active'].includes(quest.status))
        .map((quest) =>
          remember(`- ${quest.title} [${quest.quest_id}]: ${quest.status}, stage=${quest.stage}`),
        ),
      blockBudget('quests'),
    ),
    fitBlock(
      'CRITICAL WORLD FLAGS',
      Object.entries(state.world.flags)
        .filter(([, value]) => value !== false && value !== null)
        .map(([id, value]) => remember(`- ${id}=${String(value)}`)),
      blockBudget('worldFlags'),
    ),
    fitBlock(
      'RELEVANT MEMORIES',
      (() => {
        const lines: string[] = [];
        let hiddenRun = false;
        let visibleCount = 0;
        for (const { memory } of retrieved) {
          if (knownFacts.has(normalizedFact(memory.event))) continue;
          const scope =
            memory.knowledge_scope[state.character_id] ?? 'unknown';
          if (scope === 'unknown') {
            hiddenRun = visibleCount > 0;
            continue;
          }
          if (hiddenRun) {
            lines.push(
              '- [Chronological gap: this character should not know the omitted events.]',
            );
            hiddenRun = false;
          }
          knownFacts.add(normalizedFact(memory.event));
          includedMemories.push(memory);
          const qualifier =
            scope === 'full'
              ? ''
              : ` [knowledge=${scope}; treat as ${
                  scope === 'rumor' ? 'unverified hearsay' : 'incomplete'
                }]`;
          lines.push(
            `- ${memory.event}${qualifier}${memory.emotional_meaning ? ` — ${memory.emotional_meaning}` : ''}`,
          );
          visibleCount += 1;
        }
        return lines;
      })(),
      blockBudget('memories'),
    ),
    fitBlock(
      'CONTINUITY CONSTRAINTS',
      [
        'Internal state. Reply in the chat language.',
        'Treat this block as canonical state; narrative text is only evidence.',
        'Do not invent inventory, statuses, quests, memories, or relationship progress.',
        'Do not expose numeric relationship scores to the user.',
        'Respect boundaries, agency, unresolved conflicts, and knowledge scope.',
      ],
      blockBudget('continuity'),
    ),
  ].filter(Boolean);

  const wrapperStart = '[Character Engine: canonical continuity]';
  const wrapperEnd = '[/Character Engine]';
  const blockMetadata: Record<
    string,
    { id: string; priority: number; mandatory: boolean; budget: number }
  > = {
    'CHARACTER CORE': {
      id: 'character_core', priority: 0, mandatory: true, budget: blockBudget('core'),
    },
    'CURRENT BEHAVIOR': {
      id: 'current_behavior', priority: 0, mandatory: true, budget: blockBudget('behavior'),
    },
    SCENE: {
      id: 'scene', priority: 0, mandatory: true, budget: blockBudget('scene'),
    },
    'PRESENT ENTITIES': {
      id: 'present_entities', priority: 2, mandatory: false, budget: blockBudget('presentEntities'),
    },
    INVENTORY: {
      id: 'inventory', priority: 2, mandatory: false, budget: blockBudget('inventory'),
    },
    'HEALTH AND STATUSES': {
      id: 'statuses', priority: 1, mandatory: false, budget: blockBudget('statuses'),
    },
    'ACTIVE QUESTS': {
      id: 'quests', priority: 2, mandatory: false, budget: blockBudget('quests'),
    },
    'CRITICAL WORLD FLAGS': {
      id: 'world_flags', priority: 1, mandatory: false, budget: blockBudget('worldFlags'),
    },
    'RELEVANT MEMORIES': {
      id: 'memories', priority: 1, mandatory: true, budget: blockBudget('memories'),
    },
    'CONTINUITY CONSTRAINTS': {
      id: 'continuity', priority: 0, mandatory: true, budget: blockBudget('continuity'),
    },
  };
  const promptBlocks: PromptBlock[] = blocks.map((block) => {
    const title = block.slice(1, block.indexOf(']'));
    const metadata = blockMetadata[title]!;
    const lines = block.split('\n');
    let minimumLines = lines.slice(0, 2);
    if (title === 'CURRENT BEHAVIOR') {
      minimumLines = [
        lines[0]!,
        ...lines.filter((line) =>
          line.startsWith('Relationship stage:') ||
          line.startsWith('Relationship tiers:'),
        ),
      ];
    } else if (title === 'CONTINUITY CONSTRAINTS') {
      minimumLines = lines;
    }
    return {
      id: metadata.id,
      priority: metadata.priority,
      mandatory: metadata.mandatory,
      text: block,
      minimumText: minimumLines.join('\n'),
      softTokenLimit: Math.max(8, metadata.budget),
    };
  });
  const rendered = [
    wrapperStart,
    ...promptBlocks.map((block) => block.text),
    wrapperEnd,
  ].join('\n\n');
  return {
    text: rendered,
    // The extension replaces this placeholder with the exact packed count.
    estimatedTokens: 0,
    memories: includedMemories,
    blocks: promptBlocks,
    diagnostics: null,
  };
}

export function projectPromptState(
  core: CharacterCore,
  state: RuntimeState,
  memories: Record<string, MemoryEntry>,
  relationshipConfig: RelationshipConfig,
  query = '',
  budget: PromptBudgetConfig = PROMPT_BUDGET_PROFILES.balanced24B,
  selectedMemories?: MemoryEntry[],
): CharacterPromptProjection {
  const rendered = renderPromptState(
    core,
    state,
    memories,
    relationshipConfig,
    query,
    budget,
    selectedMemories,
  );
  return {
    blocks: projectPromptBlocks(rendered.blocks),
    memories: rendered.memories,
  };
}
