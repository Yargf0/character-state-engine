import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  evaluatorStructuredOutputSchema,
  eventProposalSchema,
} from './proposal-schema.js';

const validProposal = {
  schema_version: '1.4.0',
  proposal_id: 'proposal_schema_test',
  character_id: 'character_schema_test',
  base_revision: 0,
  source_message_ids: ['msg_schema_user', 'msg_schema_assistant'],
  events: [
    {
      event_id: 'event_schema_test',
      event_type: 'betrayal',
      summary: 'Explicit betrayal.',
      witnesses: ['character_schema_test', 'user'],
      confidence: 0.95,
    },
  ],
  operations: [
    {
      operation_id: 'operation_schema_flag',
      op: 'set_relationship_flag',
      source_event_id: 'event_schema_test',
      reason: 'The betrayal is unresolved.',
      evidence_message_ids: ['msg_schema_user', 'msg_schema_assistant'],
      confidence: 0.95,
      payload: {
        flag_id: 'major_unresolved_betrayal',
        value: true,
      },
    },
  ],
};

describe('proposal schemas', () => {
  it('uses the canonical per-operation payload schema at runtime', () => {
    const validate = new Ajv2020({
      allErrors: true,
      strict: true,
    }).compile(eventProposalSchema);
    expect(validate(validProposal)).toBe(true);
    expect(
      validate({
        ...validProposal,
        operations: [
          {
            ...validProposal.operations[0],
            payload: {
              ...validProposal.operations[0]!.payload,
              injected: true,
            },
          },
        ],
      }),
    ).toBe(false);
  });

  it('never accepts decision authority or protected decisions from model output', () => {
    const validate = new Ajv2020({ allErrors: true, strict: true })
      .compile(eventProposalSchema);
    expect(validate({ ...validProposal, decision_authority: 'manual_author' })).toBe(false);
    expect(validate({ ...validProposal, protected_decisions: [] })).toBe(false);
    expect(validate({
      ...validProposal,
      operations: [{ ...validProposal.operations[0], authority: 'user_confirmed' }],
    })).toBe(false);
  });

  it('represents an assistant-only opening source for trusted recovery validation', () => {
    const validate = new Ajv2020({ allErrors: true, strict: true })
      .compile(eventProposalSchema);
    expect(validate({
      ...validProposal,
      source_message_ids: ['msg_schema_assistant'],
      operations: validProposal.operations.map((operation) => ({
        ...operation,
        evidence_message_ids: ['msg_schema_assistant'],
      })),
    })).toBe(true);
    expect(validate({ ...validProposal, source_message_ids: [] })).toBe(false);
  });

  it('accepts dashboard operations and rejects incomplete behavior payloads', () => {
    const validate = new Ajv2020({
      allErrors: true,
      strict: true,
    }).compile(eventProposalSchema);
    const operation = {
      ...validProposal.operations[0],
      operation_id: 'operation_schema_behavior',
      op: 'set_behavior',
      payload: {
        openness: 'moderate',
        initiative: 'high',
        approach: 'careful_search',
        outward_style: 'Carefully searches the room.',
      },
    };
    expect(validate({ ...validProposal, operations: [operation] })).toBe(true);
    expect(
      validate({
        ...validProposal,
        operations: [
          {
            ...operation,
            payload: { openness: 'moderate' },
          },
        ],
      }),
    ).toBe(false);
  });

  it('round-trips group addressing (actor_id/target_actor_id) and rejects malformed ids', () => {
    const validate = new Ajv2020({
      allErrors: true,
      strict: true,
    }).compile(eventProposalSchema);
    const addressed = {
      ...validProposal,
      operations: [
        {
          ...validProposal.operations[0],
          operation_id: 'operation_schema_delta',
          op: 'add_relationship_delta',
          actor_id: 'character_speaker',
          target_actor_id: 'user',
          payload: { scale: 'trust', delta: 2, novelty_key: 'novelty_a' },
        },
      ],
    };
    expect(validate(addressed)).toBe(true);
    // a malformed actor_id must fail the stableId pattern
    expect(
      validate({
        ...addressed,
        operations: [
          { ...addressed.operations[0], actor_id: 'Not A Valid Id' },
        ],
      }),
    ).toBe(false);
  });

  it('emits a Draft-04 subset without modern conditional keywords', () => {
    const serialized = JSON.stringify(
      evaluatorStructuredOutputSchema.value,
    );
    expect(evaluatorStructuredOutputSchema.value.$schema).toBe(
      'http://json-schema.org/draft-04/schema#',
    );
    for (const keyword of [
      '"if":',
      '"then":',
      '"else":',
      '"$defs":',
      '"unevaluatedProperties":',
      '"dependentRequired":',
    ]) {
      expect(serialized).not.toContain(keyword);
    }
  });
});
