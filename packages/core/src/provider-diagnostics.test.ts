import { describe, expect, it } from 'vitest';
import { createRedactedExecutionTrace } from './provider-diagnostics.js';

describe('Redacted provider diagnostics', () => {
  it('stores hashes and capabilities without raw prompt or response', async () => {
    const trace = await createRedactedExecutionTrace({
      operation: 'relationship_assessment',
      provider: 'secret-provider-name',
      model: 'secret-model-name',
      capabilities: {
        structured_output: true,
        abort: true,
        connection_profiles: false,
        token_counting: true,
        vector_insert: false,
        vector_query: false,
        vector_delete: false,
        vector_scores: false,
      },
      input: { prompt: 'PRIVATE CHAT TEXT MUST NOT BE STORED' },
      response: { raw: 'PRIVATE MODEL RESPONSE MUST NOT BE STORED' },
      latencyMs: 42.4,
      retryCount: 1,
      outcome: 'fallback',
      diagnosticCodes: ['STRUCTURED_OUTPUT_FALLBACK'],
      parserVersion: 'relationship_assessment_v2',
      contractVersion: '1.3.0',
      now: '2026-07-21T00:00:00.000Z',
    });
    const serialized = JSON.stringify(trace);
    expect(serialized).not.toContain('PRIVATE CHAT TEXT');
    expect(serialized).not.toContain('PRIVATE MODEL RESPONSE');
    expect(serialized).not.toContain('secret-provider-name');
    expect(serialized).not.toContain('secret-model-name');
    expect(trace.input_hash).toHaveLength(64);
    expect(trace.response_hash).toHaveLength(64);
    expect(trace.retry_count).toBe(1);
  });
});
