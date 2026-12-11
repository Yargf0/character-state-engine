import type { EvidenceBatchV3, EvidenceSpanV3, ValueRegistryEntryV3 } from '@character-state-engine/contracts';
import { sha256, stableId } from './utils.js';

const LABEL = String.raw`[\p{L}][\p{L}'’\-]*(?:\s+[\p{L}][\p{L}'’\-]*){0,7}`;
const END = String.raw`(?=[.!?;]|$)`;
const PATTERNS = [
  new RegExp(String.raw`\b(?:i\s+feel|i\s+am\s+visibly|i\s+look)\s+(${LABEL})${END}`, 'giu'),
  new RegExp(String.raw`\b(?:burst\s+into\s+tears|smiled\s+with\s+joy)${END}`, 'giu'),
  new RegExp(String.raw`(?:мне\s+|я\s+чувствую\s+|я\s+явно\s+)(${LABEL})${END}`, 'giu'),
  new RegExp(String.raw`(?:расплакал(?:ся|ась)|улыбнул(?:ся|ась)\s+от\s+радости)${END}`, 'giu'),
  new RegExp(String.raw`\b((?:paced\s+by\s+the\s+door|avoided\s+eye\s+contact|kept\s+watch|spoke\s+in\s+short\s+clipped\s+sentences))${END}`, 'giu'),
  new RegExp(String.raw`((?:ходил(?:а)?\s+у\s+двери|избегал(?:а)?\s+зрительного\s+контакта|держал(?:а)?\s+дозор))${END}`, 'giu'),
];

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ').trim();
}

function labels(span: EvidenceSpanV3): ValueRegistryEntryV3[] {
  const found = new Map<string, ValueRegistryEntryV3>();
  for (const pattern of PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of span.quote.matchAll(pattern)) {
      const raw = match[1] ?? match[0];
      const quote = raw.trim();
      const local = match.index + match[0].indexOf(raw);
      const start = span.start + local;
      const end = start + quote.length;
      const key = `${start}:${end}`;
      found.set(key, {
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
  return [...found.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

export async function augmentSocialAffectEvidenceV3(batch: EvidenceBatchV3): Promise<EvidenceBatchV3> {
  const values = [...batch.values];
  for (const value of batch.spans.flatMap(labels)) {
    if (!values.some((entry) => entry.value_id === value.value_id)) values.push(value);
  }
  if (values.length === batch.values.length) return structuredClone(batch);
  const next = { ...structuredClone(batch), values };
  next.evidence_hash = await sha256({
    sourceEvents: next.source_events, spans: next.spans, mentions: next.mentions, values: next.values,
  });
  return next;
}
