import {
  CAMPAIGN_SCHEMA_VERSION,
  PROPOSAL_SCHEMA_VERSION,
  SCHEMA_VERSION,
  type CampaignRuntimeState,
  type EventProposal,
  type RuntimeState,
} from '@character-state-engine/contracts';
import {
  RELATIONSHIP_LEVEL_RANGES,
  createUnknownRelationship,
  relationshipValueFromNumber,
} from '@character-state-engine/core';

export const id = 'gatehouse_visit';
export const characterId = 'visitor';
export const originalTurn = 'The guard hands me the brass key.';
export const editedTurn = 'The guard leaves the brass key on the hook.';
export const keyDraft = 'I use the brass key to unlock the archive.';
export const secretDraft = 'There is a hidden tunnel beneath the archive.';

export function demoInputs() {
  const config = {
    schema_version: SCHEMA_VERSION,
    config_id: 'gatehouse',
    level_ranges: RELATIONSHIP_LEVEL_RANGES,
    status_guidance: {},
  };
  const card = {
    schema_version: SCHEMA_VERSION,
    character_id: characterId,
    identity: { display_name: 'Gatehouse visitor' },
    central_drive: 'Visit the archive.',
    psychological_engine: {},
    values: [],
    fears: [],
    contradictions: [],
    behavioral_expression: {},
    voice: {},
    agency: {},
    boundaries: [],
  };
  const relationship = createUnknownRelationship();
  relationship.dimensions.trust = { ...relationshipValueFromNumber(4), min: 4, max: 4 };
  const state: RuntimeState = {
    schema_version: SCHEMA_VERSION,
    character_id: characterId,
    revision: 0,
    last_processed_message_id: null,
    scene: {
      location_id: 'gatehouse',
      time: '09:00',
      danger: 'none',
      danger_cause: null,
      present_character_ids: [characterId, 'guard'],
    },
    relationship,
    emotion: {
      primary: 'calm', secondary: null, intensity: 'none', cause: null, expires_after_turns: null,
    },
    behavior: {
      openness: 'low', initiative: 'low', approach: 'wait at the gate',
      outward_style: 'polite', hidden_impulse: null,
    },
    goals: { immediate: null, interpersonal: null, long_term: null },
    working_state: {},
    arc: {},
    world: { flags: {} },
    inventory: [],
    statuses: [],
    quests: [],
  };

  const assistantMessageId = 'turn_1_guard';
  const sourceMessageIds = ['turn_1_user', assistantMessageId];
  const eventId = 'event_brass_key_transfer';
  const evidence = {
    source_event_id: eventId,
    evidence_message_ids: sourceMessageIds,
    confidence: 1,
  };
  const proposal: EventProposal = {
    schema_version: PROPOSAL_SCHEMA_VERSION,
    proposal_id: 'turn_1_proposal',
    character_id: characterId,
    base_revision: state.revision,
    source_message_ids: sourceMessageIds,
    events: [{
      event_id: eventId,
      event_type: 'item_transfer',
      summary: originalTurn,
      witnesses: [characterId, 'guard'],
      confidence: 1,
    }],
    operations: [
      {
        ...evidence,
        operation_id: 'add_brass_key',
        op: 'add_item',
        reason: 'The guard handed the key to the visitor.',
        payload: { item_id: 'brass_key', name: 'brass key', quantity: 1, condition: null },
      },
      {
        ...evidence,
        operation_id: 'remember_brass_key',
        op: 'create_memory',
        reason: 'The key handoff matters for entering the archive.',
        payload: {
          memory_type: 'episodic',
          participants: [characterId, 'guard'],
          event: 'guard gave me the brass key',
          emotional_meaning: null,
          consequence: null,
          importance: 'medium',
          recall_cues: ['brass key', 'guard'],
          knowledge_scope: { [characterId]: 'full', guard: 'full' },
        },
      },
      {
        ...evidence,
        operation_id: 'trust_guard',
        op: 'add_relationship_delta',
        reason: 'The guard followed through on the handoff.',
        payload: { scale: 'trust', delta: 1, novelty_key: 'guard_handed_over_key' },
      },
    ],
  };
  const context = {
    expectedCharacterId: characterId,
    expectedBaseRevision: state.revision,
    expectedSourceMessageIds: sourceMessageIds,
    expectedAssistantMessageId: assistantMessageId,
  };
  return { id, config, card, state, proposal, context, draft: keyDraft };
}

export function campaignKnowledge(): CampaignRuntimeState {
  const source = {
    confidence: 1,
    source_event_ids: [],
    source_refs: [],
    valid_from_revision: 0,
    invalidated_at_revision: null,
  };
  return {
    schema_version: CAMPAIGN_SCHEMA_VERSION,
    campaign_id: 'archive',
    branch_id: 'main',
    revision: 0,
    world: { flags: {}, locations: {} },
    objectives: {},
    items: {},
    facts: {
      hidden_tunnel: {
        ...source,
        fact_id: 'hidden_tunnel',
        proposition: secretDraft,
        subject_ids: ['tunnel'],
      },
    },
    beliefs: {
      guard_knows_tunnel: {
        ...source,
        belief_id: 'guard_knows_tunnel',
        knower_id: 'guard',
        fact_id: 'hidden_tunnel',
        proposition: secretDraft,
        epistemic_status: 'confirmed',
      },
      visitor_believes_tunnel_sealed: {
        ...source,
        belief_id: 'visitor_believes_tunnel_sealed',
        knower_id: characterId,
        fact_id: 'hidden_tunnel',
        proposition: 'The old tunnel was sealed years ago.',
        epistemic_status: 'false_belief',
      },
      visitor_heard_rumor: {
        ...source,
        belief_id: 'visitor_heard_rumor',
        knower_id: characterId,
        fact_id: null,
        proposition: 'The archivist fled the city.',
        epistemic_status: 'rumor',
      },
    },
    unresolved_threads: {},
    trackers: {},
    tracker_triggers: {},
    latest_handoff_id: null,
  };
}
