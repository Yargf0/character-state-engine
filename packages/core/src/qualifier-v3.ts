import type {
  EvidenceSpanV3,
  MentionRegistryEntryV3,
  ObservationEpistemicModeV3,
  ObservationPolarityV3,
  ObservationTemporalModeV3,
  PredicateDefinitionV3,
} from '@character-state-engine/contracts';

export interface ObservationQualifiersV3 {
  polarity: ObservationPolarityV3;
  temporal_mode: ObservationTemporalModeV3;
  epistemic_mode: ObservationEpistemicModeV3;
}

function unicodePhrase(source: string): RegExp {
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_])(?:${source})(?=$|[^\\p{L}\\p{N}_])`, 'iu');
}

const NEGATION = unicodePhrase("no\\s+longer|not|never|without|cannot|can't|isn't|aren't|wasn't|weren't|doesn't|didn't|hasn't|haven't|hadn't|не|нет|больше\\s+не|без");
const PAST = unicodePhrase('earlier|previously|yesterday|last\\s+(?:night|week|month|year)|\\d+\\s+(?:minutes?|hours?|days?|weeks?)\\s+ago|раньше|ранее|вчера|назад');
const FUTURE = unicodePhrase('will|shall|going\\s+to|tomorrow|later|next\\s+(?:week|month|year)|будет|буду\\p{L}*|завтра|позже');
const ATTEMPT = unicodePhrase('attempt(?:ed|s|ing)?|tr(?:y|ied|ies|ying)|попыт\\p{L}*');
const INTERRUPTED = unicodePhrase('interrupt(?:ed|s|ing)?|prevent(?:ed|s|ing)?|прерва\\p{L}*|помеша\\p{L}*');
const CONDITIONAL = /(?:^|[\s,;])(?:if|unless|если|при\s+условии)(?:[\s,;]|$)/iu;
const HYPOTHETICAL = unicodePhrase('would|could\\s+have|imagine|suppose|мог\\p{L}*\\s+бы|представ\\p{L}*');
const UNCERTAIN = unicodePhrase('may|might|maybe|perhaps|possibly|probably|likely|seems?|appears?|может|возможно|вероятно|кажется');
const DIRECT_OBSERVATION = unicodePhrase('notice(?:d|s|ing)?|observe(?:d|s|ing)?|see|sees|saw|замеча\\p{L}*|наблюда\\p{L}*|вид(?:ит|ел|ела|но)');
const HEARSAY = unicodePhrase('reportedly|rumou?r(?:ed)?|they\\s+say|was\\s+told|по\\s+слухам|говорят|сообщают');
const CORRECTION = unicodePhrase('correction|actually|rather|исправление|на\\s+самом\\s+деле|точнее');
const ENDED = unicodePhrase('no\\s+longer|ceased?|stopped?|больше\\s+не|переста\\p{L}*');
const INTERROGATIVE = /\?\s*$|^\s*(?:who|what|when|where|why|how|is|are|am|was|were|do|does|did|can|could|will|would|кто|что|когда|где|почему|как|ли|разве)(?=$|[^\p{L}\p{N}_])/iu;

/** This layer recognizes grammar only; it has no domain or lifecycle lexicon. */
export function analyzeObservationQualifiersV3(
  span: EvidenceSpanV3,
  mention: MentionRegistryEntryV3,
  predicate: PredicateDefinitionV3,
): ObservationQualifiersV3 {
  const text = span.quote;
  const polarity: ObservationPolarityV3 = NEGATION.test(text) ? 'negated' : 'affirmed';

  let temporalMode: ObservationTemporalModeV3 = predicate.temporal_shape === 'state'
    ? 'current_state'
    : predicate.temporal_shape === 'process' ? 'ongoing' : 'completed';
  if (PAST.test(text)) temporalMode = 'past';
  if (FUTURE.test(text)) temporalMode = 'future';
  if (ENDED.test(text)) temporalMode = 'ended';
  if (ATTEMPT.test(text)) temporalMode = 'attempted';
  if (INTERRUPTED.test(text)) temporalMode = 'interrupted';

  let epistemicMode: ObservationEpistemicModeV3;
  if (span.style === 'ooc' || INTERROGATIVE.test(text)) epistemicMode = 'unknown';
  else if (CORRECTION.test(text)) epistemicMode = 'correction';
  else if (CONDITIONAL.test(text)) epistemicMode = 'conditional';
  else if (HYPOTHETICAL.test(text)) epistemicMode = 'hypothetical';
  else if (UNCERTAIN.test(text) && !DIRECT_OBSERVATION.test(text)) epistemicMode = 'uncertain';
  else if (HEARSAY.test(text)) epistemicMode = 'hearsay';
  else if (FUTURE.test(text)) epistemicMode = 'planned';
  else if (span.style === 'dialogue') {
    epistemicMode = mention.basis === 'author_pronoun' || mention.basis === 'speaker_anchor'
      ? 'self_report'
      : 'direct_claim';
  } else epistemicMode = 'observed';

  return { polarity, temporal_mode: temporalMode, epistemic_mode: epistemicMode };
}
