import type {
  EvidenceBatchV3,
  EvidenceEventV3,
  EvidenceSpanV3,
  MentionRegistryEntryV3,
  StableId,
  SubjectRefV3,
  ValueRegistryEntryV3,
} from '@character-state-engine/contracts';
import { OBSERVATION_V3_SCHEMA_VERSION } from '@character-state-engine/contracts';
import { sha256, stableId, stableStringify } from './utils.js';

export interface EvidenceParticipantV3 {
  actor_id: StableId;
  ref: string;
  aliases: string[];
  role: 'user' | 'character';
}

export interface NormalizeEvidenceOptionsV3 {
  participants: EvidenceParticipantV3[];
  scene_id?: StableId;
  created_at?: string;
}

const WORD = /[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu;
const FIRST_PERSON = /^(?:i|me|my|mine|myself|я|меня|мне|мой|моя|моё|мои|себя)$/iu;
const SECOND_PERSON = /^(?:you|your|yours|yourself|ты|тебя|тебе|твой|твоя|твоё|твои|вы|вас|вам|ваш|ваша|ваше|ваши)$/iu;
const INCLUSIVE_PLURAL = /^(?:we|us|our|ours|ourselves|мы|нас|нам|наш|наша|наше|наши)$/iu;
const THIRD_PERSON = /^(?:she|her|hers|herself|she's|he|him|his|himself|he's|they|them|their|theirs|themselves|they're|она|её|ей|неё|себе|он|его|ему|него|они|их|им|них)$/iu;
const CLOCK = /^(?:[01]?\d|2[0-3]):[0-5]\d$/u;
const NUMBER = /^\d+(?:[.,]\d+)?$/u;
const DURATION_UNIT = /^(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|секунд\p{L}*|минут\p{L}*|час\p{L}*|дн\p{L}*|недел\p{L}*|месяц\p{L}*|год\p{L}*)$/iu;

function normalized(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu, ' ').trim();
}

function trimRange(text: string, start: number, end: number): [number, number] | null {
  while (start < end && /\s/u.test(text[start]!)) start += 1;
  while (end > start && /\s/u.test(text[end - 1]!)) end -= 1;
  return start < end ? [start, end] : null;
}

/** Split only on stable clause boundaries; offsets always refer to source text. */
export function atomicEvidenceRangesV3(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const boundary = /[.!?]+(?:\s+|$)|[\r\n]+|[;,]\s+(?=(?:but|however|while|and\s+then|then|но|однако|пока|затем|а\s+потом)\b)/giu;
  let start = 0;
  for (const match of text.matchAll(boundary)) {
    const matchStart = match.index;
    const raw = match[0];
    const punctuationLength = raw.match(/^[.!?;,]+/u)?.[0].length ?? 0;
    const end = punctuationLength > 0 ? matchStart + punctuationLength : matchStart;
    const trimmed = trimRange(text, start, end);
    if (trimmed) ranges.push({ start: trimmed[0], end: trimmed[1] });
    start = matchStart + raw.length;
  }
  const tail = trimRange(text, start, text.length);
  if (tail) ranges.push({ start: tail[0], end: tail[1] });
  return ranges;
}

function evidenceStyle(text: string): EvidenceSpanV3['style'] {
  if (/^\s*(?:ooc\s*:|\[ooc\]|\(\()/iu.test(text)) return 'ooc';
  if (/^\s*["“«]|["”»]\s*$/u.test(text)) return 'dialogue';
  return 'narration';
}

function actorForAuthor(
  author: EvidenceEventV3['author'],
  participants: readonly EvidenceParticipantV3[],
): EvidenceParticipantV3 | null {
  if (author === 'system') return null;
  return participants.find((participant) => participant.role === author) ?? null;
}

function subjectForAliases(
  aliases: readonly EvidenceParticipantV3[],
): SubjectRefV3 {
  if (aliases.length === 1) return { kind: 'actor', actor_id: aliases[0]!.actor_id };
  return { kind: 'ambiguous', candidate_refs: aliases.map((entry) => entry.actor_id).sort() };
}

function mentionId(
  spanId: StableId,
  start: number,
  end: number,
  basis: MentionRegistryEntryV3['basis'],
): StableId {
  return stableId('v3_mention', `${spanId}:${start}:${end}:${basis}`);
}

function buildMentions(
  span: EvidenceSpanV3,
  participants: readonly EvidenceParticipantV3[],
): MentionRegistryEntryV3[] {
  const aliasMap = new Map<string, EvidenceParticipantV3[]>();
  const derivedAliasTokens = new Set<string>();
  const registerAlias = (
    alias: string,
    participant: EvidenceParticipantV3,
    derived = false,
  ): void => {
    const key = normalized(alias);
    if (!key) return;
    const entries = aliasMap.get(key) ?? [];
    if (!entries.some((entry) => entry.actor_id === participant.actor_id)) entries.push(participant);
    aliasMap.set(key, entries);
    if (derived) derivedAliasTokens.add(key);
  };
  for (const participant of participants) {
    for (const alias of [participant.ref, participant.actor_id, ...participant.aliases]) {
      registerAlias(alias, participant);
    }
    // Character cards commonly expose a full display name while narration uses
    // one capitalized name component. Register only name-like components and
    // retain ambiguity when the same component belongs to several actors.
    for (const alias of participant.aliases) {
      const tokens = alias.match(/[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu) ?? [];
      if (tokens.length < 2) continue;
      for (const token of tokens) {
        if (token.length >= 3 && /^\p{Lu}/u.test(token)) registerAlias(token, participant, true);
      }
    }
  }
  const speaker = actorForAuthor(span.author, participants);
  const addressees = speaker
    ? participants.filter((participant) => participant.actor_id !== speaker.actor_id)
    : [];
  const mentions: MentionRegistryEntryV3[] = [];
  const add = (
    start: number,
    end: number,
    quote: string,
    subject: SubjectRefV3,
    basis: MentionRegistryEntryV3['basis'],
  ): void => {
    mentions.push({
      mention_id: mentionId(span.span_id, start, end, basis),
      span_id: span.span_id,
      start,
      end,
      quote,
      subject,
      basis,
    });
  };

  if (speaker) add(span.start, span.start, '', { kind: 'actor', actor_id: speaker.actor_id }, 'speaker_anchor');
  if (addressees.length === 1) {
    add(span.start, span.start, '', { kind: 'actor', actor_id: addressees[0]!.actor_id }, 'addressee_anchor');
  }

  const words = [...span.quote.matchAll(WORD)];
  for (let index = 0; index < words.length; index += 1) {
    const match = words[index]!;
    const quote = match[0];
    const localStart = match.index;
    const start = span.start + localStart;
    const end = start + quote.length;
    const value = normalized(quote);
    if (FIRST_PERSON.test(value) && speaker) {
      add(start, end, quote, { kind: 'actor', actor_id: speaker.actor_id }, 'author_pronoun');
      continue;
    }
    if (SECOND_PERSON.test(value) && addressees.length === 1) {
      add(start, end, quote, { kind: 'actor', actor_id: addressees[0]!.actor_id }, 'addressee_pronoun');
      continue;
    }
    if (INCLUSIVE_PLURAL.test(value) && speaker && addressees.length > 0) {
      add(start, end, quote, {
        kind: 'group', actor_ids: [speaker.actor_id, ...addressees.map((entry) => entry.actor_id)].sort(),
      }, 'inclusive_plural');
      continue;
    }
    const aliasKey = value.replace(/['’]s$/u, '');
    const aliases = aliasMap.get(aliasKey);
    if (aliases?.length && (!derivedAliasTokens.has(aliasKey) || /^\p{Lu}/u.test(quote))) {
      add(start, end, quote, subjectForAliases(aliases), aliases.length === 1 ? 'trusted_alias' : 'ambiguous_alias');
      continue;
    }
    if (THIRD_PERSON.test(value)) {
      add(start, end, quote, {
        kind: 'ambiguous',
        candidate_refs: participants.map((participant) => participant.actor_id).sort(),
      }, 'third_person_pronoun');
      continue;
    }
    const blockedSentenceInitial = /^(?:i|yesterday|tomorrow|later|suddenly|then|the|a|an|after|before|once|when|я|вчера|завтра|потом|затем|вдруг|это|после|до|когда)$/iu;
    if (/^\p{Lu}/u.test(quote) && !blockedSentenceInitial.test(quote)) {
      add(start, end, quote, {
        kind: 'third_party',
        mention_id: mentionId(span.span_id, start, end, 'third_party_name'),
        label: quote,
      }, 'third_party_name');
    }
  }
  const multiAliases = new Map<string, EvidenceParticipantV3[]>();
  for (const participant of participants) {
    for (const alias of [participant.ref, ...participant.aliases].filter((value) => /\s/u.test(value.trim()))) {
      const key = normalized(alias);
      const entries = multiAliases.get(key) ?? [];
      if (!entries.some((entry) => entry.actor_id === participant.actor_id)) entries.push(participant);
      multiAliases.set(key, entries);
    }
  }
  for (const [alias, matches] of multiAliases) {
    const escaped = alias.split(/\s+/u)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
      .join('\\s+');
    for (const match of span.quote.matchAll(new RegExp(`\\b${escaped}\\b`, 'giu'))) {
      const quote = match[0];
      const start = span.start + match.index;
      const end = start + quote.length;
      for (let index = mentions.length - 1; index >= 0; index -= 1) {
        const mention = mentions[index]!;
        if (
          mention.quote.length > 0 &&
          mention.start >= start && mention.end <= end &&
          (mention.start !== start || mention.end !== end)
        ) {
          mentions.splice(index, 1);
        }
      }
      if (mentions.some((entry) => entry.start === start && entry.end === end)) continue;
      add(
        start,
        end,
        quote,
        subjectForAliases(matches),
        matches.length === 1 ? 'trusted_alias' : 'ambiguous_alias',
      );
    }
  }
  const quotedMentions = mentions.filter((entry) => entry.quote.length > 0);
  if (quotedMentions.length > 0) {
    const hasGroundedParticipant = quotedMentions.some((entry) =>
      entry.subject.kind === 'actor' || entry.subject.kind === 'group');
    if (hasGroundedParticipant) {
      return mentions.filter((entry) =>
        entry.basis !== 'speaker_anchor' && entry.basis !== 'addressee_anchor');
    }
  }
  return mentions;
}

function resolveMessageCoreferences(
  spans: readonly EvidenceSpanV3[],
  mentions: readonly MentionRegistryEntryV3[],
  participants: readonly EvidenceParticipantV3[],
): MentionRegistryEntryV3[] {
  const messageBySpan = new Map(spans.map((span) => [span.span_id, span.message_id]));
  const spanById = new Map(spans.map((span) => [span.span_id, span]));
  const explicitActorsByMessage = new Map<StableId, Set<StableId>>();
  const authorActorsByMessage = new Map<StableId, Set<StableId>>();
  for (const mention of mentions) {
    const messageId = messageBySpan.get(mention.span_id);
    if (!messageId) continue;
    if (mention.basis === 'author_pronoun' && mention.subject.kind === 'actor') {
      const actors = authorActorsByMessage.get(messageId) ?? new Set<StableId>();
      actors.add(mention.subject.actor_id);
      authorActorsByMessage.set(messageId, actors);
    }
    if (mention.basis !== 'trusted_alias' && mention.basis !== 'exact_ref') continue;
    if (mention.subject.kind !== 'actor') continue;
    const actors = explicitActorsByMessage.get(messageId) ?? new Set<StableId>();
    actors.add(mention.subject.actor_id);
    explicitActorsByMessage.set(messageId, actors);
  }
  return mentions.map((mention) => {
    if (mention.basis !== 'third_person_pronoun') return mention;
    const messageId = messageBySpan.get(mention.span_id);
    const actors = messageId ? explicitActorsByMessage.get(messageId) : undefined;
    let actorId = actors?.size === 1 ? [...actors][0]! : null;
    if (!actorId && messageId) {
      const span = spanById.get(mention.span_id);
      const characterActors = participants.filter((entry) => entry.role === 'character');
      if (span?.author === 'character' && characterActors.length === 1) {
        actorId = characterActors[0]!.actor_id;
      } else if (
        span?.author === 'user' &&
        authorActorsByMessage.get(messageId)?.size === 1 &&
        characterActors.length === 1
      ) {
        actorId = characterActors[0]!.actor_id;
      }
    }
    if (!actorId) return mention;
    return {
      ...mention,
      mention_id: mentionId(mention.span_id, mention.start, mention.end, 'resolved_coreference'),
      subject: { kind: 'actor', actor_id: actorId },
      basis: 'resolved_coreference',
    };
  });
}

function pruneAnchorsWithGroundedMentions(
  mentions: readonly MentionRegistryEntryV3[],
): MentionRegistryEntryV3[] {
  const groundedSpans = new Set(mentions.flatMap((entry) =>
    entry.quote.length > 0 && (entry.subject.kind === 'actor' || entry.subject.kind === 'group')
      ? [entry.span_id]
      : []));
  return mentions.filter((entry) =>
    !groundedSpans.has(entry.span_id) ||
    (entry.basis !== 'speaker_anchor' && entry.basis !== 'addressee_anchor'));
}

function buildValues(span: EvidenceSpanV3): ValueRegistryEntryV3[] {
  const words = [...span.quote.matchAll(WORD)];
  const values: ValueRegistryEntryV3[] = [];
  const add = (
    start: number,
    end: number,
    quote: string,
    kind: ValueRegistryEntryV3['kind'],
    value: string | number,
  ): void => {
    values.push({
      value_id: stableId('v3_value', `${span.span_id}:${start}:${end}:${kind}`),
      span_id: span.span_id,
      start,
      end,
      quote,
      kind,
      normalized_value: value,
    });
  };
  for (let index = 0; index < words.length; index += 1) {
    const match = words[index]!;
    const quote = match[0];
    const start = span.start + match.index;
    const end = start + quote.length;
    if (CLOCK.test(quote)) add(start, end, quote, 'clock_time', quote);
    if (NUMBER.test(quote)) {
      const next = words[index + 1];
      if (next && DURATION_UNIT.test(next[0])) {
        const durationEnd = span.start + next.index + next[0].length;
        add(start, durationEnd, span.quote.slice(match.index, next.index + next[0].length), 'duration', normalized(span.quote.slice(match.index, next.index + next[0].length)));
      } else {
        add(start, end, quote, 'quantity', Number(quote.replace(',', '.')));
      }
    }
  }
  for (const match of span.quote.matchAll(/\b(?:[01]?\d|2[0-3]):[0-5]\d\b/gu)) {
    const quote = match[0];
    const start = span.start + match.index;
    add(start, start + quote.length, quote, 'clock_time', quote);
  }
  for (const match of span.quote.matchAll(/["“«]([^"”»]{1,80})["”»]/gu)) {
    const quote = match[1]!;
    const start = span.start + match.index + 1;
    add(start, start + quote.length, quote, 'label', normalized(quote));
  }
  return values;
}

export async function normalizeEvidenceV3(
  events: readonly EvidenceEventV3[],
  options: NormalizeEvidenceOptionsV3,
): Promise<EvidenceBatchV3> {
  const ordered = [...events].sort((left, right) =>
    left.chronological_index - right.chronological_index || left.message_id.localeCompare(right.message_id));
  const batchId = stableId('v3_evidence_batch', stableStringify(ordered.map((event) => [
    event.message_id, event.event_kind, event.chronological_index, event.text,
  ])));
  const spans: EvidenceSpanV3[] = [];
  for (const event of ordered) {
    const ranges = atomicEvidenceRangesV3(event.text);
    for (let ordinal = 0; ordinal < ranges.length; ordinal += 1) {
      const range = ranges[ordinal]!;
      const quote = event.text.slice(range.start, range.end);
      const spanId = stableId('v3_span', `${event.message_id}:${range.start}:${range.end}:${quote}`);
      spans.push({
        batch_id: batchId,
        span_id: spanId,
        message_id: event.message_id,
        start: range.start,
        end: range.end,
        quote,
        quote_hash: await sha256(quote),
        author: event.author,
        chronological_index: event.chronological_index,
        ordinal,
        style: evidenceStyle(quote),
      });
    }
  }
  const mentions = pruneAnchorsWithGroundedMentions(resolveMessageCoreferences(
    spans,
    spans.flatMap((span) => buildMentions(span, options.participants)),
    options.participants,
  ));
  const values = spans.flatMap(buildValues);
  const sourceEvents = ordered.map((event) => ({ ...event }));
  return {
    schema_version: OBSERVATION_V3_SCHEMA_VERSION,
    batch_id: batchId,
    source_events: sourceEvents,
    spans,
    mentions,
    values,
    evidence_hash: await sha256({ sourceEvents, spans, mentions, values }),
    created_at: options.created_at ?? new Date().toISOString(),
  };
}
