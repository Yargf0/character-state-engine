import { describe, expect, it } from 'vitest';
import type {
  ActorState,
  CharacterCore,
  EngineAggregate,
  GroupAggregate,
  GroupRuntimeState,
  MemoryEntry,
  RuntimeState,
  StableId,
} from '@character-state-engine/contracts';
import { ACTOR_USER, pairKey } from '@character-state-engine/contracts';
import { migrateGroupToSolo, migrateSoloToGroup } from './group-migration.js';
import {
  createNeutralPairRelationship,
  setRelationship,
  upsertActor,
} from './group-state.js';
import {
  createUnknownRelationship,
  relationshipValueFromNumber,
} from './relationship-model-v2.js';
import { sha256 } from './utils.js';

function relationship(status: 'friends' | 'strangers' = 'strangers') {
  const value = createUnknownRelationship();
  value.declared_status = status;
  value.status_source = 'explicit_fact';
  value.status_confidence = 1;
  value.dimensions.trust = relationshipValueFromNumber(status === 'friends' ? 60 : 35);
  value.dimensions.respect = relationshipValueFromNumber(status === 'friends' ? 55 : 40);
  value.dimensions.attachment = relationshipValueFromNumber(status === 'friends' ? 40 : 10);
  value.dimensions.resentment = relationshipValueFromNumber(status === 'friends' ? 5 : 0);
  return value;
}

function soloState(characterId: string): RuntimeState {
  return {
    schema_version: '2.0.0',
    character_id: characterId as StableId,
    revision: 7,
    last_processed_message_id: 'msg_prev' as StableId,
    scene: {
      location_id: 'atrium' as StableId,
      time: '09:00',
      danger: 'none',
      danger_cause: null,
      present_character_ids: [characterId, 'user'] as StableId[],
    },
    relationship: relationship('friends'),
    emotion: {
      primary: 'content',
      secondary: null,
      intensity: 'low',
      cause: null,
      expires_after_turns: null,
    },
    behavior: {
      openness: 'high',
      initiative: 'moderate',
      approach: 'warm',
      outward_style: 'relaxed',
      hidden_impulse: null,
    },
    goals: { immediate: null, interpersonal: null, long_term: null },
    working_state: {},
    arc: {},
    world: { flags: {} },
    inventory: [],
    statuses: [],
    quests: [],
  } as RuntimeState;
}

async function soloAggregate(characterId: string): Promise<EngineAggregate> {
  const state = soloState(characterId);
  const memory: MemoryEntry = {
    schema_version: '1.0.0',
    memory_id: 'mem_solo_1' as StableId,
    character_id: characterId as StableId,
    memory_type: 'episodic',
    status: 'active',
    participants: [characterId, 'user'] as StableId[],
    event: 'Shared a quiet evening',
    emotional_meaning: 'closeness',
    consequence: null,
    knowledge_scope: { [characterId]: 'full' } as MemoryEntry['knowledge_scope'],
    importance: 'medium',
    salience: 0.5,
    recall_cues: [],
    source_event_ids: ['e1'] as StableId[],
    occurred_at: { message_id: 'msg_prev' as StableId, world_time: '08:00' },
    created_revision: 5,
    last_recalled_revision: null,
    recall_count: 0,
    supersedes: [],
  } as MemoryEntry;
  const memories = { [memory.memory_id]: memory };
  const checkpoint = {
    checkpoint_id: 'cp_solo' as StableId,
    instance_id: 'instance_solo_1' as StableId,
    revision: 7,
    state,
    memories,
    state_hash: await sha256({ state, memories }),
    created_at: '2026-07-24T00:00:00.000Z',
  };
  return {
    instance_id: 'instance_solo_1' as StableId,
    character_core: { schema_version: '1.0.0', character_id: characterId } as CharacterCore,
    head: checkpoint,
    checkpoints: [checkpoint],
    records: [],
    pending: [],
    processed_message_ids: [],
    divergent_since_message_id: null,
  };
}

const params = {
  groupBindingId: 'group_binding_mig_1' as StableId,
  groupId: 'group_mig_1' as StableId,
  boundChatId: 'chat_mig_1' as StableId,
  now: '2026-07-24T10:00:00.000Z',
  checkpointId: 'gcp_mig_1' as StableId,
  auditId: 'audit_mig_1' as StableId,
  traceId: 'trace_mig_1' as StableId,
};

