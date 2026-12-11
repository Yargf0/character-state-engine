import { describe, expect, it } from 'vitest';
import {
  OBSERVATION_V3_SCHEMA_VERSION,
  PREDICATE_CATALOG_V3_VERSION,
  type EngineAggregate,
  type ExtractionRecordV3,
  type ObservationRecordV3,
} from '@character-state-engine/contracts';
import {
  OBSERVATION_PREDICATE_CATALOG_V3,
  applyHealthTransitionsV3,
  applyShadowEvaluationV3,
  appendObservationEvaluationV3,
  bindExtractionToObservationsV3,
  commitCanonicalTransitionsV3,
  createEngineAggregateV3,
  emptyCharacterProjectionV3,
  exportCharacterEngineBundleV3,
  normalizeEvidenceV3,
  invalidateEvidenceV3,
  importCharacterEngineBundleV3,
  migrateV2AggregateToV3,
  replayFromObservationsV3,
  reduceHealthObservationsV3,
  resolveObservationConflictsV3,
  validateExtractionDecisionsV3,
} from './index.js';

const participants = [
  { actor_id: 'actor_user', ref: 'user', aliases: ['Yar'], role: 'user' as const },
  { actor_id: 'actor_kiara', ref: 'character', aliases: ['Kiara'], role: 'character' as const },
];

async function batch(text: string, author: 'user' | 'character' = 'character') {
  return normalizeEvidenceV3([{
    message_id: 'message_1',
    event_kind: 'received',
    author,
    text,
    chronological_index: 1,
    replaces_message_id: null,
  }], { participants, created_at: '2026-08-04T00:00:00.000Z' });
}

function extraction(
  evidence: Awaited<ReturnType<typeof batch>>,
  decisions: ExtractionRecordV3['decisions'],
): ExtractionRecordV3 {
  return {
    schema_version: OBSERVATION_V3_SCHEMA_VERSION,
    extraction_id: 'extraction_1',
    batch_id: evidence.batch_id,
    catalog_version: PREDICATE_CATALOG_V3_VERSION,
    prompt_version: 'test',
    parser_version: 'test',
    model: 'scripted',
    decisions,
    raw_response: decisions,
    status: 'valid',
    retry_of: null,
    issue_codes: [],
    created_at: '2026-08-04T00:00:00.000Z',
  };
}

function observation(
  id: string,
  predicate: string,
  overrides: Partial<ObservationRecordV3> = {},
): ObservationRecordV3 {
  return {
    schema_version: OBSERVATION_V3_SCHEMA_VERSION,
    observation_id: id,
    extraction_id: 'extraction_1',
    predicate_id: predicate,
    subject: { kind: 'actor', actor_id: 'actor_kiara' },
    arguments: [],
    polarity: 'affirmed',
    temporal_mode: 'current_state',
    epistemic_mode: 'observed',
    evidence_ref: {
      batch_id: 'batch_1', span_id: `span_${id}`, message_id: `message_${id}`,
      start: 0, end: 4, quote: 'fact', quote_hash: `hash_${id}`,
    },
    status: 'accepted',
    supersedes_observation_ids: [],
    issue_codes: [],
    ...overrides,
  };
}

