import type { EvidenceBatchV3, EvidenceSpanV3, ValueRegistryEntryV3 } from '@character-state-engine/contracts';
import { sha256, stableId } from './utils.js';

const LABEL = String.raw`[\p{L}\p{N}][\p{L}\p{N}'’\-]*(?:\s+[\p{L}\p{N}][\p{L}\p{N}'’\-]*){0,11}`;
const END = String.raw`(?=[.!?;]|$)`;

const PATTERNS = [
  new RegExp(String.raw`\b(?:offered?|offers?)\s+(?:me\s+|us\s+)?(?:the\s+)?(?:quest|mission)\s*[:—-]?\s*["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`\b(?:accept(?:ed)?|took|undertook)\s+(?:the\s+)?(?:quest|mission)\s*[:—-]?\s*["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`\b(?:completed?|finished|failed)\s+(?:the\s+)?(?:quest|mission)\s*[:—-]?\s*["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`\b(?:quest|mission)\s+["“«]?(${LABEL})["”»]?\s+(?:is\s+complete|has\s+failed|became\s+impossible)${END}`, 'giu'),
  new RegExp(String.raw`\b(?:quest|mission)\s+(?:advanced|progressed)\s+to\s+["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`\b(?:reached\s+(?:the\s+)?(?:quest\s+)?stage|quest\s+milestone\s+reached)\s*[:—-]?\s*["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`\b(?:my\s+(?:goal|objective)\s+is(?:\s+to)?|i\s+(?:intend|decided)\s+to)\s+["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`\b(?:abandoned|gave\s+up|dropped)\s+my\s+(?:goal|objective)(?:\s+to)?\s+["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`\bi\s+no\s+longer\s+intend\s+to\s+["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`(?:предложил(?:а)?\s+(?:мне\s+|нам\s+)?(?:задание|миссию)|(?:задание|миссия)\s+предложен[ао]?)\s*[:—-]?\s*["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`(?:принял(?:а)?|взял(?:а)?|берусь\s+за)\s+(?:задание|миссию)\s*[:—-]?\s*["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`(?:завершил(?:а)?|провалил(?:а)?)\s+(?:задание|миссию)\s*[:—-]?\s*["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`(?:задание|миссия)\s+["“«]?(${LABEL})["”»]?\s+(?:выполнен[ао]?|провален[ао]?)${END}`, 'giu'),
  new RegExp(String.raw`(?:задание\s+продвинулось\s+до|достигнут\s+этап\s+задания|миссия\s+перешла\s+к\s+этапу)\s*["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`(?:моя\s+цель(?:\s*[-—:]?\s*)?|я\s+(?:намерен|намерена|решил|решила)\s+)["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`(?:отказал(?:ся|ась)\s+от\s+цели|бросил(?:а)?\s+свою\s+цель)(?:\s+)["“«]?(${LABEL})["”»]?${END}`, 'giu'),
  new RegExp(String.raw`(?:больше\s+не\s+(?:намерен|намерена))\s+["“«]?(${LABEL})["”»]?${END}`, 'giu'),
];

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ').trim();
}

function labels(span: EvidenceSpanV3): ValueRegistryEntryV3[] {
  const found = new Map<string, ValueRegistryEntryV3>();
  for (const pattern of PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of span.quote.matchAll(pattern)) {
      const raw = match[1]!;
      const quote = raw.trim().replace(/["”»]+$/u, '').trim();
      if (!quote) continue;
      const local = match.index + match[0].indexOf(raw) + raw.indexOf(quote);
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

export async function augmentQuestGoalEvidenceV3(batch: EvidenceBatchV3): Promise<EvidenceBatchV3> {
  const additions = batch.spans.flatMap(labels);
  const values = [...batch.values];
  for (const value of additions) {
    if (!values.some((entry) => entry.value_id === value.value_id)) values.push(value);
  }
  if (values.length === batch.values.length) return structuredClone(batch);
  const next = { ...structuredClone(batch), values };
  next.evidence_hash = await sha256({
    sourceEvents: next.source_events, spans: next.spans, mentions: next.mentions, values: next.values,
  });
  return next;
}