describe('migrateSoloToGroup (1.5.3 S4)', () => {
  it('builds a one-actor group at revision 0 with migration provenance', async () => {
    const solo = await soloAggregate('mara_voss');
    const group = await migrateSoloToGroup(solo, params);

    expect(group.group_binding_id).toBe('group_binding_mig_1');
    expect(group.head.revision).toBe(0);
    expect(group.head.state.revision).toBe(0);
    expect(group.head.state.last_processed_message_id).toBeNull();
    expect(group.head.state.schema_version).toBe('2.0.0');
    expect(group.present_character_ids).toEqual(['mara_voss']);
    expect(Object.keys(group.head.state.actors)).toEqual(['mara_voss']);
    // the solo relationship became the character→user edge
    expect(
      group.head.state.relationships[
        pairKey('mara_voss' as StableId, ACTOR_USER)
      ],
    ).toEqual(solo.head.state.relationship);
    expect(group.source_solo_instance_id).toBe('instance_solo_1');
    expect(group.audit?.[0]?.record_type).toBe('group_migration');
    expect(group.audit?.[0]?.decision).toBe('migrated');
    expect(group.audit?.[0]?.event_summary).toContain('instance_solo_1');
    expect(group.audit?.[0]?.event_summary).toContain('revision 7');
  });

  it('carries the actor memories read-only and never mutates the solo instance', async () => {
    const solo = await soloAggregate('mara_voss');
    const before = JSON.stringify(solo);
    const group = await migrateSoloToGroup(solo, params);
    // memories available to the actor in the group
    expect(group.head.memories['mem_solo_1' as StableId]?.event).toBe(
      'Shared a quiet evening',
    );
    // mutating the group must not touch the solo source
    group.head.memories['mem_solo_1' as StableId]!.event = 'TAMPERED';
    expect(JSON.stringify(solo)).toBe(before);
  });

  it('recomputes a valid head state_hash', async () => {
    const solo = await soloAggregate('mara_voss');
    const group = await migrateSoloToGroup(solo, params);
    const expected = await sha256({
      state: group.head.state,
      memories: group.head.memories,
    });
    expect(group.head.state_hash).toBe(expected);
  });
});

function actorFixture(id: string): ActorState {
  return {
    character_id: id as StableId,
    relationship: relationship(),
    emotion: {
      primary: 'wary',
      secondary: null,
      intensity: 'moderate',
      cause: null,
      expires_after_turns: null,
    },
    behavior: {
      openness: 'low',
      initiative: 'moderate',
      approach: 'guarded',
      outward_style: 'terse',
      hidden_impulse: `${id}_SECRET`,
    },
    goals: { immediate: null, interpersonal: null, long_term: null },
    working_state: {},
    arc: {},
    inventory: [],
    statuses: [],
  };
}

function twoActorGroupState(): GroupRuntimeState {
  let group: GroupRuntimeState = {
    schema_version: '2.0.0',
    revision: 12,
    last_processed_message_id: 'msg_g' as StableId,
    scene: {
      location_id: 'hall' as StableId,
      time: '15:00',
      danger: 'none',
      danger_cause: null,
      present_character_ids: ['kell', 'mara', 'user'] as StableId[],
    },
    world: { flags: {} },
    quests: [],
    actors: {},
    relationships: {},
    present_actor_ids: ['kell', 'mara'] as StableId[],
  } as GroupRuntimeState;
  group = upsertActor(group, actorFixture('kell'));
  group = upsertActor(group, actorFixture('mara'));
  group = setRelationship(group, 'kell' as StableId, ACTOR_USER, createNeutralPairRelationship(0));
  group = setRelationship(group, 'kell' as StableId, 'mara' as StableId, createNeutralPairRelationship(0));
  group = setRelationship(group, 'mara' as StableId, ACTOR_USER, createNeutralPairRelationship(0));
  group = setRelationship(group, 'mara' as StableId, 'kell' as StableId, createNeutralPairRelationship(0));
  return group;
}

function memory(id: string, characterId: string, scopeActor: string): MemoryEntry {
  return {
    schema_version: '1.1.0',
    memory_id: id as StableId,
    character_id: characterId as StableId,
    memory_type: 'episodic',
    status: 'active',
    participants: [characterId] as StableId[],
    event: `${id}_event`,
    emotional_meaning: null,
    consequence: null,
    knowledge_scope: { [scopeActor]: 'full' } as MemoryEntry['knowledge_scope'],
    importance: 'medium',
    salience: 0.5,
    recall_cues: [],
    source_event_ids: ['e'] as StableId[],
    occurred_at: { message_id: 'msg_g' as StableId, world_time: '14:00' },
    created_revision: 3,
    last_recalled_revision: null,
    recall_count: 0,
    supersedes: [],
  } as MemoryEntry;
}

