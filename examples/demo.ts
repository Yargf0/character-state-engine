import { pathToFileURL } from 'node:url';
import type { Checkpoint } from '@character-state-engine/contracts';
import {
  CharacterEngine,
  InMemoryStorage,
  buildEpistemicSnapshot,
  buildGuardLexicon,
  checkContinuity,
  deriveSceneSecrets,
  retrieveMemories,
} from '@character-state-engine/core';
import {
  campaignKnowledge,
  characterId,
  demoInputs,
  editedTurn,
  id,
  keyDraft,
  originalTurn,
  secretDraft,
} from './demo-scene.js';

export { demoInputs } from './demo-scene.js';

function recallKey(head: Checkpoint) {
  return retrieveMemories(head.memories, {
    actorId: characterId,
    query: 'brass key',
    currentRevision: head.revision,
  }).map(({ memory }) => memory.event);
}

export async function playDemo() {
  const { config, card, state, proposal, context } = demoInputs();
  const engine = new CharacterEngine(new InMemoryStorage(), config);
  const initial = await engine.initialize(id, card, state);
  const committed = await engine.processProposal(id, proposal, context);
  if (committed.status !== 'committed' || !committed.record) {
    throw new Error('Turn 1 did not commit: ' + JSON.stringify(committed.report.issues));
  }

  const { aggregate: current } = committed;
  const recalled = recallKey(current.head);
  const campaign = campaignKnowledge();
  const beliefs = buildEpistemicSnapshot(campaign, characterId);
  const secrets = deriveSceneSecrets(campaign, current.head.state.scene.present_character_ids, characterId);
  const currentLexicon = buildGuardLexicon(current);
  const secretFlags = checkContinuity(secretDraft, current.head, currentLexicon, {
    messageId: 'draft_secret',
    intentionalDivergences: beliefs,
  });
  const keyOptions = { messageId: 'draft_key' };
  const keyFlagsBefore = checkContinuity(keyDraft, current.head, currentLexicon, keyOptions);

  const rollback = await engine.rollbackTo(id, committed.record.record_id);
  const restored = await engine.load(id);
  if (!restored) throw new Error('Could not reload the restored state.');
  const recalledAfter = recallKey(restored.head);
  const keyFlagsAfter = checkContinuity(keyDraft, restored.head, buildGuardLexicon(restored), keyOptions);

  return {
    initial, committed, recalled, beliefs, secrets, secretFlags,
    keyFlagsBefore, rollback, restored, recalledAfter, keyFlagsAfter,
  };
}

function stateSummary(head: Checkpoint) {
  const inventory = head.state.inventory.map((item) => item.name).join(', ') || '(empty)';
  const memory = Object.values(head.memories).map((entry) => entry.event).join(', ') || '(empty)';
  return `inventory: ${inventory} | memory: ${memory} | trust: ${head.state.relationship.dimensions.trust.min}`;
}

async function main() {
  const demo = await playDemo();
  const { head } = demo.committed.aggregate;
  console.log('character-state-engine\n');
  console.log(`1. Commit turn 1 (revision ${head.revision}) — ${originalTurn}`);
  console.log(`   ${stateSummary(head)} (trust was ${demo.initial.head.state.relationship.dimensions.trust.min})`);
  console.log(`   Memory search for "brass key" → ${demo.recalled.join(', ')}`);
  console.log('\n2. Check what each character knows');
  for (const secret of demo.secrets) {
    console.log(`   Known to ${secret.knows_actor_ids.join(', ')} — ${secret.proposition}`);
  }
  for (const belief of demo.beliefs) {
    console.log(`   Visitor's ${belief.epistemic_status.replace('_', ' ')} — ${belief.believed_proposition}`);
  }
  console.log(`   Continuity guard flags the leaked secret → ${demo.secretFlags.map(({ code }) => code).join(', ')}`);
  console.log(`   Draft "${keyDraft}" → ${demo.keyFlagsBefore.length} flags`);
  console.log(`\n3. Edit turn 1 — ${editedTurn}`);
  console.log(`   rollbackTo() saved revision ${demo.restored.head.revision} — ${stateSummary(demo.restored.head)}`);
  console.log(`   Memory search → ${demo.recalledAfter.length} matches`);
  console.log(`   Same draft → ${demo.keyFlagsAfter.map(({ code }) => code).join(', ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
