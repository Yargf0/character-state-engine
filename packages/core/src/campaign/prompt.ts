import type {
  Campaign,
  CampaignBranchAggregate,
  CampaignScene,
  KnowledgeTransfer,
  ObservedEvent,
  SceneHandoffRecord,
  StableId,
  TrackerTemplate,
} from '@character-state-engine/contracts';
import { canCharacterKnowEvent } from '../event-ledger.js';
import { formatPromptValue } from '../prompt.js';
import { projectPromptBlocks, type PromptProjectionBlock } from '../prompt-projection.js';
import {
  packPrompt,
  type PromptBlock,
  type TokenCounter,
} from '../prompt-packer.js';

export type CampaignPromptBlock = PromptBlock;
export interface CampaignPromptProjection {
  blocks: PromptProjectionBlock[];
}

export interface PackedCampaignPrompt {
  text: string;
  token_count: number;
  included_block_ids: string[];
  omitted_block_ids: string[];
}

export interface CampaignPromptProjectionContext {
  events?: ObservedEvent[];
  knowledgeTransfers?: KnowledgeTransfer[];
  trackerTemplates?: TrackerTemplate[];
  /** 1.8 — optional token-costly list of active facts the actor does not know. */
  epistemicEmphasis?: boolean;
}

const section = (title: string, lines: string[]): string =>
  [`[${title}]`, ...lines].join('\n');

function pointerValue(value: unknown, pointer: string): unknown {
  if (!pointer) return value;
  if (!pointer.startsWith('/')) return undefined;
  let current = value;
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(current)) current = current[Number(key)];
    else if (current && typeof current === 'object') current = (current as Record<string, unknown>)[key];
    else return undefined;
  }
  return current;
}