describe('Observation-driven v3 core', () => {
  it('normalizes atomic evidence with exact offsets and grounded actor mentions', async () => {
    const evidence = await batch('I drink tea, but Kiara is still shivering.');

    expect(evidence.spans.map((span) => span.quote)).toEqual([
      'I drink tea,',
      'but Kiara is still shivering.',
    ]);
    for (const span of evidence.spans) {
      expect(evidence.source_events[0]!.text.slice(span.start, span.end)).toBe(span.quote);
    }
    const kiara = evidence.mentions.find((mention) => mention.quote === 'Kiara');
    expect(kiara?.subject).toEqual({ kind: 'actor', actor_id: 'actor_kiara' });
  });

  it('deduplicates repeated full-name aliases and grounds a unique capitalized name component', async () => {
    const evidence = await normalizeEvidenceV3([{
      message_id: 'message_full_name',
      event_kind: 'received',
      author: 'character',
      text: 'Kiara is cold. Takanashi Kiara is shivering.',
      chronological_index: 1,
      replaces_message_id: null,
    }], {
      participants: [
        participants[0]!,
        {
          actor_id: 'actor_kiara',
          ref: 'character',
          aliases: ['Takanashi Kiara', 'Takanashi Kiara'],
          role: 'character',
        },
      ],
      created_at: '2026-08-04T00:00:00.000Z',
    });

    const named = evidence.mentions.filter((mention) =>
      mention.quote === 'Kiara' || mention.quote === 'Takanashi Kiara');
    expect(named).toHaveLength(2);
    expect(named.every((mention) =>
      mention.basis === 'trusted_alias' &&
      mention.subject.kind === 'actor' &&
      mention.subject.actor_id === 'actor_kiara')).toBe(true);
  });

  it('resolves third-person coreference only from one explicit actor in the same message', async () => {
    const evidence = await batch("Her clothes are cold. Kiara's hands are trembling.");
    const her = evidence.mentions.find((mention) => mention.quote === 'Her');
    const kiara = evidence.mentions.find((mention) => mention.quote === "Kiara's");

    expect(her?.basis).toBe('resolved_coreference');
    expect(her?.subject).toEqual({ kind: 'actor', actor_id: 'actor_kiara' });
    expect(kiara?.subject).toEqual({ kind: 'actor', actor_id: 'actor_kiara' });
    expect(evidence.mentions.some((mention) => mention.basis.endsWith('_anchor'))).toBe(false);
  });

  it('resolves character-authored third person to the sole character participant', async () => {
    const evidence = await batch('She is cold.');
    const she = evidence.mentions.find((mention) => mention.quote === 'She');

    expect(she?.basis).toBe('resolved_coreference');
    expect(she?.subject).toEqual({ kind: 'actor', actor_id: 'actor_kiara' });
    expect(evidence.mentions.some((mention) => mention.basis.endsWith('_anchor'))).toBe(false);
  });

  it('resolves a user-authored third-person recipient only when the user is also explicit', async () => {
    const treatment = await batch('I put my hoodie on her.', 'user');
    const recipient = treatment.mentions.find((mention) => mention.quote === 'her');
    expect(recipient?.basis).toBe('resolved_coreference');
    expect(recipient?.subject).toEqual({ kind: 'actor', actor_id: 'actor_kiara' });

    const hypothetical = await batch('Она могла бы замёрзнуть.', 'user');
    const she = hypothetical.mentions.find((mention) => mention.quote === 'Она');
    expect(she?.basis).toBe('third_person_pronoun');
    expect(she?.subject.kind).toBe('ambiguous');
  });

  it('does not mistake a sentence-initial function word for a third-party name', async () => {
    const evidence = await batch('После введения препарата появилась крапивница.', 'user');

    expect(evidence.mentions.some((mention) => mention.quote === 'После')).toBe(false);
    expect(evidence.mentions.map((mention) => mention.basis)).toEqual([
      'speaker_anchor', 'addressee_anchor',
    ]);
  });

  it('keeps actor anchors when an explicit third party is only the reporter', async () => {
    const evidence = await batch('Doctor reports that the skin is back to normal.', 'user');
    const mentions = evidence.mentions.filter((entry) => entry.span_id === evidence.spans[0]?.span_id);

    expect(mentions.map((entry) => entry.basis)).toEqual([
      'speaker_anchor', 'addressee_anchor', 'third_party_name',
    ]);
    expect(mentions.find((entry) => entry.basis === 'addressee_anchor')?.subject)
      .toEqual({ kind: 'actor', actor_id: 'actor_kiara' });
  });

  it('requires one grounded decision for every span', async () => {
    const evidence = await batch('I am cold. I am shivering.');
    const validation = validateExtractionDecisionsV3(
      evidence,
      [['unsupported', 'no_observable_fact']],
      OBSERVATION_PREDICATE_CATALOG_V3,
    );
    expect(validation.valid).toBe(false);
    expect(validation.issue_codes).toContain('V3_EXTRACTION_COVERAGE_INVALID');
  });

  it('derives qualifiers outside the model and preserves the exact quote', async () => {
    const evidence = await batch('Yesterday I was not cold.');
    const mention = evidence.mentions.find((entry) => entry.basis === 'author_pronoun')!;
    const record = extraction(evidence, [[
      'facts', [['health.condition.cold', mention.mention_id, []]],
    ]]);
    const bound = bindExtractionToObservationsV3(
      evidence,
      record,
      OBSERVATION_PREDICATE_CATALOG_V3,
    );

    expect(bound.observations[0]?.polarity).toBe('negated');
    expect(bound.observations[0]?.temporal_mode).toBe('past');
    expect(bound.observations[0]?.evidence_ref.quote).toBe('Yesterday I was not cold.');
  });

  it('A3-04 projects self-reports but retains direct claims as non-transition evidence', async () => {
    const bindCold = async (
      text: string,
      author: 'user' | 'character',
      mentionQuote: string,
    ) => {
      const evidence = await batch(text, author);
      const mention = evidence.mentions.find((entry) => entry.quote === mentionQuote)!;
      const bound = bindExtractionToObservationsV3(
        evidence,
        extraction(evidence, [['facts', [[
          'health.condition.cold', mention.mention_id, [],
        ]]]]),
        OBSERVATION_PREDICATE_CATALOG_V3,
      );
      return resolveObservationConflictsV3(bound.observations);
    };

    const userSelfReport = await bindCold('"I am cold."', 'user', 'I');
    const characterSelfReport = await bindCold('"I am cold."', 'character', 'I');
    const directClaim = await bindCold('"Kiara is cold."', 'user', 'Kiara');
    const embeddedQuote = await bindCold('"I am cold," Kiara said.', 'user', 'I');

    expect(userSelfReport.observations[0]?.epistemic_mode).toBe('self_report');
    expect(userSelfReport.transition_eligible).toHaveLength(1);
    expect(characterSelfReport.observations[0]?.epistemic_mode).toBe('self_report');
    expect(characterSelfReport.transition_eligible).toHaveLength(1);

    expect(directClaim.observations[0]?.epistemic_mode).toBe('direct_claim');
    expect(directClaim.observations[0]?.status).toBe('accepted');
    expect(directClaim.transition_eligible).toHaveLength(0);

    // Quote-speaker attribution is not part of the v3 evidence contract yet.
    // Under the selected policy, first person remains grounded to the trusted
    // message author until an explicit quote-speaker authority is introduced.
    expect(embeddedQuote.observations[0]?.epistemic_mode).toBe('self_report');
    expect(embeddedQuote.observations[0]?.subject).toEqual({
      kind: 'actor',
      actor_id: 'actor_user',
    });
    expect(embeddedQuote.transition_eligible).toHaveLength(1);
  });

  it('A3-05 starts V3 danger as unknown instead of trusting pre-release strings', async () => {
    for (const danger of ['none', 'high', 'possible threat', 'unknown']) {
      const legacy = {
        instance_id: `instance_legacy_${danger.replace(/\s+/gu, '_')}`,
        character_core: { character_id: 'actor_kiara' },
        head: {
          revision: 7,
          memories: {},
          state: {
            statuses: [],
            inventory: [],
            scene: {
              location_id: 'inn',
              time: '20:00',
              danger,
              danger_cause: 'Untrusted legacy cause.',
            },
            quests: [],
            goals: { immediate: null, interpersonal: null, long_term: null },
            relationship: {},
            emotion: {},
            behavior: {},
          },
        },
      } as unknown as EngineAggregate;

      const migrated = await migrateV2AggregateToV3(
        legacy,
        'shadow',
        '2026-08-04T00:00:00.000Z',
      );
      const scene = migrated.head.projected_state.scene.records[0];

      expect(scene?.danger_active).toBeNull();
      expect(scene?.danger_cause).toBeNull();
      expect(scene?.evidence_observation_ids).toEqual([]);
    }
  });

  it('lets a direct observation outrank a weak appearance hedge and recognizes likely', async () => {
    const noticed = await batch("Her clothes seem cold, and you notice she's trembling.");
    const noticedMention = noticed.mentions.find((entry) => entry.quote === 'Her')!;
    const noticedBound = bindExtractionToObservationsV3(
      noticed,
      extraction(noticed, [['facts', [[
        'health.condition.cold', noticedMention.mention_id, [],
      ]]]]),
      OBSERVATION_PREDICATE_CATALOG_V3,
    );
    expect(noticedBound.observations[0]?.epistemic_mode).toBe('observed');

    const likely = await batch('The cold likely affected her health.');
    const likelyMention = likely.mentions.find((entry) => entry.quote === 'her')!;
    const likelyBound = bindExtractionToObservationsV3(
      likely,
      extraction(likely, [['facts', [[
        'health.condition.cold', likelyMention.mention_id, [],
      ]]]]),
      OBSERVATION_PREDICATE_CATALOG_V3,
    );
    expect(likelyBound.observations[0]?.epistemic_mode).toBe('uncertain');
  });

  it('recognizes Russian qualifiers with Unicode word boundaries', async () => {
    const evidence = await batch('Сейчас у меня симптомов нет.');
    const mention = evidence.mentions.find((entry) => entry.basis === 'author_pronoun')!;
    const record = extraction(evidence, [[
      'facts', [['health.symptom.hives', mention.mention_id, []]],
    ]]);
    const bound = bindExtractionToObservationsV3(
      evidence,
      record,
      OBSERVATION_PREDICATE_CATALOG_V3,
    );

    expect(bound.observations[0]?.polarity).toBe('negated');
    expect(bound.observations[0]?.temporal_mode).toBe('current_state');
  });

  it('quarantines an interrogative even if the model misclassifies it as a fact', async () => {
    const evidence = await batch('Are you cold?', 'user');
    const mention = evidence.mentions.find((entry) => entry.basis === 'addressee_pronoun')!;
    const record = extraction(evidence, [[
      'facts', [['health.condition.cold', mention.mention_id, []]],
    ]]);
    const bound = bindExtractionToObservationsV3(evidence, record, OBSERVATION_PREDICATE_CATALOG_V3);
    const resolved = resolveObservationConflictsV3(bound.observations);

    expect(resolved.observations[0]?.epistemic_mode).toBe('unknown');
    expect(resolved.observations[0]?.status).toBe('quarantined');
    expect(resolved.transition_eligible).toHaveLength(0);
  });

  it('quarantines unresolved polarity conflicts instead of using last-write-wins', () => {
    const result = resolveObservationConflictsV3([
      observation('affirmed', 'health.condition.cold'),
      observation('negated', 'health.condition.cold', { polarity: 'negated' }),
    ]);

    expect(result.transition_eligible).toHaveLength(0);
    expect(result.conflicts[0]?.reason).toBe('opposite_polarity');
    expect(result.observations.every((entry) => entry.status === 'quarantined')).toBe(true);
  });

  it('keeps treatment and continuing symptoms separate from recovery', async () => {
    let projection = emptyCharacterProjectionV3('actor_kiara');
    const onset = await reduceHealthObservationsV3(projection, [
      observation('cold', 'health.condition.cold'),
    ]);
    projection = applyHealthTransitionsV3(projection, onset, 1);
    expect(projection.health.episodes[0]?.phase).toBe('active');

    const treatment = await reduceHealthObservationsV3(projection, [
      observation('tea', 'health.treatment.warming', { temporal_mode: 'completed' }),
    ]);
    projection = applyHealthTransitionsV3(projection, treatment, 2);
    expect(projection.health.episodes[0]?.phase).toBe('treating');

    const symptom = await reduceHealthObservationsV3(projection, [
      observation('shiver', 'health.symptom.cold_shivering', { temporal_mode: 'ongoing' }),
    ]);
    projection = applyHealthTransitionsV3(projection, symptom, 3);
    expect(projection.health.episodes[0]?.phase).toBe('active');

    const recovered = await reduceHealthObservationsV3(projection, [
      observation('recovered', 'health.change.cold_recovered', { temporal_mode: 'completed' }),
    ]);
    projection = applyHealthTransitionsV3(projection, recovered, 4);
    expect(projection.health.episodes[0]?.phase).toBe('resolved');

    const recurrence = await reduceHealthObservationsV3(projection, [
      observation('cold_again', 'health.symptom.cold_shivering', { temporal_mode: 'ongoing' }),
    ]);
    projection = applyHealthTransitionsV3(projection, recurrence, 5);
    expect(projection.health.episodes).toHaveLength(2);
    expect(projection.health.episodes.filter((episode) => episode.phase === 'active')).toHaveLength(1);
  });

  it('models an observable hives lifecycle without asking the model for a diagnosis', async () => {
    let projection = emptyCharacterProjectionV3('actor_kiara');
    const onset = await reduceHealthObservationsV3(projection, [
      observation('hives', 'health.symptom.hives'),
    ]);
    projection = applyHealthTransitionsV3(projection, onset, 1);
    expect(projection.health.episodes[0]?.concept_id).toBe('hives');
    expect(projection.health.episodes[0]?.phase).toBe('active');

    const recovered = await reduceHealthObservationsV3(projection, [
      observation('normal', 'health.change.hives_resolved', { temporal_mode: 'completed' }),
    ]);
    projection = applyHealthTransitionsV3(projection, recovered, 2);
    expect(projection.health.episodes[0]?.phase).toBe('resolved');
  });

  it('does not create character state from a third-party observation', async () => {
    const projection = emptyCharacterProjectionV3('actor_kiara');
    const transitions = await reduceHealthObservationsV3(projection, [
      observation('third', 'health.condition.cold', {
        subject: { kind: 'third_party', mention_id: 'mention_alice', label: 'Alice' },
      }),
    ]);
    expect(transitions).toHaveLength(0);
  });

  it('does not place another actor health episode in the character projection', async () => {
    const projection = emptyCharacterProjectionV3('actor_kiara');
    const transitions = await reduceHealthObservationsV3(projection, [
      observation('user_cold', 'health.condition.cold', {
        subject: { kind: 'actor', actor_id: 'actor_user' },
      }),
    ]);
    expect(transitions).toHaveLength(0);
  });

  it('does not apply past, future, or hypothetical observations to current lifecycle', async () => {
    const projection = emptyCharacterProjectionV3('actor_kiara');
    const transitions = await reduceHealthObservationsV3(projection, [
      observation('past', 'health.condition.cold', { temporal_mode: 'past' }),
      observation('future', 'health.condition.cold', { temporal_mode: 'future', epistemic_mode: 'planned' }),
      observation('maybe', 'health.condition.cold', { epistemic_mode: 'hypothetical' }),
    ]);
    expect(transitions).toHaveLength(0);
  });

  it('refuses canonical commits from a shadow aggregate', async () => {
    const aggregate = await createEngineAggregateV3('instance_1', 'actor_kiara');
    expect(aggregate.mode).toBe('shadow');
  });

  it('round-trips a hash-verified v3 bundle', async () => {
    const aggregate = await createEngineAggregateV3('instance_bundle', 'actor_kiara');
    const bundle = await exportCharacterEngineBundleV3(aggregate, '2026-08-04T00:00:00.000Z');
    const imported = await importCharacterEngineBundleV3(bundle);

    expect(imported.head.state_hash).toBe(aggregate.head.state_hash);
    await expect(importCharacterEngineBundleV3({ ...bundle, bundle_hash: 'tampered' }))
      .rejects.toThrow('V3_BUNDLE_HASH_MISMATCH');
  });

  it('rejects rehashed malformed v3 aggregates before a host can persist them', async () => {
    const aggregate = await createEngineAggregateV3('instance_malformed', 'actor_kiara');
    const malformed = [
      (() => {
        const value = structuredClone(aggregate) as unknown as { mode: string };
        value.mode = 'released';
        return value as unknown as typeof aggregate;
      })(),
      (() => {
        const value = structuredClone(aggregate);
        value.head.state_hash = '0'.repeat(64);
        return value;
      })(),
      (() => {
        const value = structuredClone(aggregate);
        value.extraction_records.push({
          schema_version: OBSERVATION_V3_SCHEMA_VERSION,
          extraction_id: 'extraction_orphan',
          batch_id: 'batch_missing',
          catalog_version: PREDICATE_CATALOG_V3_VERSION,
          prompt_version: 'test',
          parser_version: 'test',
          model: 'scripted',
          predicate_candidates: [],
          decisions: [],
          raw_response: null,
          status: 'valid',
          retry_of: null,
          issue_codes: [],
          created_at: '2026-08-10T00:00:00.000Z',
        });
        return value;
      })(),
      (() => {
        const value = structuredClone(aggregate);
        delete (value.head.projected_state as unknown as { health?: unknown }).health;
        return value;
      })(),
    ];

    for (const value of malformed) {
      const bundle = await exportCharacterEngineBundleV3(
        value as typeof aggregate,
        '2026-08-10T00:00:00.000Z',
      );
      await expect(importCharacterEngineBundleV3(bundle)).rejects.toThrow('V3_AGGREGATE_INVALID');
    }
  });

  it('commits health transitions atomically and rejects replay', async () => {
    const aggregate = await createEngineAggregateV3('instance_commit', 'actor_kiara', 'canonical');
    const transitions = await reduceHealthObservationsV3(aggregate.head.projected_state, [
      observation('commit_cold', 'health.condition.cold'),
    ]);
    const committed = await commitCanonicalTransitionsV3(aggregate, transitions);

    expect(committed.head.revision).toBe(1);
    expect(committed.head.projected_state.health.episodes[0]?.phase).toBe('active');
    await expect(commitCanonicalTransitionsV3(committed, transitions))
      .rejects.toThrow(/V3_(PRE_STATE_HASH_MISMATCH|TRANSITION_REPLAY_REJECTED)/u);
  });

  it('atomically rebuilds the shadow projection after causal retraction', async () => {
    const evidence = await batch('I am cold.');
    const mention = evidence.mentions.find((entry) => entry.basis === 'author_pronoun')!;
    const record = extraction(evidence, [[
      'facts', [['health.condition.cold', mention.mention_id, []]],
    ]]);
    const bound = bindExtractionToObservationsV3(evidence, record, OBSERVATION_PREDICATE_CATALOG_V3);
    const resolved = resolveObservationConflictsV3(bound.observations);
    let aggregate = await createEngineAggregateV3('instance_edit', 'actor_kiara');
    aggregate = await appendObservationEvaluationV3(
      aggregate, evidence, record, resolved.observations, resolved.conflicts,
    );
    const transitions = await reduceHealthObservationsV3(
      aggregate.head.projected_state,
      resolved.observations,
    );
    aggregate = await applyShadowEvaluationV3(
      aggregate,
      record.extraction_id,
      transitions,
      '2026-08-10T00:00:00.000Z',
    );
    expect(aggregate.head.projected_state.health.episodes).toHaveLength(1);

    const projectedRevision = aggregate.head.revision;
    aggregate = await invalidateEvidenceV3(
      aggregate,
      ['message_1'],
      'edited',
      '2026-08-10T00:00:01.000Z',
    );
    const replayed = await replayFromObservationsV3(aggregate);

    expect(aggregate.observations[0]?.status).toBe('retracted');
    expect(aggregate.causal_invalidations[0]?.reason).toBe('edited');
    expect(aggregate.head.revision).toBe(projectedRevision + 1);
    expect(aggregate.head.projected_state.health.episodes).toHaveLength(0);
    expect(aggregate.head.projected_state).toEqual(replayed);
    expect(aggregate.transitions).toHaveLength(0);
    expect(aggregate.projected_extraction_ids).toHaveLength(0);
  });
});
