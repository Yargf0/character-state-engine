import type {
  EvidenceSpanV3,
  PredicateCandidateMatchKindV3,
  PredicateCatalogV3,
  PredicateRetrievalHintsV3,
  SpanPredicateCandidatesV3,
} from '@character-state-engine/contracts';

export const PREDICATE_RETRIEVER_V3_VERSION = '0.6.0' as const;

export const OBSERVATION_PREDICATE_RETRIEVAL_HINTS_V3: PredicateRetrievalHintsV3[] = [
  {
    predicate_id: 'health.condition.cold',
    aliases_en: ['cold affected health', 'cold', 'colder', 'chilled', 'freezing', 'frozen', 'cold exposure'],
    aliases_ru: ['холодно', 'холод', 'замерз', 'замерзла', 'замерзнуть', 'озяб', 'промерз'],
    negative_aliases: [
      'cold weather', 'cold room', 'cold breeze', 'cold air', 'cold wind', 'cold winds',
      'cold environment', 'wave of cold', 'shivering with cold', 'shivering from cold',
      'trembling from cold', 'cold walk', 'cold journey', 'cold trip',
      'recovered from cold', 'recovers from cold', 'no longer cold', 'not cold anymore', 'fully warm',
      'холодная погода', 'холодная комната',
    ],
  },
  {
    predicate_id: 'health.condition.injury',
    aliases_en: ['injured', 'injury', 'wounded', 'wound', 'bleeding', 'burned', 'bruised'],
    aliases_ru: ['ранен', 'ранена', 'травма', 'рана', 'кровотечение', 'ожог', 'ушиб'],
    negative_aliases: ['might be injured', 'risk of injury', 'может быть ранен', 'риск травмы'],
  },
  {
    predicate_id: 'health.symptom.hives',
    aliases_en: ['hives', 'urticaria', 'allergic rash'],
    aliases_ru: ['крапивница', 'крапивницей', 'аллергическая сыпь'],
    negative_aliases: [
      'risk of hives', 'possible rash', 'hives disappeared', 'hives are gone',
      'риск крапивницы', 'возможная сыпь', 'крапивница исчезла', 'крапивница прошла',
    ],
  },
  {
    predicate_id: 'health.symptom.cold_shivering',
    aliases_en: ['shivering from cold', 'trembling from cold', 'shivering', 'trembling', 'cold shivers'],
    aliases_ru: ['трясет от холода', 'дрожит от холода', 'дрожь от холода', 'трясет'],
    negative_aliases: ['shivering from fear', 'trembling with fear', 'дрожит от страха', 'трясет от страха'],
  },
  {
    predicate_id: 'health.symptom.injury_pain',
    aliases_en: ['injury pain', 'wound hurts', 'pain from injury', 'painful wound'],
    aliases_ru: ['боль от травмы', 'рана болит', 'болит рана', 'боль от раны'],
    negative_aliases: ['past pain', 'боль прошла'],
  },
  {
    predicate_id: 'health.treatment.warming',
    aliases_en: [
      'warm blanket', 'warming', 'warm drink', 'hot drink', 'dry clothes',
      'wrapped in a blanket', 'covered with blanket', 'put hoodie on', 'put coat on', 'drink tea',
    ],
    aliases_ru: ['теплое одеяло', 'согревание', 'теплый напиток', 'горячий напиток', 'сухая одежда', 'укутал одеялом'],
    negative_aliases: ['need warmth', 'needs warmth', 'will warm', 'нужно согреться', 'согреется потом'],
  },
  {
    predicate_id: 'health.treatment.medical',
    aliases_en: ['medical treatment', 'medical care', 'bandaged', 'treated the wound', 'stitches'],
    aliases_ru: ['медицинская помощь', 'лечение', 'перевязал', 'перевязала', 'наложил швы', 'обработал рану'],
    negative_aliases: ['will receive', 'plans treatment', 'going to hospital', 'получит позже', 'планирует лечение'],
  },
  {
    predicate_id: 'health.change.cold_improving',
    aliases_en: ['getting warmer', 'becoming warmer', 'feels warmer', 'feeling warmer', 'felt warmer', 'less cold', 'cold is improving'],
    aliases_ru: ['становится теплее', 'стало теплее', 'меньше мерзнет', 'начал согреваться', 'начала согреваться'],
    negative_aliases: ['needs warmth', 'will get warmer', 'нужно согреться', 'станет теплее'],
  },
  {
    predicate_id: 'health.change.injury_improving',
    aliases_en: ['injury is healing', 'wound is healing', 'less pain', 'injury improving'],
    aliases_ru: ['рана заживает', 'травма заживает', 'боль уменьшается', 'травма улучшается'],
    negative_aliases: ['will heal', 'should heal', 'заживет', 'должна зажить'],
  },
  {
    predicate_id: 'health.change.cold_recovered',
    aliases_en: ['no longer cold', 'fully warm', 'recovered from cold', 'recovers from cold', 'recovery from cold', 'not cold anymore'],
    aliases_ru: ['больше не холодно', 'полностью согрелся', 'полностью согрелась', 'оправился от холода', 'оправилась от холода'],
    negative_aliases: ['will recover', 'almost warm', 'скоро согреется', 'почти согрелся'],
  },
  {
    predicate_id: 'health.change.injury_recovered',
    aliases_en: ['no longer injured', 'fully healed', 'injury healed', 'wound healed'],
    aliases_ru: ['больше не ранен', 'больше не ранена', 'полностью зажил', 'полностью зажила', 'рана зажила'],
    negative_aliases: ['will heal', 'should heal', 'заживет', 'должна зажить'],
  },
  {
    predicate_id: 'health.change.hives_resolved',
    aliases_en: ['hives disappeared', 'hives are gone', 'urticaria resolved', 'rash disappeared'],
    aliases_ru: ['крапивница исчезла', 'крапивница прошла', 'сыпь исчезла', 'кожа вернулась к норме'],
    negative_aliases: ['hives may disappear', 'rash should clear', 'крапивница пройдет', 'сыпь должна пройти'],
  },
  {
    predicate_id: 'inventory.possession.observed',
    aliases_en: [
      'has the item', 'have the item', 'carrying', 'holding', 'keeps', 'picked up',
      'took the item', 'received the item', 'pick up', 'put in pocket', 'put into bag',
    ],
    aliases_ru: ['держит', 'несёт', 'взял', 'взяла', 'подобрал', 'подобрала', 'получил', 'получила'],
    negative_aliases: [
      'will pick up', 'tries to pick up', 'tried to pick up', 'offers the item',
      'near the item', 'does not have', 'no longer has',
    ],
  },
  {
    predicate_id: 'inventory.transfer.completed',
    aliases_en: ['gave to', 'handed to', 'passed to', 'returned to', 'transferred to'],
    aliases_ru: ['передал', 'передала', 'отдал', 'отдала', 'вернул', 'вернула'],
    negative_aliases: ['will give', 'tries to give', 'tried to give', 'offered to', 'promised to give'],
  },
  {
    predicate_id: 'inventory.loss.observed',
    aliases_en: ['lost the', 'dropped the', 'left the behind', 'was stolen', 'no longer has'],
    aliases_ru: ['потерял', 'потеряла', 'уронил', 'уронила', 'оставил', 'оставила', 'украли'],
    negative_aliases: ['might lose', 'will lose', 'almost dropped', 'searching for'],
  },
  {
    predicate_id: 'inventory.destruction.observed',
    aliases_en: ['destroyed the', 'burned the', 'shattered the', 'broke the beyond repair'],
    aliases_ru: ['уничтожил', 'уничтожила', 'сжёг', 'сожгла', 'разбил', 'разбила'],
    negative_aliases: ['will destroy', 'tries to destroy', 'threatened to destroy', 'slightly damaged'],
  },
  {
    predicate_id: 'danger.active.observed',
    aliases_en: ['danger is active', 'threat remains', 'is collapsing', 'is burning', 'under attack', 'unsafe'],
    aliases_ru: ['опасность активна', 'угроза сохраняется', 'обвал', 'пожар', 'идёт атака', 'небезопасно'],
    negative_aliases: ['might be dangerous', 'danger is over', 'threat is gone', 'will become dangerous'],
  },
  {
    predicate_id: 'danger.resolved.observed',
    aliases_en: ['danger is over', 'threat is gone', 'hazard resolved', 'fire is out', 'attack ended'],
    aliases_ru: ['опасность миновала', 'угроза устранена', 'пожар потушен', 'атака закончилась'],
    negative_aliases: ['danger remains', 'temporarily safe', 'might be over', 'will be resolved'],
  },
  {
    predicate_id: 'scene.location.current',
    aliases_en: ['enter the', 'entered the', 'reach the', 'reached the', 'arrived at', 'went to', 'moved to', 'stepped into'],
    aliases_ru: ['вошли в', 'вошла в', 'вошёл в', 'прибыли в', 'добрались до', 'перешли в'],
    negative_aliases: ['will enter', 'tries to enter', 'near the', 'plans to go'],
  },
  {
    predicate_id: 'scene.time.clock',
    aliases_en: ['time is', 'clock reads', 'at exactly'],
    aliases_ru: ['время', 'часы показывают', 'ровно'],
    negative_aliases: ['meeting at', 'deadline', 'was at', 'will be at'],
  },
  {
    predicate_id: 'scene.time.elapsed',
    aliases_en: ['minutes passed', 'hours passed', 'after minutes', 'after hours', 'later'],
    aliases_ru: ['минут прошло', 'час прошёл', 'часа прошло', 'спустя минут', 'спустя часа'],
    negative_aliases: ['will wait', 'should take', 'expected to last', 'every minutes'],
  },
  {
    predicate_id: 'quest.offered',
    aliases_en: ['offered the quest', 'offers the quest', 'mission offered', 'quest available'],
    aliases_ru: ['предложил задание', 'предложила задание', 'задание доступно', 'предложена миссия'],
    negative_aliases: ['will offer', 'might offer', 'rejected the quest', 'declined the quest'],
  },
  {
    predicate_id: 'quest.accepted',
    aliases_en: ['accepted the quest', 'accept the quest', 'undertook the mission', 'took the quest'],
    aliases_ru: ['принял задание', 'приняла задание', 'берусь за задание', 'взял задание', 'взяла задание'],
    negative_aliases: ['might accept', 'considering the quest', 'declined the quest', 'rejected the quest'],
  },
  {
    predicate_id: 'quest.progress.observed',
    aliases_en: ['quest advanced to', 'reached the quest stage', 'mission progressed to', 'quest milestone reached'],
    aliases_ru: ['задание продвинулось до', 'достигнут этап задания', 'миссия перешла к этапу'],
    negative_aliases: ['trying to advance', 'plans to reach', 'almost reached'],
  },
  {
    predicate_id: 'quest.completed',
    aliases_en: ['complete the quest', 'completed the quest', 'quest is complete', 'finish the mission', 'finished the mission', 'mission accomplished'],
    aliases_ru: ['завершил задание', 'завершила задание', 'задание выполнено', 'миссия выполнена'],
    negative_aliases: ['almost complete', 'will complete', 'trying to finish'],
  },
  {
    predicate_id: 'quest.failed',
    aliases_en: ['failed the quest', 'quest has failed', 'mission failed', 'quest became impossible'],
    aliases_ru: ['провалил задание', 'провалила задание', 'задание провалено', 'миссия провалена'],
    negative_aliases: ['might fail', 'risk of failure', 'temporary setback'],
  },
  {
    predicate_id: 'goal.declared',
    aliases_en: ['my goal is', 'my objective is', 'i intend to', 'i have decided to'],
    aliases_ru: ['моя цель', 'я намерен', 'я намерена', 'я решил', 'я решила'],
    negative_aliases: ['your goal', 'you should', 'if i decide', 'might decide'],
  },
  {
    predicate_id: 'goal.abandoned',
    aliases_en: ['abandoned my goal', 'gave up my goal', 'no longer intend to', 'dropped my objective'],
    aliases_ru: ['отказался от цели', 'отказалась от цели', 'бросил свою цель', 'бросила свою цель', 'больше не намерен', 'больше не намерена'],
    negative_aliases: ['might give up', 'temporarily paused', 'completed my goal'],
  },
  {
    predicate_id: 'relationship.apology',
    aliases_en: ['apologized to', 'said sorry to', 'asked forgiveness from'],
    aliases_ru: ['извинился перед', 'извинилась перед', 'попросил прощения у', 'попросила прощения у'],
    negative_aliases: ['will apologize', 'should apologize', 'demanded an apology', 'might apologize'],
  },
  {
    predicate_id: 'relationship.boundary_violated',
    aliases_en: ['violated the boundary of', 'crossed the boundary of', 'ignored the boundary of'],
    aliases_ru: ['нарушил границу', 'нарушила границу', 'переступил границу', 'переступила границу'],
    negative_aliases: ['might violate', 'warned about the boundary', 'respected the boundary'],
  },
  {
    predicate_id: 'relationship.repair_action',
    aliases_en: ['made amends with', 'repaired the harm with', 'took responsibility and repaired'],
    aliases_ru: ['загладил вину перед', 'загладила вину перед', 'исправил причиненный вред', 'исправила причиненный вред'],
    negative_aliases: ['will make amends', 'promised to repair', 'might repair'],
  },
  {
    predicate_id: 'emotion.expressed',
    aliases_en: ['i feel afraid', 'i feel relieved', 'visibly afraid', 'visibly relieved', 'burst into tears', 'smiled with joy'],
    aliases_ru: ['мне страшно', 'я чувствую облегчение', 'явно испуган', 'явно испугана', 'расплакался', 'расплакалась', 'улыбнулся от радости', 'улыбнулась от радости'],
    negative_aliases: ['might feel', 'used to feel', 'pretended to feel', 'seemed as if'],
  },
  {
    predicate_id: 'behavior.observed',
    aliases_en: ['paced by the door', 'avoided eye contact', 'kept watch', 'spoke in short clipped sentences'],
    aliases_ru: ['ходил у двери', 'ходила у двери', 'избегал зрительного контакта', 'избегала зрительного контакта', 'держал дозор', 'держала дозор'],
    negative_aliases: ['will pace', 'wanted to pace', 'might avoid', 'usually behaves'],
  },
  {
    predicate_id: 'memory.record_requested',
    aliases_en: ['remember that', 'please remember that', 'remember this fact'],
    aliases_ru: ['запомни что', 'запомни, что', 'пожалуйста запомни', 'пожалуйста, запомни'],
    negative_aliases: [
      'i remember', 'do you remember', 'will remember', 'try to remember', 'tried to remember',
      'я помню', 'ты помнишь', 'буду помнить', 'попробую запомнить',
    ],
  },
];

