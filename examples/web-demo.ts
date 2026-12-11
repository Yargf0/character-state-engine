import type { ContinuityViolation } from '@character-state-engine/contracts';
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
  demoInputs,
  editedTurn,
  keyDraft,
  originalTurn,
  secretDraft,
} from './demo-scene.js';

const steps = document.querySelector<HTMLFieldSetElement>('#steps')!;
const commitButton = document.querySelector<HTMLButtonElement>('#commit')!;
const secretButton = document.querySelector<HTMLButtonElement>('#check-secret')!;
const rollbackButton = document.querySelector<HTMLButtonElement>('#rollback')!;
const keyButton = document.querySelector<HTMLButtonElement>('#check-key')!;
const resetButton = document.querySelector<HTMLButtonElement>('#reset')!;
const form = document.querySelector<HTMLFormElement>('#draft-form')!;
const draft = document.querySelector<HTMLTextAreaElement>('#draft')!;
const checkButton = document.querySelector<HTMLButtonElement>('#check-draft')!;
const log = document.querySelector('#event-log')!;
const guardOutput = document.querySelector('#guard-output')!;
const errorOutput = document.querySelector('#error')!;
const initialDraft = 'I wait at the gate.';

const explanations: Record<ContinuityViolation['code'], string> = {
  ABSENT_ACTOR_ACTS: 'The draft gives an action to an absent or incapacitated character.',
  MISSING_ITEM_USED: 'The visitor uses an item missing from the current inventory.',
  STATUS_CONTRADICTION: 'The draft contradicts an active status.',
  CONFLICT_IGNORED: 'The draft overlooks an active conflict.',
  KNOWLEDGE_LEAK: 'The draft treats unconfirmed knowledge as fact.',
  PREMATURE_REVELATION: 'The draft reveals a fact the visitor has yet to learn.',
  LOCATION_CONTRADICTION: 'The draft places the visitor outside the current scene without a move.',
};

function renderList(selector: string, values: readonly string[], empty = 'None') {
  const list = document.querySelector(selector)!;
  list.replaceChildren(...(values.length ? values : [empty]).map((value) => {
    const item = document.createElement('li');
    item.textContent = value;
    item.classList.toggle('empty', values.length === 0);
    return item;
  }));
}

function showError(error: unknown) {
  errorOutput.textContent = error instanceof Error ? error.message : String(error);
}

