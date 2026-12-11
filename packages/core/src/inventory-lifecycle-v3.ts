import {
  OBSERVATION_V3_SCHEMA_VERSION,
  type CanonicalTransitionV3,
  type CharacterProjectionV3,
  type EvidenceBatchV3,
  type InventoryCustodyRecordV3,
  type ObservationRecordV3,
  type StableId,
  type SubjectRefV3,
  type ValueRegistryEntryV3,
} from '@character-state-engine/contracts';
import { observationPredicateV3 } from './predicate-catalog-v3.js';
import { sha256, stableId, stableUnicodeId } from './utils.js';

export const INVENTORY_LIFECYCLE_RULE_VERSION_V3 = '3.0.1' as const;

const UNIQUE_ACTIVE_ITEM_REFS = new Set([
  'it', 'this', 'that', 'the item', 'the object',
  'это', 'этот предмет', 'эта вещь', 'его', 'её',
]);

function eligible(observation: ObservationRecordV3, characterId: StableId): boolean {
  if (observation.status !== 'accepted' || observation.subject.kind !== 'actor') return false;
  if (observation.subject.actor_id !== characterId || observation.polarity !== 'affirmed') return false;
  if (['past', 'future', 'attempted', 'interrupted', 'unknown'].includes(observation.temporal_mode)) return false;
  if (['planned', 'conditional', 'hypothetical', 'uncertain', 'hearsay', 'unknown'].includes(observation.epistemic_mode)) return false;
  return true;
}

function registries(batches: readonly EvidenceBatchV3[]): {
  values: Map<StableId, ValueRegistryEntryV3>;
  subjects: Map<StableId, SubjectRefV3>;
} {
  const values = new Map<StableId, ValueRegistryEntryV3>();
  const subjects = new Map<StableId, SubjectRefV3>();
  for (const batch of batches) {
    for (const value of batch.values) values.set(value.value_id, value);
    for (const mention of batch.mentions) subjects.set(mention.mention_id, mention.subject);
  }
  return { values, subjects };
}