export function normalizePredicateRetrievalTextV3(value: string): string {
  return value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е');
}

export function tokenizePredicateRetrievalTextV3(value: string): string[] {
  return normalizePredicateRetrievalTextV3(value).match(/[\p{L}\p{N}]+/gu) ?? [];
}

function predicateRetrievalTokenKeyV3(token: string): string {
  return token.replace(/(?:лась|лись)$/u, 'л');
}

function predicateRetrievalTokenKeysV3(value: string): string[] {
  return tokenizePredicateRetrievalTextV3(value).map(predicateRetrievalTokenKeyV3);
}

interface AliasScoreV3 {
  score: number;
  match_kind: PredicateCandidateMatchKindV3;
  matched_alias: string;
  token_overlap: number;
}

function scoreAlias(spanNormalized: string, spanTokens: ReadonlySet<string>, alias: string): AliasScoreV3 | null {
  const aliasNormalized = normalizePredicateRetrievalTextV3(alias).trim();
  const aliasTokens = [...new Set(predicateRetrievalTokenKeysV3(alias))];
  if (aliasTokens.length === 0) return null;
  const overlapCount = aliasTokens.filter((token) => spanTokens.has(token)).length;
  const tokenOverlap = overlapCount / aliasTokens.length;
  if (spanNormalized.trim() === aliasNormalized) {
    return { score: 100, match_kind: 'exact_normalized_phrase', matched_alias: alias, token_overlap: 1 };
  }
  if (overlapCount === aliasTokens.length) {
    return { score: 80, match_kind: 'all_alias_tokens_present', matched_alias: alias, token_overlap: 1 };
  }
  if (tokenOverlap >= 0.67) {
    return { score: 50, match_kind: 'token_overlap', matched_alias: alias, token_overlap: tokenOverlap };
  }
  return null;
}

