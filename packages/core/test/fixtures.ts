import { SCHEMA_VERSION } from '@character-state-engine/contracts';
import type { CharacterCore, RelationshipConfig, RuntimeState } from '@character-state-engine/contracts';
import {
  createUnknownRelationship,
  RELATIONSHIP_LEVEL_RANGES,
  relationshipValueFromNumber,
} from '../src/relationship-model-v2.js';

export function characterFixture(): CharacterCore {
  return {
    schema_version: SCHEMA_VERSION,
    character_id: 'mara_voss',
    identity: { display_name: 'Mara Voss', role: 'Archivist' },
    central_drive: 'Recover the missing catalogue.',
    psychological_engine: { decision_pattern: 'Verify the route before moving.' },
    values: ['Keep promises.'],
    fears: ['Losing the trail.'],
    contradictions: ['Values a second opinion and prefers to work alone.'],
    behavioral_expression: { baseline: 'Checks the nearest exit.' },
    voice: { register: 'Direct and practical.' },
    agency: { self_directed_goals: ['Reach the archive.'] },
    boundaries: ['Ask before borrowing tools.'],
  };
}

export function relationshipFixture(): RelationshipConfig {
  return {
    schema_version: SCHEMA_VERSION,
    config_id: 'archive_relationship',
    level_ranges: RELATIONSHIP_LEVEL_RANGES,
    status_guidance: { acquaintances: 'Build trust through shared work.' },
  };
}

export function stateFixture(): RuntimeState {
  const relationship = createUnknownRelationship();
  relationship.declared_status = 'acquaintances';
  relationship.dimensions.trust = relationshipValueFromNumber(34);
  relationship.dimensions.warmth = relationshipValueFromNumber(18);

  return {
    schema_version: SCHEMA_VERSION,
    character_id: 'mara_voss',
    revision: 0,
    last_processed_message_id: null,
    scene: {
      location_id: 'service_tunnel',
      time: '23:48',
      danger: 'moderate',
      danger_cause: 'A patrol is approaching.',
      present_character_ids: ['mara_voss', 'user'],
    },
    relationship,
    emotion: {
      primary: 'irritation',
      secondary: null,
      intensity: 'moderate',
      cause: 'The service gate is locked.',
      expires_after_turns: null,
    },
    behavior: {
      openness: 'low',
      initiative: 'high',
      approach: 'defensive',
      outward_style: 'Businesslike.',
      hidden_impulse: 'Keep the route clear.',
    },
    goals: {
      immediate: 'Reach the north gate.',
      interpersonal: 'Check the plan together.',
      long_term: 'Recover the catalogue.',
    },
    working_state: { current_situation: 'Waiting in the service tunnel.' },
    arc: { id: 'recover_archive', status: 'active' },
    world: { flags: { alarm_level: 1, patrol_alerted: true } },
    inventory: [{ item_id: 'laboratory_key', name: 'Laboratory key', quantity: 1, condition: 'working' }],
    statuses: [],
    quests: [
      { quest_id: 'recover_archive', title: 'Recover the catalogue', status: 'active', stage: 'reach_north_gate' },
    ],
  };
}
