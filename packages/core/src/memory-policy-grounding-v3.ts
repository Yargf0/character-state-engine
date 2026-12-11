import type {
  EvidenceBatchV3,
  EvidenceSpanV3,
  MentionRegistryEntryV3,
  StableId,
  ValueRegistryEntryV3,
} from '@character-state-engine/contracts';
import { sha256, stableId } from './utils.js';

const CONTENT = String.raw`([^.!?;\r\n]{2,160})`;
const PATTERNS = [
  new RegExp(String.raw`\b(?:please\s+)?remember\s+(?:that\s+)?${CONTENT}(?=[.!?;]|$)`, 'giu'),
  new RegExp(String.raw`(?:пожалуйста\s*,?\s*)?запомни\s*,?\s*(?:что\s+)?${CONTENT}(?=[.!?;]|$)`, 'giu'),
];

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ').trim();
}

function contents(span: EvidenceSpanV3): ValueRegistryEntryV3[] {
  const normalizedSpan = normalize(span.quote);
  if (/^(?:i remember|do you remember|i will remember|i(?:'m| am) trying to remember|я помню|ты помнишь|я буду помнить|я пытаюсь запомнить)\b/iu.test(normalizedSpan)) {
    return [];
  }
  const found = new Map<string, ValueRegistryEntryV3>();
  for (const pattern of PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of span.quote.matchAll(pattern)) {
      const raw = match[1]!;
      const quote = raw.trim().replace(/^["“«]+|["”»]+$/gu, '').trim();
      if (!quote) continue;
      const local = match.index + match[0].indexOf(raw) + raw.indexOf(quote);
      const start = span.start + local;
      const end = start + quote.length;
      found.set(`${start}:${end}`, {
        value_id: stableId('v3_value', `${span.span_id}:${start}:${end}:label`),
        span_id: span.span_id,
        start,
        end,
        quote,
        kind: 'label',
        normalized_value: normalize(quote),
      });
    }
  }
  return [...found.values()].sort((left, right) => left.start - right.start || left.end - right.end);
}

export async function augmentMemoryPolicyEvidenceV3(
  batch: EvidenceBatchV3,
  addressedActorId?: StableId,
): Promise<EvidenceBatchV3> {
  const values = [...batch.values];
  const requestSpans = batch.spans.filter((span) => contents(span).length > 0);
  for (const value of requestSpans.flatMap(contents)) {
    if (!values.some((entry) => entry.value_id === value.value_id)) values.push(value);
  }
  const mentions = [...batch.mentions];
  if (addressedActorId) {
    for (const span of requestSpans) {
      if (mentions.some((entry) => entry.span_id === span.span_id &&
        entry.subject.kind === 'actor' && entry.subject.actor_id === addressedActorId)) continue;
      const anchor: MentionRegistryEntryV3 = {
        mention_id: stableId('v3_mention', `${span.span_id}:${span.start}:${span.start}:addressee_anchor`),
        span_id: span.span_id,
        start: span.start,
        end: span.start,
        quote: '',
        subject: { kind: 'actor', actor_id: addressedActorId },
        basis: 'addressee_anchor',
      };
      mentions.push(anchor);
    }
  }
  if (values.length === batch.values.length && mentions.length === batch.mentions.length) return structuredClone(batch);
  const next = { ...structuredClone(batch), values, mentions };
  next.evidence_hash = await sha256({
    sourceEvents: next.source_events,
    spans: next.spans,
    mentions: next.mentions,
    values: next.values,
  });
  return next;
}
