import type { PromptBlockDiagnostic } from '@character-state-engine/contracts';

export type { PromptBlockDiagnostic } from '@character-state-engine/contracts';

export interface PromptBlock {
  id: string;
  priority: number;
  mandatory: boolean;
  text: string;
  minimumText: string;
  softTokenLimit: number;
  /** Redacted observability grouping; defaults to the envelope id. */
  layer?: string;
}

export interface PromptEnvelope {
  id: string;
  prefix: string;
  suffix: string;
  blocks: PromptBlock[];
}

export interface TokenCounter {
  readonly accuracy?: 'exact' | 'approximate';
  readonly source?: string;
  count(text: string): Promise<number>;
  truncate(text: string, limit: number): Promise<string>;
}

export interface PromptPackingDiagnostics {
  hardBudget: number;
  responseReserve: number;
  actualTokens: number;
  tokenCountAccuracy: 'exact' | 'approximate';
  tokenCountSource: string;
  blocks: PromptBlockDiagnostic[];
}

export interface PackedPrompt {
  text: string;
  tokenCount: number;
  includedBlockIds: string[];
  omittedBlockIds: string[];
  diagnostics: PromptPackingDiagnostics;
}

export class PromptBudgetError extends Error {
  readonly code = 'PROMPT_MINIMUM_CANONICAL_STATE_EXCEEDS_BUDGET';

  constructor(readonly diagnostics: PromptPackingDiagnostics) {
    super('PROMPT_MINIMUM_CANONICAL_STATE_EXCEEDS_BUDGET');
    this.name = 'PromptBudgetError';
  }
}

function render(
  envelopes: PromptEnvelope[],
  selected: Map<string, string>,
): string {
  return envelopes
    .map((envelope) => {
      const body = envelope.blocks
        .map((block) => selected.get(`${envelope.id}:${block.id}`) ?? '')
        .filter(Boolean);
      if (body.length === 0) return '';
      return [envelope.prefix, ...body, envelope.suffix]
        .filter(Boolean)
        .join('\n\n');
    })
    .filter(Boolean)
    .join('\n\n');
}

async function fitStructured(
  block: PromptBlock,
  counter: TokenCounter,
): Promise<string> {
  const fullTokens = await counter.count(block.text);
  if (fullTokens <= block.softTokenLimit) return block.text;

  const minimumTokens = await counter.count(block.minimumText);
  if (minimumTokens >= block.softTokenLimit) return block.minimumText;

  const fullLines = block.text.split('\n');
  const minimumLines = new Set(block.minimumText.split('\n'));
  const extraLines = fullLines.filter((line) => !minimumLines.has(line));
  let result = block.minimumText;
  for (const line of extraLines) {
    const candidate = `${result}\n${line}`;
    if ((await counter.count(candidate)) <= block.softTokenLimit) {
      result = candidate;
      continue;
    }
    const remaining = Math.max(
      0,
      block.softTokenLimit - (await counter.count(`${result}\n…`)),
    );
    if (remaining > 0) {
      const truncated = (await counter.truncate(line, remaining)).trimEnd();
      if (truncated) result = `${result}\n${truncated}…`;
    }
    break;
  }
  return result;
}

export async function packPrompt(
  envelopes: PromptEnvelope[],
  counter: TokenCounter,
  hardBudget: number,
  responseReserve = 0,
): Promise<PackedPrompt> {
  if (!Number.isInteger(hardBudget) || hardBudget <= 0) {
    throw new Error('PROMPT_HARD_BUDGET_INVALID');
  }
  const selected = new Map<string, string>();
  const ordered = envelopes
    .flatMap((envelope, envelopeIndex) =>
      envelope.blocks.map((block, blockIndex) => ({
        envelope,
        block,
        envelopeIndex,
        blockIndex,
      })),
    )
    .sort(
      (left, right) =>
        left.block.priority - right.block.priority ||
        left.envelopeIndex - right.envelopeIndex ||
        left.blockIndex - right.blockIndex,
    );

  for (const { envelope, block } of ordered) {
    if (block.mandatory) {
      selected.set(`${envelope.id}:${block.id}`, block.minimumText);
    }
  }

  let text = render(envelopes, selected);
  let tokenCount = await counter.count(text);
  if (tokenCount > hardBudget) {
    const diagnostics = await diagnosticsFor(
      envelopes,
      selected,
      counter,
      hardBudget,
      responseReserve,
      tokenCount,
    );
    throw new PromptBudgetError(diagnostics);
  }

  for (const { envelope, block } of ordered) {
    const key = `${envelope.id}:${block.id}`;
    const previous = selected.get(key);
    const fitted = await fitStructured(block, counter);
    selected.set(key, fitted);
    const candidate = render(envelopes, selected);
    const candidateTokens = await counter.count(candidate);
    if (candidateTokens <= hardBudget) {
      text = candidate;
      tokenCount = candidateTokens;
      continue;
    }
    if (previous === undefined) selected.delete(key);
    else selected.set(key, previous);
  }

  text = render(envelopes, selected);
  tokenCount = await counter.count(text);
  const diagnostics = await diagnosticsFor(
    envelopes,
    selected,
    counter,
    hardBudget,
    responseReserve,
    tokenCount,
  );
  return {
    text,
    tokenCount,
    includedBlockIds: diagnostics.blocks
      .filter((block) => block.status !== 'omitted')
      .map((block) => block.id),
    omittedBlockIds: diagnostics.blocks
      .filter((block) => block.status === 'omitted')
      .map((block) => block.id),
    diagnostics,
  };
}

async function diagnosticsFor(
  envelopes: PromptEnvelope[],
  selected: Map<string, string>,
  counter: TokenCounter,
  hardBudget: number,
  responseReserve: number,
  actualTokens: number,
): Promise<PromptPackingDiagnostics> {
  const blocks: PromptBlockDiagnostic[] = [];
  for (const envelope of envelopes) {
    for (const block of envelope.blocks) {
      const value = selected.get(`${envelope.id}:${block.id}`);
      const originalTokens = await counter.count(block.text);
      const finalTokens = value ? await counter.count(value) : 0;
      blocks.push({
        id: block.id,
        envelopeId: envelope.id,
        layer: block.layer ?? envelope.id,
        status: !value
          ? 'omitted'
          : value === block.text
            ? 'included'
            : 'truncated',
        originalTokens,
        finalTokens,
      });
    }
  }
  return {
    hardBudget,
    responseReserve: Math.max(0, responseReserve),
    actualTokens,
    tokenCountAccuracy: counter.accuracy ?? 'approximate',
    tokenCountSource: counter.source ?? 'legacy_counter',
    blocks,
  };
}
