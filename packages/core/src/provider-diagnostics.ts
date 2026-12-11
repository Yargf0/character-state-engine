import {
  EXECUTION_TRACE_VERSION,
  type ProviderCapabilities,
  type RedactedExecutionTrace,
  type StableId,
} from '@character-state-engine/contracts';
import { sha256, stableId } from './utils.js';

export interface ExecutionTraceInput {
  operation: StableId;
  provider: string;
  model: string | null;
  capabilities: ProviderCapabilities;
  input: unknown;
  response?: unknown;
  inputTokens?: number | null;
  outputTokens?: number | null;
  latencyMs: number;
  queueTimeMs?: number | null;
  retryCount: number;
  outcome: RedactedExecutionTrace['outcome'];
  diagnosticCodes?: string[];
  parserVersion?: string | null;
  contractVersion?: string | null;
  parserResult?: string | null;
  cacheUsed?: boolean | null;
  now?: string;
}

export async function providerFingerprint(
  provider: string,
  model: string | null,
): Promise<{ provider: string; model: string | null }> {
  return {
    provider: await sha256(provider.trim().toLocaleLowerCase()),
    model: model ? await sha256(model.trim()) : null,
  };
}

export async function createRedactedExecutionTrace(
  input: ExecutionTraceInput,
): Promise<RedactedExecutionTrace> {
  const now = input.now ?? new Date().toISOString();
  const fingerprints = await providerFingerprint(input.provider, input.model);
  const inputHash = await sha256(input.input);
  const responseHash = input.response === undefined
    ? null
    : await sha256(input.response);
  return {
    trace_version: EXECUTION_TRACE_VERSION,
    trace_id: stableId(
      'execution_trace',
      `${input.operation}:${inputHash}:${now}`,
    ),
    operation: input.operation,
    provider_fingerprint: fingerprints.provider,
    model_fingerprint: fingerprints.model,
    capability_snapshot: { ...input.capabilities },
    input_hash: inputHash,
    response_hash: responseHash,
    input_tokens: input.inputTokens ?? null,
    output_tokens: input.outputTokens ?? null,
    latency_ms: Math.max(0, Math.round(input.latencyMs)),
    queue_time_ms:
      input.queueTimeMs === null || input.queueTimeMs === undefined
        ? null
        : Math.max(0, Math.round(input.queueTimeMs)),
    retry_count: Math.max(0, Math.round(input.retryCount)),
    outcome: input.outcome,
    diagnostic_codes: [...new Set(input.diagnosticCodes ?? [])],
    parser_version: input.parserVersion ?? null,
    contract_version: input.contractVersion ?? null,
    parser_result: input.parserResult ?? null,
    cache_used: input.cacheUsed ?? null,
    created_at: now,
  };
}
