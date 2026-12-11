import type {
  RelationshipConfig,
  RuntimeState,
} from '@character-state-engine/contracts';

/** Status is authored/confirmed truth; metrics never derive or advance it. */
export function relationshipStatusGuidance(
  state: RuntimeState,
  config: RelationshipConfig,
): string | null {
  return config.status_guidance[state.relationship.declared_status] ?? null;
}