async function main() {
  const { id, config, card, state, proposal, context } = demoInputs();
  const campaign = campaignKnowledge();
  const actors = ['guard', state.character_id];
  const visitorBeliefs = buildEpistemicSnapshot(campaign, state.character_id);
  let engine = new CharacterEngine(new InMemoryStorage(), config);
  let aggregate = await engine.initialize(id, card, state);
  let checkedDraft = initialDraft;

  function addLog(message: string) {
    const entry = document.createElement('li');
    const revision = document.createElement('span');
    revision.textContent = `Rev ${aggregate.head.revision}`;
    entry.append(revision, message);
    log.prepend(entry);
  }

  function renderGuard() {
    const { head } = aggregate;
    const flags = checkContinuity(checkedDraft, head, buildGuardLexicon(aggregate), {
      messageId: 'visitor_draft',
      intentionalDivergences: visitorBeliefs,
    });
    document.querySelector('#checked-draft')!.textContent = checkedDraft;
    document.querySelector('#checked-revision')!.textContent = `Revision ${head.revision}`;
    if (flags.length === 0) {
      const clear = document.createElement('li');
      clear.className = 'clear';
      clear.textContent = 'No conflicts';
      guardOutput.replaceChildren(clear);
    } else {
      guardOutput.replaceChildren(...flags.map((flag) => {
        const item = document.createElement('li');
        const code = document.createElement('code');
        const explanation = document.createElement('p');
        code.textContent = flag.code;
        explanation.textContent = explanations[flag.code];
        item.append(code, explanation);
        return item;
      }));
    }
    return flags;
  }

  function renderState() {
    const { head } = aggregate;
    const trust = head.state.relationship.dimensions.trust.min;
    const turn = ['The visitor waits at the gate.', originalTurn, editedTurn];
    document.querySelector('#scene-turn')!.textContent = turn[head.revision] ?? '';
    document.querySelector('#revision')!.textContent = String(head.revision);
    document.querySelector('#trust')!.textContent = String(trust);
    renderList('#inventory', head.state.inventory.map(({ name }) => name), 'Empty');
    const memories = retrieveMemories(head.memories, {
      actorId: state.character_id,
      query: 'brass key',
      currentRevision: head.revision,
    });
    renderList('#memories', memories.map(({ memory }) => memory.event));
    const secrets = deriveSceneSecrets(campaign, head.state.scene.present_character_ids, state.character_id);
    for (const actor of actors) {
      const beliefs = actor === state.character_id ? visitorBeliefs : buildEpistemicSnapshot(campaign, actor);
      renderList(`#${actor}-facts`, secrets
        .filter((secret) => secret.knows_actor_ids.includes(actor))
        .map((secret) => secret.proposition));
      renderList(`#${actor}-rumors`, beliefs
        .filter((belief) => belief.epistemic_status === 'rumor')
        .map((belief) => belief.believed_proposition));
      renderList(`#${actor}-false-beliefs`, beliefs
        .filter((belief) => belief.epistemic_status === 'false_belief')
        .map((belief) => belief.believed_proposition));
    }
    renderGuard();
  }

  function updateButtons() {
    const { revision } = aggregate.head;
    commitButton.disabled = revision !== 0;
    secretButton.disabled = revision !== 1;
    rollbackButton.disabled = revision !== 1;
    keyButton.disabled = revision !== 2;
    checkButton.disabled = steps.disabled || !draft.value.trim();
  }

  async function run(action: () => Promise<void>) {
    if (steps.disabled) return;
    steps.disabled = true;
    checkButton.disabled = true;
    errorOutput.textContent = '';
    try {
      await action();
      renderState();
    } catch (error) {
      showError(error);
    } finally {
      steps.disabled = false;
      updateButtons();
    }
  }

  function checkDraft(text: string, label: string) {
    draft.value = text;
    checkedDraft = text;
    const flags = renderGuard();
    const result = flags.map(({ code }) => code).join(', ') || 'No conflicts';
    addLog(`${label} · ${result}`);
    updateButtons();
  }

  commitButton.addEventListener('click', () => void run(async () => {
    const result = await engine.processProposal(id, proposal, context);
    if (result.status !== 'committed') {
      throw new Error(`The turn failed to commit (${result.status}).`);
    }
    aggregate = result.aggregate;
    addLog('Committed the handoff, recorded a memory, and raised trust from 4 to 5.');
  }));
  secretButton.addEventListener('click', () => checkDraft(secretDraft, 'Checked the tunnel draft'));
  rollbackButton.addEventListener('click', () => void run(async () => {
    const turn = aggregate.records.find(({ status }) => status === 'committed');
    if (!turn) throw new Error('The handoff is missing from history.');
    const result = await engine.rollbackTo(id, turn.record_id);
    aggregate = result.aggregate;
    addLog('Rolled back the handoff. Restored inventory, memory, and trust to their prior values.');
  }));
  keyButton.addEventListener('click', () => checkDraft(keyDraft, 'Checked the key draft'));
  resetButton.addEventListener('click', () => void run(async () => {
    const nextEngine = new CharacterEngine(new InMemoryStorage(), config);
    aggregate = await nextEngine.initialize(id, card, state);
    engine = nextEngine;
    draft.value = checkedDraft = initialDraft;
    log.replaceChildren();
    addLog('Reset the scene.');
  }));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = draft.value.trim();
    if (!steps.disabled && text) checkDraft(text, 'Checked a custom draft');
  });
  draft.addEventListener('input', updateButtons);

  draft.value = initialDraft;
  addLog('Initialized the gatehouse scene.');
  renderState();
  steps.disabled = false;
  updateButtons();
}

void main().catch(showError);