export function renderCampaignPromptBlocks(
  campaign: Campaign,
  branch: CampaignBranchAggregate,
  scene: CampaignScene | null,
  handoffs: SceneHandoffRecord[],
  actorId: StableId,
  query = '',
  projection: CampaignPromptProjectionContext = {},
): CampaignPromptBlock[] {
  const state = branch.head.state;
  const eventById = new Map(
    (projection.events ?? []).map((event) => [event.event_id, event]),
  );
  const knowledgeTransfers = projection.knowledgeTransfers ?? [];
  const activeFacts = Object.values(state.facts)
    .filter((fact) => fact.invalidated_at_revision === null)
    .filter((fact) =>
      fact.source_event_ids.length === 0 ||
      fact.source_event_ids.some((eventId) => {
        const event = eventById.get(eventId);
        return !!event && canCharacterKnowEvent(
          event,
          knowledgeTransfers,
          actorId,
          state.revision,
        );
      }),
    );
  const activeBeliefs = Object.values(state.beliefs).filter(
    (belief) =>
      belief.knower_id === actorId &&
      belief.invalidated_at_revision === null,
  );
  const falseFactIds = new Set(
    activeBeliefs
      .filter((belief) => belief.epistemic_status === 'false_belief')
      .flatMap((belief) => belief.fact_id ? [belief.fact_id] : []),
  );
  const visibleFacts = activeFacts.filter(
    (fact) => !falseFactIds.has(fact.fact_id),
  );
  const unknownFacts = Object.values(state.facts).filter(
    (fact) =>
      fact.invalidated_at_revision === null &&
      !visibleFacts.some((visible) => visible.fact_id === fact.fact_id),
  );
  const activeObjectives = Object.values(state.objectives).filter(
    (objective) =>
      !['completed', 'failed', 'abandoned'].includes(objective.status),
  );
  const templates = new Map(
    (projection.trackerTemplates ?? []).map((template) => [template.template_id, template]),
  );
  const activeTrackers = Object.values(state.trackers ?? {})
    .filter((tracker) => ['planned', 'active'].includes(tracker.status))
    .filter((tracker) =>
      !tracker.owner_id ||
      tracker.owner_id === actorId ||
      tracker.participant_ids.length === 0 ||
      tracker.participant_ids.includes(actorId),
    )
    .map((tracker) => {
      const template = templates.get(tracker.template_id);
      const fields = template?.prompt_fields.length
        ? template.prompt_fields.map((field) => {
            const value = pointerValue(tracker.data, field.path);
            return value === undefined ? null : `${field.label}=${formatPromptValue(value)}`;
          }).filter(Boolean)
        : [`data=${formatPromptValue(tracker.data).slice(0, 800)}`];
      return `${tracker.tracker_id} [${tracker.kind}/${tracker.status}]: ${tracker.title}; ${fields.join('; ')}`;
    });
  const relationshipEventIds = new Set(
    handoffs
      .filter((handoff) => handoff.status === 'committed')
      .flatMap((handoff) =>
        (handoff.proposal.relationship_impacts ?? []).flatMap((impact) => impact.event_ids),
      ),
  );
  const relationshipKnowledge = (projection.knowledgeTransfers ?? [])
    .filter((transfer) => transfer.knower_id === actorId)
    .filter((transfer) => transfer.invalidated_at_revision === null)
    .filter((transfer) => {
      const event = transfer.event_id ? eventById.get(transfer.event_id) : null;
      return !event || relationshipEventIds.has(event.event_id);
    })
    .map((transfer) => {
      const event = transfer.event_id ? eventById.get(transfer.event_id) : null;
      return `${transfer.acquisition.toUpperCase()} [${event?.event_type ?? 'belief'}]: ${transfer.proposition}`;
    });
  const openThreads = Object.values(state.unresolved_threads).filter(
    (thread) =>
      thread.status === 'open' &&
      (thread.participant_ids.length === 0 || thread.participant_ids.includes(actorId)),
  );
  const holdings = Object.values(state.items).flatMap((item) =>
    Object.entries(item.holdings).map(([owner, quantity]) =>
      `${item.item_id} (${item.name}): owner=${owner}; quantity=${quantity}`,
    ),
  );
  const actorKnowsHandoff = (handoff: SceneHandoffRecord): boolean =>
    handoff.proposal.events.every((event) =>
      canCharacterKnowEvent(event, knowledgeTransfers, actorId, state.revision),
    );
  const latestHandoff = [...handoffs]
    .reverse()
    .find(
      (handoff) =>
        handoff.status === 'committed' &&
        handoff.handoff_id === state.latest_handoff_id &&
        actorKnowsHandoff(handoff),
    );
  const queryTerms = new Set(
    query
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}_]+/u)
      .filter((value) => value.length >= 3),
  );
  const history = handoffs
    .filter(
      (handoff) =>
        handoff.status === 'committed' &&
        handoff.handoff_id !== latestHandoff?.handoff_id &&
        actorKnowsHandoff(handoff),
    )
    .map((handoff, index) => {
      const text = [
        handoff.proposal.scene_summary,
        handoff.proposal.next_scene_seed.opening_context,
      ].join(' ');
      const terms = new Set(
        text
          .toLocaleLowerCase()
          .split(/[^\p{L}\p{N}_]+/u)
          .filter((value) => value.length >= 3),
      );
      const overlap = [...queryTerms].filter((value) =>
        terms.has(value),
      ).length;
      const actorPresent = handoff.proposal.events.some((event) =>
        event.participant_ids.includes(actorId),
      );
      return {
        handoff,
        score:
          overlap * 4 +
          (actorPresent ? 3 : 0) +
          index / Math.max(1, handoffs.length),
      };
    })
    .filter((value) => queryTerms.size === 0 || value.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 3)
    .map(
      ({ handoff }) =>
        `r${handoff.committed_revision}: ${handoff.proposal.scene_summary}`,
    );
  const blocks = [
    {
      id: 'campaign_authority',
      priority: 0,
      mandatory: true,
      text: section('CAMPAIGN AUTHORITY', [
        `campaign_id=${campaign.campaign_id}`,
        `branch_id=${branch.branch_id}`,
        `revision=${state.revision}`,
        'Campaign truth is canonical. Do not convert beliefs or rumors into facts.',
      ]),
    },
    {
      id: 'campaign_truth',
      priority: 0,
      mandatory: true,
      text: section('CAMPAIGN TRUTH', [
        ...Object.entries(state.world.flags).map(
          ([key, value]) => `flag.${key}=${formatPromptValue(value)}`,
        ),
        ...Object.entries(state.world.locations).map(
          ([key, value]) => `location.${key}=${value}`,
        ),
        ...visibleFacts.map(
          (fact) =>
            `fact.${fact.fact_id} [confidence=${fact.confidence}]: ${fact.proposition}`,
        ),
        ...holdings,
      ]),
    },
    {
      id: 'active_scene',
      priority: 1,
      mandatory: true,
      text: section(
        'ACTIVE SCENE',
        scene
          ? [
              `scene_id=${scene.scene_id}`,
              `title=${scene.title}`,
              `location=${scene.local_state.location_id}`,
              `participants=${scene.local_state.present_character_ids.join(', ')}`,
              `goal=${scene.local_state.scene_goal ?? 'none'}`,
            ]
          : ['No active campaign scene is bound to this chat.'],
      ),
    },
    {
      id: 'active_objectives',
      priority: 1,
      mandatory: false,
      text: section(
        'ACTIVE OBJECTIVES',
        activeObjectives.map(
          (objective) =>
            `${objective.objective_id} [${objective.status}]: ${objective.title}`,
        ),
      ),
    },
    {
      id: 'latest_handoff',
      priority: 2,
      mandatory: false,
      text: section(
        'LATEST HANDOFF',
        latestHandoff
          ? [
              latestHandoff.proposal.scene_summary,
              `next_context=${latestHandoff.proposal.next_scene_seed.opening_context}`,
            ]
          : ['none'],
      ),
    },
    {
      id: 'relationship_events',
      priority: 2,
      mandatory: false,
      text: section(
        'RELATIONSHIP EVENTS KNOWN TO ACTOR',
        relationshipKnowledge.length ? relationshipKnowledge : ['none'],
      ),
    },
    {
      id: 'campaign_trackers',
      priority: 2,
      mandatory: false,
      text: section(
        'ACTIVE CAMPAIGN TRACKERS',
        activeTrackers.length ? activeTrackers : ['none'],
      ),
    },
    {
      id: 'character_beliefs',
      priority: 3,
      mandatory: false,
      text: section(
        'CHARACTER KNOWLEDGE',
        activeBeliefs.map((belief) => {
          switch (belief.epistemic_status) {
            case 'false_belief':
              return `You are certain that ${belief.proposition}`;
            case 'rumor':
              return `You heard that ${belief.proposition}, but have not verified it.`;
            case 'confirmed':
              return `You know that ${belief.proposition}`;
            case 'partial':
              return `You know only part of this: ${belief.proposition}`;
            case 'disputed':
              return `You consider this disputed: ${belief.proposition}`;
            case 'unknown':
              return `You are unsure whether ${belief.proposition}`;
          }
        }),
      ),
    },
    ...(projection.epistemicEmphasis
      ? [{
          id: 'knowledge_boundary',
          priority: 4,
          mandatory: false,
          text: section(
            'KNOWLEDGE BOUNDARY',
            unknownFacts.length > 0
              ? unknownFacts.map(
                  (fact) => `You do not know this: ${fact.proposition}`,
                )
              : ['none'],
          ),
        }]
      : []),
    {
      id: 'unresolved_threads',
      priority: 3,
      mandatory: false,
      text: section(
        'UNRESOLVED THREADS',
        openThreads.map(
          (thread) =>
            `${thread.thread_id} [${thread.urgency}]: ${thread.title} — ${thread.description}`,
        ),
      ),
    },
    {
      id: 'relevant_campaign_history',
      priority: 4,
      mandatory: false,
      text: section(
        'RELEVANT CAMPAIGN HISTORY',
        history.length > 0 ? history : ['none'],
      ),
    },
  ];
  return blocks.map((block) => {
    const text = block.text.includes('\n')
      ? block.text
      : `${block.text}\nnone`;
    const lines = text.split('\n');
    const minimumLineCount = block.id === 'campaign_authority' ? 5 : 2;
    return {
      ...block,
      text,
      minimumText: lines.slice(0, minimumLineCount).join('\n'),
      softTokenLimit:
        block.id === 'campaign_truth'
          ? 420
          : block.id === 'campaign_authority'
            ? 140
            : block.id === 'active_scene'
               ? 140
               : block.id === 'campaign_trackers'
                 ? 280
                 : block.id === 'relationship_events'
                   ? 240
                   : 220,
    };
  });
}

export function projectCampaignPrompt(
  campaign: Campaign,
  branch: CampaignBranchAggregate,
  scene: CampaignScene | null,
  handoffs: SceneHandoffRecord[],
  actorId: StableId,
  query = '',
  projection: CampaignPromptProjectionContext = {},
): CampaignPromptProjection {
  return {
    blocks: projectPromptBlocks(renderCampaignPromptBlocks(
      campaign,
      branch,
      scene,
      handoffs,
      actorId,
      query,
      projection,
    )),
  };
}

export async function packCampaignPrompt(
  blocks: CampaignPromptBlock[],
  counter: TokenCounter,
  budget: number,
): Promise<PackedCampaignPrompt> {
  const packed = await packPrompt(
    [{ id: 'campaign', prefix: '', suffix: '', blocks }],
    counter,
    budget,
  );
  return {
    text: packed.text,
    token_count: packed.tokenCount,
    included_block_ids: packed.includedBlockIds,
    omitted_block_ids: packed.omittedBlockIds,
  };
}
