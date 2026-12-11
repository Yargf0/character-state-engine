import { PROPOSAL_SCHEMA_VERSION } from '@character-state-engine/contracts';
import {
  CharacterEngine,
  InMemoryStorage,
  buildGuardLexicon,
  checkContinuity,
  defaultDomainRules,
} from '@character-state-engine/core';
import { demoInputs } from './demo.js';

const baseUrl = (process.env.LLM_BASE_URL ?? 'http://localhost:11434/v1').replace(/\/+$/, '');
const model = process.env.LLM_MODEL ?? 'qwen2.5:7b';
const apiKey = process.env.LLM_API_KEY;

class EndpointUnavailableError extends Error {}

async function complete(system: string, user: string): Promise<string> {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({ model, messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ] }),
    signal: AbortSignal.timeout(120_000),
  }).catch((cause: unknown) => {
    throw new EndpointUnavailableError('Could not reach the LLM endpoint.', { cause });
  });
  if (!response.ok) throw new Error(`LLM endpoint returned HTTP ${response.status}.`);
  const data = await response.json() as { choices?: { message?: { content?: unknown } }[] } | null;
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('The model returned no text.');
  return content.trim();
}

async function main() {
  const { id, config, card, state, proposal, context } = demoInputs();
  const engine = new CharacterEngine(new InMemoryStorage(), config, {
    ...defaultDomainRules,
    declaredWorldFlags: [...defaultDomainRules.declaredWorldFlags, 'archive_unlocked'],
  });
  await engine.initialize(id, card, state);
  const turn = await engine.processProposal(id, proposal, context);
  if (turn.status !== 'committed') throw new Error('The key handoff did not commit.');
  const { aggregate } = turn;
  const { head } = aggregate;
  const memory = Object.values(head.memories).map(({ event }) => event).join(', ');
  console.log(`Revision ${head.revision} | trust ${state.relationship.dimensions.trust.min} → ${head.state.relationship.dimensions.trust.min} | memory: ${memory}`);

  const reply = await complete(
    `You are the visitor at the gatehouse. Inventory: ${head.state.inventory.map(({ name }) => name).join(', ')}. Memory: ${memory}.`,
    'The guard says you may enter the archive. Reply in character in one sentence, showing whether you unlock the door.',
  );
  const messageId = 'turn_2_visitor';
  console.log(`\nVisitor: ${reply}`);
  const flags = checkContinuity(reply, head, buildGuardLexicon(aggregate), { messageId });
  console.log('Continuity flags:', flags.map(({ code, quote }) => ({ code, quote })));

  const sourceMessageIds = ['turn_2_guard', messageId];
  const eventId = 'event_archive_unlocked';
  const unlock = {
    events: [{
      event_id: eventId,
      event_type: 'world_change',
      summary: 'The visitor unlocked the archive door.',
      witnesses: [state.character_id],
      confidence: 1,
    }],
    operations: [{
      operation_id: 'set_archive_unlocked',
      op: 'set_world_flag',
      source_event_id: eventId,
      evidence_message_ids: sourceMessageIds,
      reason: 'The visitor explicitly unlocked the door.',
      confidence: 1,
      payload: { flag_id: 'archive_unlocked', value: true },
    }],
  };
  const json = await complete(
    `Return only JSON. If the visitor explicitly unlocks the archive door in the reply, return ${JSON.stringify(unlock)}. Otherwise return {"events":[],"operations":[]}.`,
    reply,
  );
  const changes: unknown = JSON.parse(json.replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    throw new Error('Expected the model to return a JSON state proposal object.');
  }
  // The host binds the proposal to the reply and the engine validates the model's changes.
  const result = await engine.processProposal(id, {
    ...changes,
    schema_version: PROPOSAL_SCHEMA_VERSION,
    proposal_id: 'turn_2_proposal',
    character_id: state.character_id,
    base_revision: head.revision,
    source_message_ids: sourceMessageIds,
  }, {
    expectedCharacterId: state.character_id,
    expectedBaseRevision: head.revision,
    expectedSourceMessageIds: sourceMessageIds,
    expectedAssistantMessageId: messageId,
  });
  console.log(`Proposal: ${result.status} (revision ${result.aggregate.head.revision})`, result.report.issues);

  // Run npm run demo:llm -- --edit to simulate replacing the visitor's reply.
  if (process.argv.includes('--edit') && result.record) {
    const restored = await engine.rollbackTo(id, result.record.record_id);
    console.log(`Reply edited. Restored prior state at revision ${restored.aggregate.head.revision}.`);
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof EndpointUnavailableError) {
    console.error('Could not reach the LLM endpoint. Start Ollama or point the demo at a running server.');
    console.error(`Set LLM_BASE_URL (current: ${baseUrl}) and LLM_MODEL (current: ${model}).`);
  } else {
    console.error(error instanceof Error ? error.message : 'The LLM demo failed.');
    process.exitCode = 1;
  }
}
