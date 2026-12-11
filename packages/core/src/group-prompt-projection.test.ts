import { describe, expect, it } from 'vitest';
import type {
  ActorState,
  GroupRuntimeState,
  MemoryEntry,
  StableId,
} from '@character-state-engine/contracts';
import { ACTOR_USER, pairKey } from '@character-state-engine/contracts';
import {
  createNeutralPairRelationship,
  setRelationship,
  upsertActor,
} from './group-state.js';
import { projectGroupPromptBlocks } from './group-prompt-projection.js';

function actor(id: string, hiddenImpulse: string | null): ActorState {
  return {
    character_id: id as StableId,
    relationship: {} as ActorState['relationship'],
    emotion: {
      primary: 'resolve',
      secondary: null,
      intensity: 'high',
      cause: 'the standoff',
      expires_after_turns: 3,
    },
    behavior: {
      openness: 'low',
      initiative: 'high',
      approach: 'confrontational',
      outward_style: 'squares up',
      hidden_impulse: hiddenImpulse,
    },
    goals: {
      immediate: 'hold the line',
      interpersonal: null,
      long_term: null,
    },
    working_state: {},
    arc: {},
    inventory: [],
    statuses: [],
  };
}

function makeGroup(): GroupRuntimeState {
  const base: GroupRuntimeState = {
    schema_version: '1.0.0',
    revision: 3,
    last_processed_message_id: 'msg_1' as StableId,
    scene: {
      location_id: 'depot' as StableId,
      time: '18:30',
      danger: 'rising',
      danger_cause: 'armed patrol',
      present_character_ids: [] as StableId[],
    },
    world: { flags: {} },
    quests: [],
    actors: {},
    relationships: {},
    present_actor_ids: ['kell', 'mara'] as StableId[],
  } as GroupRuntimeState;
  let group = base;
  group = upsertActor(group, actor('kell', 'SECRETLY WANTS TO BETRAY MARA'));
  group = upsertActor(group, actor('mara', 'MARA PRIVATE PLAN'));
  // focus (kell) edges
  group = setRelationship(
    group,
    'kell' as StableId,
    ACTOR_USER,
    createNeutralPairRelationship(0),
  );
  group = setRelationship(
    group,
    'kell' as StableId,
    'mara' as StableId,
    createNeutralPairRelationship(0),
  );
  // foreign edges that must NOT leak: mara→kell, mara→user
  group = setRelationship(
    group,
    'mara' as StableId,
    'kell' as StableId,
    createNeutralPairRelationship(0),
  );
  group = setRelationship(
    group,
    'mara' as StableId,
    ACTOR_USER,
    createNeutralPairRelationship(0),
  );
  return group;
}

const memories: MemoryEntry[] = [
  {
    schema_version: '1.0.0',
    memory_id: 'mem_rumor' as StableId,
    character_id: 'kell' as StableId,
    memory_type: 'episodic',
    status: 'active',
    participants: ['kell', 'mara'] as StableId[],
    event: 'Heard the patrol was tipped off',
    emotional_meaning: 'unease',
    consequence: null,
    knowledge_scope: { kell: 'rumor' } as MemoryEntry['knowledge_scope'],
    importance: 'medium',
    salience: 0.5,
    recall_cues: [],
    source_event_ids: ['e1'] as StableId[],
    occurred_at: { message_id: 'msg_1' as StableId, world_time: '18:00' },
    created_revision: 1,
    last_recalled_revision: null,
    recall_count: 0,
    supersedes: [],
  } as MemoryEntry,
];

