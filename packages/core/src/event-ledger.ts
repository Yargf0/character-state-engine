import {
  EVENT_LEDGER_VERSION,
  type EventScope,
  type KnowledgeAcquisition,
  type KnowledgeTransfer,
  type MessageSourceRef,
  type ObservedEvent,
  type StableId,
} from '@character-state-engine/contracts';
import { deepClone, sha256, stableId, stableStringify } from './utils.js';

export interface ObservedEventCandidate {
  event_id?: StableId;
  event_type: StableId;
  summary: string;
  scope: EventScope;
  actor_id: StableId | null;
  target_ids: StableId[];
  participant_ids: StableId[];
  witness_ids: StableId[];
  absent_character_ids: StableId[];
  secrecy: ObservedEvent['secrecy'];
  source_refs: MessageSourceRef[];
  confidence: number;
}

function uniqueSorted(values: StableId[]): StableId[] {
  return [...new Set(values)].sort();
}

function normalizedScope(scope: EventScope): EventScope {
  return {
    campaign_id: scope.campaign_id,
    branch_id: scope.branch_id,
    scene_id: scope.scene_id,
    character_instance_ids: uniqueSorted(scope.character_instance_ids),
  };
}

function normalizedRefs(refs: MessageSourceRef[]): MessageSourceRef[] {
  return refs
    .map((ref) => ({ ...ref }))
    .sort((left, right) =>
      `${left.chat_binding_id}:${left.chronological_index ?? -1}:${left.message_id}:${left.swipe_id ?? ''}`
        .localeCompare(
          `${right.chat_binding_id}:${right.chronological_index ?? -1}:${right.message_id}:${right.swipe_id ?? ''}`,
        ),
    );
}

export async function observedEventIdentityKey(
  candidate: ObservedEventCandidate,
): Promise<string> {
  return sha256({
    scope: normalizedScope(candidate.scope),
    event_type: candidate.event_type,
    actor_id: candidate.actor_id,
    target_ids: uniqueSorted(candidate.target_ids),
    source_span: normalizedRefs(candidate.source_refs).map((ref) => ({
      message_id: ref.message_id,
      chat_binding_id: ref.chat_binding_id,
      swipe_id: ref.swipe_id,
      content_hash: ref.content_hash,
    })),
  });
}

export async function resolveObservedEvent(
  existing: readonly ObservedEvent[],
  candidate: ObservedEventCandidate,
  now = new Date().toISOString(),
): Promise<{ event: ObservedEvent; created: boolean }> {
  const identityKey = await observedEventIdentityKey(candidate);
  const found = existing.find((event) => event.identity_key === identityKey);
  if (found) return { event: deepClone(found), created: false };
  if (
    candidate.event_id &&
    existing.some((event) => event.event_id === candidate.event_id)
  ) {
    throw new Error('OBSERVED_EVENT_IDENTITY_COLLISION');
  }
  const absent = new Set(candidate.absent_character_ids);
  const witnesses = uniqueSorted(candidate.witness_ids).filter(
    (characterId) => !absent.has(characterId),
  );
  const event: ObservedEvent = {
    ledger_version: EVENT_LEDGER_VERSION,
    event_id: candidate.event_id ?? stableId('observed_event', identityKey),
    identity_key: identityKey,
    event_type: candidate.event_type,
    summary: candidate.summary.trim().slice(0, 2_000),
    scope: deepClone(candidate.scope),
    actor_id: candidate.actor_id,
    target_ids: uniqueSorted(candidate.target_ids),
    participant_ids: uniqueSorted(candidate.participant_ids),
    witness_ids: witnesses,
    absent_character_ids: uniqueSorted(candidate.absent_character_ids),
    secrecy: candidate.secrecy,
    source_refs: normalizedRefs(candidate.source_refs),
    confidence: Math.max(0, Math.min(1, candidate.confidence)),
    created_at: now,
  };
  return { event, created: true };
}

export async function knowledgeTransferIdentityKey(input: {
  event_id: StableId | null;
  scope: EventScope;
  knower_id: StableId;
  source_character_id: StableId | null;
  acquisition: KnowledgeAcquisition;
  proposition: string;
  source_refs: MessageSourceRef[];
}): Promise<string> {
  return sha256({
    event_id: input.event_id,
    scope: normalizedScope(input.scope),
    knower_id: input.knower_id,
    source_character_id: input.source_character_id,
    acquisition: input.acquisition,
    proposition: input.proposition.trim(),
    refs: normalizedRefs(input.source_refs).map((ref) => ({
      message_id: ref.message_id,
      chat_binding_id: ref.chat_binding_id,
      content_hash: ref.content_hash,
      swipe_id: ref.swipe_id,
    })),
  });
}

export async function createKnowledgeTransfer(
  input: Omit<KnowledgeTransfer, 'transfer_id' | 'created_at'>,
  now = new Date().toISOString(),
): Promise<KnowledgeTransfer> {
  const identityKey = await knowledgeTransferIdentityKey(input);
  return {
    ...deepClone(input),
    transfer_id: stableId('knowledge_transfer', identityKey),
    proposition: input.proposition.trim().slice(0, 2_000),
    confidence: Math.max(0, Math.min(1, input.confidence)),
    source_refs: normalizedRefs(input.source_refs),
    created_at: now,
  };
}

export async function directKnowledgeForWitnesses(
  event: ObservedEvent,
  revision: number,
): Promise<KnowledgeTransfer[]> {
  const absent = new Set(event.absent_character_ids);
  return Promise.all(
    uniqueSorted(event.witness_ids)
      .filter((knowerId) => !absent.has(knowerId))
      .map((knowerId) =>
        createKnowledgeTransfer({
          event_id: event.event_id,
          scope: event.scope,
          knower_id: knowerId,
          source_character_id: null,
          acquisition: 'direct',
          proposition: event.summary,
          confidence: event.confidence,
          source_refs: event.source_refs,
          created_revision: revision,
          invalidated_at_revision: null,
        }, event.created_at),
      ),
  );
}

export function canCharacterKnowEvent(
  event: ObservedEvent,
  transfers: readonly KnowledgeTransfer[],
  characterId: StableId,
  revision: number,
): boolean {
  const hasTrustedTransfer = transfers.some(
    (transfer) =>
      transfer.event_id === event.event_id &&
      transfer.knower_id === characterId &&
      ['direct', 'told'].includes(transfer.acquisition) &&
      transfer.created_revision <= revision &&
      (transfer.invalidated_at_revision === null ||
        transfer.invalidated_at_revision > revision),
  );
  if (event.absent_character_ids.includes(characterId)) {
    return hasTrustedTransfer;
  }
  return event.witness_ids.includes(characterId) || hasTrustedTransfer;
}

export function eventLedgerHash(events: readonly ObservedEvent[]): Promise<string> {
  return sha256(stableStringify([...events].sort((a, b) => a.event_id.localeCompare(b.event_id))));
}