function normalizedLabel(value: ValueRegistryEntryV3): string {
  return String(value.normalized_value).normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

function transition(
  domainAction: CanonicalTransitionV3 & { domain: 'inventory' },
): CanonicalTransitionV3 {
  return domainAction;
}

export async function reduceInventoryObservationsV3(
  projection: CharacterProjectionV3,
  observations: readonly ObservationRecordV3[],
  evidenceBatches: readonly EvidenceBatchV3[],
): Promise<CanonicalTransitionV3[]> {
  const { values, subjects } = registries(evidenceBatches);
  const active = new Map(
    projection.inventory.records
      .filter((record) => record.status === 'held')
      .map((record) => [record.normalized_label, structuredClone(record)]),
  );
  const preStateHash = await sha256(projection);
  const transitions: CanonicalTransitionV3[] = [];
  for (const observation of observations) {
    if (!eligible(observation, projection.character_id) || observation.subject.kind !== 'actor') continue;
    const predicate = observationPredicateV3(observation.predicate_id);
    if (!predicate || predicate.domain !== 'inventory' || !predicate.lifecycle_signal) continue;
    const item = values.get(observation.arguments[0]!);
    if (!item || item.kind !== 'entity' || item.span_id !== observation.evidence_ref.span_id) continue;
    let label = item.quote.trim();
    let normalized = normalizedLabel(item);
    if (!label || !normalized) continue;
    const signal = predicate.lifecycle_signal;
    let current = active.get(normalized);
    if (!current && UNIQUE_ACTIVE_ITEM_REFS.has(normalized) && active.size === 1) {
      current = [...active.values()][0]!;
      label = current.label;
      normalized = current.normalized_label;
    }
    if (signal === 'possess') {
      if (UNIQUE_ACTIVE_ITEM_REFS.has(normalizedLabel(item))) continue;
      if (current) continue;
      const itemId = stableUnicodeId('inventory_item', `${observation.subject.actor_id}:${normalized}`);
      const record: InventoryCustodyRecordV3 = {
        record_id: stableId('inventory_custody', `${itemId}:${observation.observation_id}`),
        item_id: itemId,
        actor_id: observation.subject.actor_id,
        label,
        normalized_label: normalized,
        quantity: 1,
        condition: null,
        status: 'held',
        opened_revision: projection.revision + 1,
        closed_revision: null,
        counterparty: null,
        evidence_observation_ids: [observation.observation_id],
        provenance: 'observed',
      };
      const transitionId = stableId('v3_transition', `inventory:open:${record.record_id}`);
      transitions.push(transition({
        schema_version: OBSERVATION_V3_SCHEMA_VERSION,
        transition_id: transitionId,
        domain: 'inventory',
        action: { type: 'inventory_open_custody', record },
        observation_ids: [observation.observation_id],
        rule_id: 'inventory.open_from_observed_custody',
        rule_version: INVENTORY_LIFECYCLE_RULE_VERSION_V3,
        pre_state_hash: preStateHash,
        idempotency_key: stableId('v3_idempotency', transitionId),
        committed_revision: null,
      }));
      active.set(normalized, record);
      continue;
    }
    if (!current) continue;
    const status = signal === 'transfer' ? 'transferred'
      : signal === 'destroy' ? 'destroyed'
        : signal === 'lose' ? 'lost' : null;
    if (!status) continue;
    const counterparty = signal === 'transfer'
      ? structuredClone(subjects.get(observation.arguments[1]!) ?? null)
      : null;
    if (signal === 'transfer' && !counterparty) continue;
    if (signal === 'transfer' && (
      counterparty?.kind === 'scene' || counterparty?.kind === 'ambiguous' ||
      (counterparty?.kind === 'actor' && counterparty.actor_id === observation.subject.actor_id)
    )) continue;
    const transitionId = stableId(
      'v3_transition',
      `inventory:close:${current.record_id}:${status}:${observation.observation_id}`,
    );
    transitions.push(transition({
      schema_version: OBSERVATION_V3_SCHEMA_VERSION,
      transition_id: transitionId,
      domain: 'inventory',
      action: {
        type: 'inventory_close_custody',
        record_id: current.record_id,
        status,
        counterparty,
      },
      observation_ids: [observation.observation_id],
      rule_id: `inventory.close_from_observed_${status}`,
      rule_version: INVENTORY_LIFECYCLE_RULE_VERSION_V3,
      pre_state_hash: preStateHash,
      idempotency_key: stableId('v3_idempotency', transitionId),
      committed_revision: null,
    }));
    active.delete(normalized);
  }
  return transitions;
}

export function applyInventoryTransitionsV3(
  projection: CharacterProjectionV3,
  transitions: readonly CanonicalTransitionV3[],
  resultingRevision: number,
): CharacterProjectionV3 {
  const next = structuredClone(projection);
  for (const transition of transitions) {
    if (transition.domain !== 'inventory') continue;
    const action = transition.action;
    if (action.type === 'inventory_open_custody') {
      if (!next.inventory.records.some((record) => record.record_id === action.record.record_id)) {
        next.inventory.records.push(structuredClone(action.record));
      }
      continue;
    }
    const record = next.inventory.records.find((entry) => entry.record_id === action.record_id);
    if (!record) throw new Error(`V3_INVENTORY_CUSTODY_NOT_FOUND:${action.record_id}`);
    record.status = action.status;
    record.closed_revision = resultingRevision;
    record.counterparty = structuredClone(action.counterparty);
    record.evidence_observation_ids = [...new Set([
      ...record.evidence_observation_ids,
      ...transition.observation_ids,
    ])];
  }
  next.inventory.records.sort((left, right) => left.record_id.localeCompare(right.record_id));
  next.revision = resultingRevision;
  return next;
}