function aliasIsPresent(spanTokens: ReadonlySet<string>, alias: string): boolean {
  const tokens = [...new Set(predicateRetrievalTokenKeysV3(alias))];
  return tokens.length > 0 && tokens.every((token) => spanTokens.has(token));
}

export function retrievePredicateCandidatesV3(
  span: Pick<EvidenceSpanV3, 'span_id' | 'quote'>,
  catalog: PredicateCatalogV3,
  hints: readonly PredicateRetrievalHintsV3[] = OBSERVATION_PREDICATE_RETRIEVAL_HINTS_V3,
): SpanPredicateCandidatesV3 {
  const spanNormalized = normalizePredicateRetrievalTextV3(span.quote);
  const spanTokens = new Set(predicateRetrievalTokenKeysV3(span.quote));
  const hintsByPredicate = new Map(hints.map((entry) => [entry.predicate_id, entry]));
  const diagnostics = catalog.predicates.flatMap((predicate, catalogOrder) => {
    const retrievalHints = hintsByPredicate.get(predicate.predicate_id);
    if (!retrievalHints) return [];
    let best: AliasScoreV3 | null = null;
    for (const alias of [...retrievalHints.aliases_en, ...retrievalHints.aliases_ru]) {
      const scored = scoreAlias(spanNormalized, spanTokens, alias);
      if (scored && (!best || scored.score > best.score)) best = scored;
    }
    if (!best) return [];
    const matchedNegativeAliases = retrievalHints.negative_aliases.filter((alias) =>
      aliasIsPresent(spanTokens, alias));
    const score = best.score - (matchedNegativeAliases.length > 0 ? 60 : 0);
    if (score <= 0) return [];
    return [{
      code: 'candidate_scored' as const,
      predicate_id: predicate.predicate_id,
      score,
      catalog_order: catalogOrder,
      match_kind: best.match_kind,
      matched_alias: best.matched_alias,
      token_overlap: best.token_overlap,
      matched_negative_aliases: matchedNegativeAliases,
    }];
  }).sort((left, right) => right.score - left.score || left.catalog_order! - right.catalog_order!);
  const selected = diagnostics.slice(0, 3);
  return {
    span_id: span.span_id,
    predicate_ids: selected.map((entry) => entry.predicate_id!),
    retriever_version: PREDICATE_RETRIEVER_V3_VERSION,
    diagnostics: selected.length > 0 ? selected : [{
      code: 'retrieval_no_candidate',
      predicate_id: null,
      score: 0,
      catalog_order: null,
      match_kind: null,
      matched_alias: null,
      token_overlap: 0,
      matched_negative_aliases: [],
    }],
  };
}

export function retrievePredicateCandidatesForSpansV3(
  spans: readonly Pick<EvidenceSpanV3, 'span_id' | 'quote'>[],
  catalog: PredicateCatalogV3,
  hints: readonly PredicateRetrievalHintsV3[] = OBSERVATION_PREDICATE_RETRIEVAL_HINTS_V3,
): SpanPredicateCandidatesV3[] {
  return spans.map((span) => retrievePredicateCandidatesV3(span, catalog, hints));
}