describe('projectGroupPromptBlocks privacy (1.5.2 S6)', () => {
  it('never exposes any actor hidden_impulse', () => {
    const { text } = projectGroupPromptBlocks({
      group: makeGroup(),
      focusActorId: 'kell' as StableId,
      actorNames: { kell: 'Kell', mara: 'Mara', user: 'You' },
      memories,
    });
    expect(text).not.toContain('hidden_impulse');
    expect(text).not.toContain('SECRETLY WANTS TO BETRAY MARA');
    expect(text).not.toContain('MARA PRIVATE PLAN');
  });

  it('shows only focus→X edges, never foreign X→Y pairs', () => {
    const { blocks } = projectGroupPromptBlocks({
      group: makeGroup(),
      focusActorId: 'kell' as StableId,
      actorNames: { kell: 'Kell', mara: 'Mara', user: 'You' },
    });
    const rel = blocks.find((b) => b.id === 'focus_relationships');
    expect(rel).toBeDefined();
    // focus→user and focus→mara present as labels
    expect(rel!.text).toContain('You:');
    expect(rel!.text).toContain('Mara:');
    // no raw numeric scores (policy 1.2.3 — bands only)
    expect(rel!.text).not.toMatch(/\d{2,3}/);
  });

  it('does not read foreign actors interior even when only their pair keys change', () => {
    const group = makeGroup();
    // Corrupt mara→kell edge with a poisoned declared_status; must never surface.
    const poisoned = createNeutralPairRelationship(0);
    (poisoned as { declared_status: string }).declared_status =
      'LEAKED_FOREIGN_EDGE';
    const withPoison = setRelationship(
      group,
      'mara' as StableId,
      'kell' as StableId,
      poisoned,
    );
    const { text } = projectGroupPromptBlocks({
      group: withPoison,
      focusActorId: 'kell' as StableId,
    });
    expect(text).not.toContain('LEAKED_FOREIGN_EDGE');
  });

  it('qualifies focal knowledge by the focal actor scope', () => {
    const { blocks } = projectGroupPromptBlocks({
      group: makeGroup(),
      focusActorId: 'kell' as StableId,
      memories,
    });
    const knowledge = blocks.find((b) => b.id === 'focus_knowledge');
    expect(knowledge!.text).toContain('Heard the patrol was tipped off');
    expect(knowledge!.text).toContain('knowledge=rumor');
  });

  it('includes focal emotion and scene but omits behavior hidden_impulse line', () => {
    const { blocks } = projectGroupPromptBlocks({
      group: makeGroup(),
      focusActorId: 'kell' as StableId,
      actorNames: { kell: 'Kell', mara: 'Mara' },
    });
    const focusState = blocks.find((b) => b.id === 'focus_state');
    expect(focusState!.text).toContain('Emotion: resolve');
    expect(focusState!.text.toLowerCase()).not.toContain('impulse');
    const scene = blocks.find((b) => b.id === 'scene');
    expect(scene!.text).toContain('Location: depot');
    expect(scene!.text).toContain('Present: Kell, Mara');
  });
});

function gapMemory(
  id: string,
  event: string,
  scope: 'full' | 'unknown',
  revision: number,
): MemoryEntry {
  return {
    ...memories[0]!,
    memory_id: id as StableId,
    event,
    knowledge_scope: { kell: scope } as MemoryEntry['knowledge_scope'],
    created_revision: revision,
  };
}

describe('1.8 knowledge gap markers', () => {
  const sequence = [
    gapMemory('mem_visible_1', 'Kell entered the depot', 'full', 1),
    gapMemory('mem_hidden_1', 'SECRET AMBUSH TYPE', 'unknown', 2),
    gapMemory('mem_hidden_2', 'SECRET TRAITOR NAME', 'unknown', 3),
    gapMemory('mem_visible_2', 'Kell returned after the blackout', 'full', 4),
  ];

  it('GAP-001 collapses hidden scenes and leaks none of their text', () => {
    const { text } = projectGroupPromptBlocks({
      group: makeGroup(),
      focusActorId: 'kell',
      memories: sequence,
    });
    expect(text.match(/Chronological gap/g)).toHaveLength(1);
    expect(text).not.toContain('SECRET AMBUSH TYPE');
    expect(text).not.toContain('SECRET TRAITOR NAME');
  });

  it('GAP-002 is deterministic for the same head and actor', () => {
    const first = projectGroupPromptBlocks({
      group: makeGroup(),
      focusActorId: 'kell',
      memories: sequence,
    }).text;
    const replay = projectGroupPromptBlocks({
      group: makeGroup(),
      focusActorId: 'kell',
      memories: structuredClone(sequence),
    }).text;
    expect(replay).toBe(first);
  });

  it('GAP-003 omits markers without an interior gap and for a hidden tail', () => {
    const noGap = projectGroupPromptBlocks({
      group: makeGroup(),
      focusActorId: 'kell',
      memories: sequence.filter((memory) =>
        memory.knowledge_scope.kell === 'full'),
    }).text;
    const tail = projectGroupPromptBlocks({
      group: makeGroup(),
      focusActorId: 'kell',
      memories: sequence.slice(0, 3),
    }).text;
    expect(noGap).not.toContain('Chronological gap');
    expect(tail).not.toContain('Chronological gap');
  });

  it('GAP-004 marker reveals neither hidden count nor hidden kind', () => {
    const marker = projectGroupPromptBlocks({
      group: makeGroup(),
      focusActorId: 'kell',
      memories: sequence,
    }).blocks.find((block) => block.id === 'focus_knowledge')!
      .text.split('\n')
      .find((line) => line.includes('Chronological gap'));
    expect(marker).toBe(
      '- [Chronological gap: this character was absent and should not know the omitted events.]',
    );
    expect(marker).not.toMatch(/\d|ambush|traitor/i);
  });
});
