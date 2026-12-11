# character-state-engine

A TypeScript engine that stores inventory, relationships, and memories for LLM characters and NPCs. It tracks what each character knows and checks drafts for contradictions, such as using an item the character does not have. When a turn is edited or rewound, it can restore the earlier state and memories in a new revision.

Status: Early alpha (extracted from a personal RP/character state engine). The continuity guard is a heuristic lexical checker, not an LLM verifier.

```ts
import { PROPOSAL_SCHEMA_VERSION, SCHEMA_VERSION } from '@character-state-engine/contracts';
import {
  CharacterEngine, InMemoryStorage, RELATIONSHIP_LEVEL_RANGES,
  buildGuardLexicon, checkContinuity, createUnknownRelationship,
} from '@character-state-engine/core';

const engine = new CharacterEngine(new InMemoryStorage(), {
  schema_version: SCHEMA_VERSION, config_id: 'demo',
  level_ranges: RELATIONSHIP_LEVEL_RANGES, status_guidance: {},
});
await engine.initialize('visit_1', {
  schema_version: SCHEMA_VERSION, character_id: 'visitor',
  identity: { display_name: 'Visitor' }, central_drive: 'Visit the archive.',
  psychological_engine: {}, values: [], fears: [], contradictions: [],
  behavioral_expression: {}, voice: {}, agency: {}, boundaries: [],
}, {
  schema_version: SCHEMA_VERSION, character_id: 'visitor', revision: 0,
  last_processed_message_id: null,
  scene: { location_id: 'gatehouse', time: '09:00', danger: 'none', danger_cause: null, present_character_ids: ['visitor', 'guard'] },
  relationship: createUnknownRelationship(),
  emotion: { primary: 'calm', secondary: null, intensity: 'none', cause: null, expires_after_turns: null },
  behavior: { openness: 'low', initiative: 'low', approach: 'wait', outward_style: 'polite', hidden_impulse: null },
  goals: { immediate: null, interpersonal: null, long_term: null },
  inventory: [{ item_id: 'brass_key', label: 'brass key', quantity: 1, status: 'held', notes: null }],
  world_flags: {}, active_threads: [], recent_events: [], status_effects: [],
});

const turn = await engine.processProposal('visit_1', {
  schema_version: PROPOSAL_SCHEMA_VERSION, proposal_id: 'p1', base_revision: 0,
  event_type: 'item_transfer', evidence_message_ids: ['m1'], rationale: 'Returned the key.',
  operations: [{ op: 'inventory_remove', item_id: 'brass_key', quantity: 1 }],
}, { message_id: 'm1', recent_message_ids: ['m1'] });

const state = (await engine.load('visit_1'))!;
const flags = checkContinuity('I use the brass key to unlock the door.', state.head, buildGuardLexicon(state), { messageId: 'm2' });
console.log(turn.status, flags.map((f) => f.code)); // 'committed' ['MISSING_ITEM_USED']
```

See [examples/demo.ts](examples/demo.ts) for the full key handoff, memory retrieval, secret leak, and `rollbackTo()` walkthrough.

![Character State Engine overview](docs/overview.png)

## Demo

Browser demo (runs the engine locally in the browser, no API key): [yargf0.github.io/character-state-engine](https://yargf0.github.io/character-state-engine/).

Run [examples/live-llm.ts](examples/live-llm.ts) with `npm run demo:llm` for an OpenAI-compatible endpoint or local Ollama.

Requires Node.js 22.12 or later. The demo runs without an API key.

```sh
npm install && npm run demo
```

The demo commits a turn in which the guard hands over a brass key, then retrieves the memory of the handoff for a prompt. A separate draft leaks the guard's secret and triggers a warning. To simulate an edit, the demo rolls back the handoff. The new revision restores the prior inventory, memories, and trust. The continuity check then flags a draft that still uses the key.

## Architecture

The engine runs inside your application. It commits changes to world state, relationships, and memories in the same turn.

- The engine validates proposed changes to inventory, relationships, quests, scenes, and statuses. [State types](packages/contracts/src/index.ts)
- Memory search retrieves memories relevant to a prompt for the character who can recall them. [Memory search](packages/core/src/memory.ts)
- The knowledge snapshot tracks who knows a secret, who has heard a rumor, and who holds a false belief. [Epistemic snapshot](packages/core/src/campaign/epistemic-snapshot.ts)
- The continuity guard applies character-specific rules to drafts, including checks for the use of a missing item. [Continuity guard](packages/core/src/continuity-guard.ts)
- Rollback restores the state and memories from before the affected turn in a new revision. History retains the old turn. [Engine](packages/core/src/engine.ts)

## Related projects

- Mem0 extracts conversation memories for later search. [Mem0 memory operations](https://docs.mem0.ai/core-concepts/memory-operations/add)
- Letta runs stateful agents with persistent memory. [Letta stateful agents](https://docs.letta.com/concepts/stateful-agents)
- LangGraph checkpoints workflow state to support replay and branching. [LangGraph persistence](https://docs.langchain.com/oss/python/langgraph/persistence)

## License

Derived from the work of the Character Engine contributors. Licensed under [AGPL-3.0-or-later](LICENSE).