function groupAggregateFixture(): GroupAggregate {
  const state = twoActorGroupState();
  const memories = {
    mem_kell: memory('mem_kell', 'kell', 'kell'),
    mem_mara: memory('mem_mara', 'mara', 'mara'),
  } as Record<StableId, MemoryEntry>;
  return {
    schema_version: '1.1.0',
    group_binding_id: 'group_binding_split' as StableId,
    group_id: 'group_split' as StableId,
    bound_chat_id: 'chat_group_split' as StableId,
    head: {
      checkpoint_id: 'gcp_split' as StableId,
      group_binding_id: 'group_binding_split' as StableId,
      revision: 12,
      state,
      memories,
      state_hash: 'hash',
      created_at: '2026-07-24T00:00:00.000Z',
    },
    checkpoints: [],
    records: [],
    processed_message_ids: [],
    present_character_ids: ['kell', 'mara'] as StableId[],
  } as GroupAggregate;
}

const soloParams = {
  instanceId: 'instance_split_kell' as StableId,
  actorId: 'kell' as StableId,
  characterCore: { schema_version: '1.1.0', character_id: 'kell' } as CharacterCore,
  now: '2026-07-24T11:00:00.000Z',
  checkpointId: 'cp_split' as StableId,
  auditId: 'audit_split' as StableId,
  traceId: 'trace_split' as StableId,
  boundChatId: 'chat_solo_kell' as StableId,
};

describe('migrateGroupToSolo (1.5.3 S5)', () => {
  it('projects only the focal actor into a fresh solo instance with provenance', async () => {
    const group = groupAggregateFixture();
    const solo = await migrateGroupToSolo(group, soloParams);

    expect(solo.instance_id).toBe('instance_split_kell');
    expect(solo.head.state.character_id).toBe('kell');
    expect(solo.head.state.revision).toBe(0);
    expect(solo.head.state.schema_version).toBe('2.0.0');
    // focus→user edge carried as the solo relationship_v2
    expect(solo.head.state.relationship).toEqual(
      group.head.state.relationships[pairKey('kell' as StableId, ACTOR_USER)],
    );
    expect(solo.audit?.[0]?.record_type).toBe('group_migration');
    expect(solo.audit?.[0]?.details.actor_id).toBe('kell');
    expect(solo.audit?.[0]?.details.source_group_id).toBe('group_split');
  });

  it('never leaks foreign actors, pairs, or their memories into the solo instance', async () => {
    const group = groupAggregateFixture();
    const solo = await migrateGroupToSolo(group, soloParams);
    const serialized = JSON.stringify(solo);
    // mara's private impulse and memory must not appear
    expect(serialized).not.toContain('mara_SECRET');
    expect(serialized).not.toContain('mem_mara');
    // only kell-scoped memory carried
    expect(Object.keys(solo.head.memories)).toEqual(['mem_kell']);
  });

  it.each([
    ['full', true],
    ['partial', true],
    ['rumor', true],
    ['unknown', false],
  ] as const)('migrates actor scope %s only when it carries knowledge', async (scope, expected) => {
    const group = groupAggregateFixture();
    const scoped = memory('mem_scoped', 'mara', 'kell');
    scoped.knowledge_scope.kell = scope;
    group.head.memories = { mem_scoped: scoped };

    const solo = await migrateGroupToSolo(group, soloParams);

    expect('mem_scoped' in solo.head.memories).toBe(expected);
  });

  it('does not migrate an actor-owned memory with explicitly unknown scope', async () => {
    const group = groupAggregateFixture();
    const owned = memory('mem_owned_unknown', 'kell', 'kell');
    owned.knowledge_scope.kell = 'unknown';
    group.head.memories = { mem_owned_unknown: owned };

    const solo = await migrateGroupToSolo(group, soloParams);

    expect(solo.head.memories).toEqual({});
  });

  it('leaves the group aggregate untouched', async () => {
    const group = groupAggregateFixture();
    const before = JSON.stringify(group);
    await migrateGroupToSolo(group, soloParams);
    expect(JSON.stringify(group)).toBe(before);
  });

  it('recomputes a valid solo head state_hash', async () => {
    const group = groupAggregateFixture();
    const solo = await migrateGroupToSolo(group, soloParams);
    const expected = await sha256({
      state: solo.head.state,
      memories: solo.head.memories,
    });
    expect(solo.head.state_hash).toBe(expected);
  });
});
