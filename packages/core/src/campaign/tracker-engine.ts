import {
  CAMPAIGN_SCHEMA_VERSION,
  TRACKER_CONTRACT_VERSION,
  type CampaignBranchAggregate,
  type CampaignCommitRecord,
  type CampaignRuntimeState,
  type CampaignStorageAdapter,
  type CampaignTracker,
  type JsonValue,
  type ObservedEvent,
  type StableId,
  type TrackerAuditRecord,
  type TrackerPatchOperation,
  type TrackerProposal,
  type TrackerTemplate,
  type TrackerTrigger,
} from '@character-state-engine/contracts';
import {
  applyTrackerPatch,
  evaluateTrackerTrigger,
  normalizeTrackerTrigger,
  validateTrackerInstance,
  validateTrackerTemplate,
} from '../trackers.js';
import { deepClone, sha256, stableId, stableStringify } from '../utils.js';

const BUILT_IN_KINDS = [
  'inventory',
  'resource',
  'objective',
  'promise',
  'debt',
  'unresolved_thread',
  'world_clock',
  'constraint',
] as const;

function builtInSchema(kind: (typeof BUILT_IN_KINDS)[number]): Record<string, JsonValue> {
  const common: Record<string, JsonValue> = {
    type: 'object',
    additionalProperties: true,
    properties: {
      description: { type: 'string', maxLength: 4_000 },
      notes: { type: 'string', maxLength: 4_000 },
    },
  };
  switch (kind) {
    case 'inventory':
      return {
        ...common,
        required: ['holdings'],
        properties: {
          ...common.properties as Record<string, JsonValue>,
          condition: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          holdings: {
            type: 'object',
            additionalProperties: { type: 'number', minimum: 0 },
          },
        },
      };
    case 'resource':
      return {
        ...common,
        required: ['current'],
        properties: {
          ...common.properties as Record<string, JsonValue>,
          current: { type: 'number' },
          maximum: { anyOf: [{ type: 'number' }, { type: 'null' }] },
          unit: { type: 'string', maxLength: 80 },
        },
      };
    case 'objective':
      return {
        ...common,
        properties: {
          ...common.properties as Record<string, JsonValue>,
          completion_policy: { enum: ['manual', 'all_children', 'validated_event'] },
          evidence_event_ids: { type: 'array', items: { type: 'string' }, uniqueItems: true },
          legacy_status: { type: 'string' },
        },
      };
    case 'promise':
    case 'debt':
      return {
        ...common,
        required: ['creditor_id', 'debtor_id'],
        properties: {
          ...common.properties as Record<string, JsonValue>,
          creditor_id: { type: 'string', minLength: 1 },
          debtor_id: { type: 'string', minLength: 1 },
          due_at: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          terms: { type: 'string', maxLength: 4_000 },
        },
      };
    case 'unresolved_thread':
      return {
        ...common,
        properties: {
          ...common.properties as Record<string, JsonValue>,
          urgency: { enum: ['low', 'medium', 'high', 'critical'] },
          resolution_event_ids: { type: 'array', items: { type: 'string' }, uniqueItems: true },
        },
      };
    case 'world_clock':
      return {
        ...common,
        required: ['current', 'segments'],
        properties: {
          ...common.properties as Record<string, JsonValue>,
          current: { type: 'integer', minimum: 0 },
          segments: { type: 'integer', minimum: 1 },
          due_at: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        },
      };
    case 'constraint':
      return {
        ...common,
        required: ['rule'],
        properties: {
          ...common.properties as Record<string, JsonValue>,
          rule: { type: 'string', minLength: 1, maxLength: 4_000 },
          severity: { enum: ['info', 'warning', 'hard'] },
        },
      };
  }
}

export async function builtInTrackerTemplates(
  now = new Date().toISOString(),
): Promise<TrackerTemplate[]> {
  return Promise.all(BUILT_IN_KINDS.map(async (kind) => {
    const schema = builtInSchema(kind);
    return {
      contract_version: TRACKER_CONTRACT_VERSION,
      template_id: `tracker_template_${kind}`,
      name: kind.replace(/_/g, ' '),
      kind,
      schema,
      prompt_fields: [{ path: '/description', label: 'Description' }],
      schema_hash: await sha256(schema),
      source: 'built_in',
      created_at: now,
      updated_at: now,
    } satisfies TrackerTemplate;
  }));
}

function legacyStatus(value: string): CampaignTracker['status'] {
  switch (value) {
    case 'active': return 'active';
    case 'completed':
    case 'resolved': return 'completed';
    case 'failed': return 'failed';
    case 'expired': return 'expired';
    case 'abandoned': return 'abandoned';
    case 'locked':
    case 'available':
    case 'open': return 'planned';
    default: return 'planned';
  }
}

export function migrateLegacyCampaignTrackers(
  state: CampaignRuntimeState,
  now = new Date().toISOString(),
): CampaignRuntimeState {
  const next = deepClone(state);
  next.trackers ??= {};
  next.tracker_triggers ??= {};
  for (const objective of Object.values(next.objectives ?? {})) {
    next.trackers[objective.objective_id] ??= {
      contract_version: TRACKER_CONTRACT_VERSION,
      tracker_id: objective.objective_id,
      template_id: 'tracker_template_objective',
      campaign_id: next.campaign_id,
      branch_id: next.branch_id,
      kind: 'objective',
      title: objective.title,
      status: legacyStatus(objective.status),
      owner_id: null,
      participant_ids: [],
      parent_tracker_id: objective.parent_id,
      prerequisite_tracker_ids: [...objective.prerequisite_ids],
      data: {
        description: objective.description,
        completion_policy: objective.completion_policy,
        evidence_event_ids: [...objective.evidence_event_ids],
        legacy_status: objective.status,
      },
      source_event_ids: [...objective.evidence_event_ids],
      source_refs: [],
      created_revision: 0,
      updated_revision: next.revision,
      created_at: now,
      updated_at: now,
    };
  }
  for (const item of Object.values(next.items ?? {})) {
    next.trackers[item.item_id] ??= {
      contract_version: TRACKER_CONTRACT_VERSION,
      tracker_id: item.item_id,
      template_id: 'tracker_template_inventory',
      campaign_id: next.campaign_id,
      branch_id: next.branch_id,
      kind: 'inventory',
      title: item.name,
      status: 'active',
      owner_id: null,
      participant_ids: Object.keys(item.holdings),
      parent_tracker_id: null,
      prerequisite_tracker_ids: [],
      data: { condition: item.condition, holdings: deepClone(item.holdings) },
      source_event_ids: [],
      source_refs: [],
      created_revision: 0,
      updated_revision: next.revision,
      created_at: now,
      updated_at: now,
    };
  }
  for (const thread of Object.values(next.unresolved_threads ?? {})) {
    next.trackers[thread.thread_id] ??= {
      contract_version: TRACKER_CONTRACT_VERSION,
      tracker_id: thread.thread_id,
      template_id: 'tracker_template_unresolved_thread',
      campaign_id: next.campaign_id,
      branch_id: next.branch_id,
      kind: 'unresolved_thread',
      title: thread.title,
      status: legacyStatus(thread.status),
      owner_id: null,
      participant_ids: [...thread.participant_ids],
      parent_tracker_id: null,
      prerequisite_tracker_ids: [],
      data: {
        description: thread.description,
        urgency: thread.urgency,
        resolution_event_ids: [...thread.resolution_event_ids],
      },
      source_event_ids: [...thread.source_event_ids],
      source_refs: [],
      created_revision: 0,
      updated_revision: next.revision,
      created_at: now,
      updated_at: now,
    };
  }
  for (const [triggerId, trigger] of Object.entries(next.tracker_triggers)) {
    next.tracker_triggers[triggerId] = normalizeTrackerTrigger(trigger);
  }
  return next;
}

async function migratedBranch(
  branch: CampaignBranchAggregate,
): Promise<{ branch: CampaignBranchAggregate; changed: boolean }> {
  const next = deepClone(branch);
  let changed = next.schema_version !== CAMPAIGN_SCHEMA_VERSION;
  next.schema_version = CAMPAIGN_SCHEMA_VERSION;
  next.event_ids ??= [...(next.processed_event_ids ?? [])];
  next.knowledge_transfer_ids ??= [];
  next.overlay_ids ??= [];
  next.fork_checkpoint_id ??= null;
  const headNeedsMigration =
    next.head.state.schema_version !== CAMPAIGN_SCHEMA_VERSION ||
    !next.head.state.trackers ||
    !next.head.state.tracker_triggers ||
    Object.values(next.head.state.tracker_triggers ?? {}).some((trigger) => !trigger.trigger_version);
  if (headNeedsMigration) {
    const before = deepClone(next.head);
    if (!next.checkpoints.some((value) => value.checkpoint_id === before.checkpoint_id)) {
      next.checkpoints.push(deepClone(before));
    }
    const state = deepClone(before.state);
    state.revision = before.revision + 1;
    const migratedState = migrateLegacyCampaignTrackers(state, before.created_at);
    migratedState.schema_version = CAMPAIGN_SCHEMA_VERSION;
    const stateHash = await sha256(migratedState);
    const after = {
      checkpoint_id: stableId(
        'campaign_checkpoint_migration',
        `${next.branch_id}:${migratedState.revision}:${stateHash}`,
      ),
      campaign_id: next.campaign_id,
      branch_id: next.branch_id,
      revision: migratedState.revision,
      state: migratedState,
      state_hash: stateHash,
      created_at: new Date().toISOString(),
    };
    const migrationId = stableId(
      'campaign_migration',
      `${next.branch_id}:legacy_trackers:${before.state_hash}`,
    );
    next.records.push({
      record_id: stableId('campaign_record_migration', migrationId),
      record_type: 'migration',
      migration_id: migrationId,
      migration_kind: 'legacy_trackers',
      source_schema_version: before.state.schema_version,
      target_schema_version: CAMPAIGN_SCHEMA_VERSION,
      campaign_id: next.campaign_id,
      branch_id: next.branch_id,
      status: 'committed',
      revision_before: before.revision,
      revision_after: after.revision,
      state_hash_before: before.state_hash,
      state_hash_after: after.state_hash,
      checkpoint_before_id: before.checkpoint_id,
      checkpoint_after_id: after.checkpoint_id,
      recorded_at: after.created_at,
    } satisfies CampaignCommitRecord);
    next.head = after;
    next.checkpoints.push(after);
    changed = true;
  }
  return { branch: next, changed };
}

export class CampaignTrackerEngine {
  constructor(readonly storage: CampaignStorageAdapter) {}

  async ensureBranchMigrated(
    campaignId: StableId,
    branchId: StableId,
  ): Promise<CampaignBranchAggregate> {
    const source = await this.storage.loadBranch(branchId);
    if (!source || source.campaign_id !== campaignId) throw new Error('CAMPAIGN_BRANCH_NOT_FOUND');
    const needsMigration =
      source.schema_version !== CAMPAIGN_SCHEMA_VERSION ||
      source.head.state.schema_version !== CAMPAIGN_SCHEMA_VERSION ||
      !source.head.state.trackers ||
      !source.head.state.tracker_triggers ||
      Object.values(source.head.state.tracker_triggers ?? {}).some((trigger) => !trigger.trigger_version);
    const [migration, templates] = await Promise.all([
      needsMigration
        ? migratedBranch(source)
        : Promise.resolve({ branch: source, changed: false }),
      builtInTrackerTemplates(),
    ]);
    const existingTemplates = await this.storage.listTrackerTemplates();
    const missingTemplates = templates.filter(
      (template) => !existingTemplates.some((existing) => existing.template_id === template.template_id),
    );
    if (migration.changed || missingTemplates.length) {
      await this.storage.commit({
        branches: migration.changed ? [migration.branch] : [],
        tracker_templates: missingTemplates,
      });
    }
    return migration.branch;
  }

  async saveTemplate(template: TrackerTemplate): Promise<void> {
    if (template.source === 'built_in') throw new Error('TRACKER_BUILT_IN_TEMPLATE_IMMUTABLE');
    const issues = await validateTrackerTemplate(template);
    if (issues.length) throw new Error(`TRACKER_TEMPLATE_INVALID:${issues.map((value) => value.keyword).join(',')}`);
    await this.storage.commit({ tracker_templates: [deepClone(template)] });
  }

  async prepareProposal(input: {
    campaign_id: StableId;
    branch_id: StableId;
    tracker_id: StableId;
    template_id: StableId;
    source: TrackerProposal['source'];
    trigger_id?: StableId | null;
    trigger_key?: string | null;
    after: CampaignTracker | null;
    patch: TrackerPatchOperation[];
    reason: string;
    source_event_ids?: StableId[];
    source_refs?: TrackerProposal['source_refs'];
    prompt_token_cost?: number;
    trigger_before?: TrackerTrigger | null;
    trigger_after?: TrackerTrigger | null;
  }): Promise<TrackerProposal> {
    const branch = await this.ensureBranchMigrated(input.campaign_id, input.branch_id);
    if (!['canonical', 'draft'].includes(branch.status)) throw new Error('CAMPAIGN_BRANCH_NOT_WRITABLE');
    const before = branch.head.state.trackers[input.tracker_id] ?? null;
    const template = await this.storage.loadTrackerTemplate(input.template_id);
    if (!template) throw new Error('TRACKER_TEMPLATE_NOT_FOUND');
    if (input.after) {
      if (
        input.after.campaign_id !== input.campaign_id ||
        input.after.branch_id !== input.branch_id ||
        input.after.tracker_id !== input.tracker_id
      ) throw new Error('TRACKER_SCOPE_MISMATCH');
      const campaign = await this.storage.loadCampaign(input.campaign_id);
      if (!campaign) throw new Error('CAMPAIGN_NOT_FOUND');
      const participantIds = new Set(Object.keys(campaign.participants));
      participantIds.add('user');
      if (
        (input.after.owner_id && !participantIds.has(input.after.owner_id)) ||
        input.after.participant_ids.some((id) => !participantIds.has(id)) ||
        input.after.parent_tracker_id === input.tracker_id ||
        input.after.prerequisite_tracker_ids.includes(input.tracker_id) ||
        (input.after.parent_tracker_id && !branch.head.state.trackers[input.after.parent_tracker_id]) ||
        input.after.prerequisite_tracker_ids.some((id) => !branch.head.state.trackers[id])
      ) throw new Error('TRACKER_RELATIONSHIP_INVALID');
      let parentId = input.after.parent_tracker_id;
      const visited = new Set<StableId>([input.tracker_id]);
      while (parentId) {
        if (visited.has(parentId)) throw new Error('TRACKER_HIERARCHY_CYCLE');
        visited.add(parentId);
        parentId = branch.head.state.trackers[parentId]?.parent_tracker_id ?? null;
      }
      const issues = validateTrackerInstance(template, input.after);
      if (issues.length) throw new Error(`TRACKER_INSTANCE_INVALID:${issues.map((value) => value.keyword).join(',')}`);
      if (before && input.patch.length) {
        const patched = applyTrackerPatch(before.data, input.patch);
        if (stableStringify(patched) !== stableStringify(input.after.data)) {
          throw new Error('TRACKER_PATCH_AFTER_MISMATCH');
        }
      }
    }
    if (input.trigger_after) {
      const trigger = normalizeTrackerTrigger(input.trigger_after);
      if (
        trigger.tracker_id !== input.tracker_id ||
        !['manual', 'event', 'time'].includes(trigger.kind) ||
        trigger.predicates.length > 32 ||
        (trigger.event_predicates?.length ?? 0) > 32 ||
        trigger.patch.length > 128 ||
        (trigger.kind === 'event' && !trigger.event_type) ||
        (trigger.kind === 'time' && (!trigger.due_at || Number.isNaN(Date.parse(trigger.due_at)))) ||
        trigger.predicates.some((predicate) =>
          !predicate.path.startsWith('/') ||
          !['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains', 'in'].includes(predicate.comparison)
        )
      ) throw new Error('TRACKER_TRIGGER_INVALID');
      const tracker = input.after ?? before;
      if (!tracker) throw new Error('TRACKER_TRIGGER_TRACKER_MISSING');
      const triggeredData = applyTrackerPatch(tracker.data, trigger.patch);
      const triggerIssues = validateTrackerInstance(template, {
        ...deepClone(tracker),
        data: triggeredData,
      });
      if (triggerIssues.length) {
        throw new Error(`TRACKER_TRIGGER_PATCH_INVALID:${triggerIssues.map((value) => value.keyword).join(',')}`);
      }
    }
    const now = new Date().toISOString();
    const seed = await sha256(
      input.trigger_key
        ? {
            branch: input.branch_id,
            tracker: input.tracker_id,
            source: input.source,
            trigger_id: input.trigger_id ?? input.trigger_after?.trigger_id ?? null,
            trigger_key: input.trigger_key,
          }
        : {
            branch: input.branch_id,
            revision: branch.head.revision,
            tracker: input.tracker_id,
            source: input.source,
            after: input.after,
            patch: input.patch,
            trigger_id: input.trigger_id ?? input.trigger_after?.trigger_id ?? null,
            trigger_before: input.trigger_before ?? null,
            trigger_after: input.trigger_after ?? null,
            trigger_key: null,
          },
    );
    const proposal: TrackerProposal = {
      proposal_id: stableId('tracker_proposal', seed),
      campaign_id: input.campaign_id,
      branch_id: input.branch_id,
      base_revision: branch.head.revision,
      tracker_id: input.tracker_id,
      template_id: input.template_id,
      source: input.source,
      trigger_id: input.trigger_id ?? null,
      trigger_key: input.trigger_key ?? null,
      before: before ? deepClone(before) : null,
      after: input.after ? deepClone(input.after) : null,
      trigger_before: input.trigger_before ? deepClone(input.trigger_before) : null,
      trigger_after: input.trigger_after ? normalizeTrackerTrigger(input.trigger_after) : null,
      patch: deepClone(input.patch),
      reason: input.reason.trim().slice(0, 2_000),
      source_event_ids: [...new Set(input.source_event_ids ?? [])],
      source_refs: deepClone(input.source_refs ?? []),
      prompt_token_cost: Math.max(0, Math.round(input.prompt_token_cost ?? 0)),
      warning_codes: [],
      status: 'awaiting_review',
      created_at: now,
      updated_at: now,
    };
    const existing = await this.storage.loadTrackerProposal(proposal.proposal_id);
    if (existing) return existing;
    await this.storage.commit({ tracker_proposals: [proposal] });
    return proposal;
  }

  async rejectProposal(proposalId: StableId): Promise<TrackerProposal> {
    const proposal = await this.storage.loadTrackerProposal(proposalId);
    if (!proposal) throw new Error('TRACKER_PROPOSAL_NOT_FOUND');
    if (proposal.status !== 'awaiting_review') throw new Error('TRACKER_PROPOSAL_NOT_REVIEWABLE');
    const branch = await this.ensureBranchMigrated(proposal.campaign_id, proposal.branch_id);
    if (!['canonical', 'draft'].includes(branch.status)) throw new Error('CAMPAIGN_BRANCH_NOT_WRITABLE');
    const now = new Date().toISOString();
    const rejected = { ...deepClone(proposal), status: 'rejected' as const, updated_at: now };
    const audit: TrackerAuditRecord = {
      audit_id: stableId('tracker_audit_rejected', proposalId),
      proposal_id: proposalId,
      campaign_id: proposal.campaign_id,
      branch_id: proposal.branch_id,
      tracker_id: proposal.tracker_id,
      decision: 'rejected',
      revision_before: branch.head.revision,
      revision_after: null,
      before_hash: proposal.before ? await sha256(proposal.before) : null,
      after_hash: proposal.after ? await sha256(proposal.after) : null,
      reason: proposal.reason,
      details: { source: proposal.source, trigger_id: proposal.trigger_id },
      recorded_at: now,
    };
    await this.storage.commit({ tracker_proposals: [rejected], tracker_audit: [audit] });
    return rejected;
  }

  async applyProposal(proposalId: StableId): Promise<CampaignBranchAggregate> {
    const proposal = await this.storage.loadTrackerProposal(proposalId);
    if (!proposal) throw new Error('TRACKER_PROPOSAL_NOT_FOUND');
    if (proposal.status !== 'awaiting_review') throw new Error('TRACKER_PROPOSAL_NOT_REVIEWABLE');
    const branch = await this.ensureBranchMigrated(proposal.campaign_id, proposal.branch_id);
    if (!['canonical', 'draft'].includes(branch.status)) throw new Error('CAMPAIGN_BRANCH_NOT_WRITABLE');
    const template = await this.storage.loadTrackerTemplate(proposal.template_id);
    if (!template) throw new Error('TRACKER_TEMPLATE_NOT_FOUND');
    if (proposal.after && validateTrackerInstance(template, proposal.after).length > 0) {
      throw new Error('TRACKER_PROPOSAL_AFTER_INVALID');
    }
    if (
      proposal.before &&
      proposal.after &&
      proposal.patch.length > 0 &&
      stableStringify(applyTrackerPatch(proposal.before.data, proposal.patch)) !==
        stableStringify(proposal.after.data)
    ) {
      throw new Error('TRACKER_PATCH_AFTER_MISMATCH');
    }
    const storedBefore = branch.head.state.trackers[proposal.tracker_id] ?? null;
    if (branch.head.revision !== proposal.base_revision) {
      const currentTracker = branch.head.state.trackers[proposal.tracker_id] ?? null;
      const currentTrigger = proposal.trigger_id
        ? branch.head.state.tracker_triggers[proposal.trigger_id]
        : null;
      const safelyRebasable =
        ['event_trigger', 'time_trigger'].includes(proposal.source) &&
        !!currentTrigger &&
        stableStringify(currentTracker) === stableStringify(proposal.before) &&
        currentTrigger?.last_fired_key !== proposal.trigger_key;
      if (!safelyRebasable) {
        const stale = { ...proposal, status: 'stale' as const, updated_at: new Date().toISOString() };
        await this.storage.commit({ tracker_proposals: [stale] });
        throw new Error('TRACKER_PROPOSAL_STALE');
      }
    } else if (stableStringify(storedBefore) !== stableStringify(proposal.before)) {
      throw new Error('TRACKER_PROPOSAL_STATE_MISMATCH');
    }
    const beforeHash = proposal.before ? await sha256(proposal.before) : null;
    const next = deepClone(branch);
    const before = deepClone(next.head);
    const state = deepClone(next.head.state);
    state.trackers ??= {};
    state.tracker_triggers ??= {};
    if (proposal.after) {
      const tracker = deepClone(proposal.after);
      tracker.updated_revision = state.revision + 1;
      tracker.updated_at = new Date().toISOString();
      state.trackers[proposal.tracker_id] = tracker;
    }
    else delete state.trackers[proposal.tracker_id];
    if (proposal.trigger_after) {
      state.tracker_triggers[proposal.trigger_after.trigger_id] = normalizeTrackerTrigger(proposal.trigger_after);
    } else if (proposal.trigger_before) {
      delete state.tracker_triggers[proposal.trigger_before.trigger_id];
    }
    state.revision += 1;
    if (proposal.trigger_id && proposal.trigger_key) {
      const trigger = state.tracker_triggers[proposal.trigger_id];
      if (trigger) {
        trigger.last_fired_key = proposal.trigger_key;
        trigger.fire_count = (trigger.fire_count ?? 0) + 1;
        trigger.last_fired_event_id = proposal.source_event_ids[0] ?? null;
        trigger.last_evaluated_at = new Date().toISOString();
      }
    }
    const stateHash = await sha256(state);
    const now = new Date().toISOString();
    const after = {
      checkpoint_id: stableId('campaign_checkpoint_tracker', `${next.branch_id}:${state.revision}:${stateHash}`),
      campaign_id: next.campaign_id,
      branch_id: next.branch_id,
      revision: state.revision,
      state,
      state_hash: stateHash,
      created_at: now,
    };
    next.head = after;
    next.checkpoints.push(after);
    const applied = { ...deepClone(proposal), status: 'applied' as const, updated_at: now };
    const appliedTracker = state.trackers[proposal.tracker_id] ?? null;
    const afterHash = appliedTracker ? await sha256(appliedTracker) : null;
    const auditId = stableId('tracker_audit', `${proposalId}:${state.revision}`);
    const audit: TrackerAuditRecord = {
      audit_id: auditId,
      proposal_id: proposalId,
      campaign_id: proposal.campaign_id,
      branch_id: proposal.branch_id,
      tracker_id: proposal.tracker_id,
      decision: 'applied',
      revision_before: before.revision,
      revision_after: state.revision,
      before_hash: beforeHash,
      after_hash: afterHash,
      reason: proposal.reason,
      details: { source: proposal.source, trigger_id: proposal.trigger_id },
      recorded_at: now,
    };
    next.records.push({
      record_id: stableId('campaign_record_tracker', `${proposalId}:${state.revision}`),
      record_type: 'tracker_apply',
      tracker_proposal_id: proposalId,
      tracker_audit_id: auditId,
      tracker_id: proposal.tracker_id,
      tracker_template_id: proposal.template_id,
      campaign_id: next.campaign_id,
      branch_id: next.branch_id,
      status: 'committed',
      revision_before: before.revision,
      revision_after: after.revision,
      state_hash_before: before.state_hash,
      state_hash_after: after.state_hash,
      checkpoint_before_id: before.checkpoint_id,
      checkpoint_after_id: after.checkpoint_id,
      recorded_at: now,
    } satisfies CampaignCommitRecord);
    await this.storage.commit({ branches: [next], tracker_proposals: [applied], tracker_audit: [audit] });
    return next;
  }

  async proposalsForEvent(event: ObservedEvent): Promise<TrackerProposal[]> {
    if (!event.scope.campaign_id || !event.scope.branch_id) return [];
    const branch = await this.ensureBranchMigrated(event.scope.campaign_id, event.scope.branch_id);
    if (!['canonical', 'draft'].includes(branch.status)) return [];
    const results: TrackerProposal[] = [];
    for (const trigger of Object.values(branch.head.state.tracker_triggers)) {
      if (trigger.kind !== 'event') continue;
      const tracker = branch.head.state.trackers[trigger.tracker_id];
      if (!tracker) continue;
      const currentIndex = branch.event_ids.indexOf(event.event_id);
      const lastIndex = trigger.last_fired_event_id
        ? branch.event_ids.indexOf(trigger.last_fired_event_id)
        : -1;
      const evaluation = await evaluateTrackerTrigger(trigger, tracker, {
        event,
        events_since_last_fire:
          currentIndex >= 0 && lastIndex >= 0
            ? Math.max(0, currentIndex - lastIndex)
            : Number.POSITIVE_INFINITY,
      });
      if (!evaluation.matched || !evaluation.trigger_key) continue;
      const after = deepClone(tracker);
      after.data = applyTrackerPatch(after.data, trigger.patch);
      after.updated_revision = branch.head.revision + 1;
      after.updated_at = new Date().toISOString();
      results.push(await this.prepareProposal({
        campaign_id: event.scope.campaign_id,
        branch_id: event.scope.branch_id,
        tracker_id: tracker.tracker_id,
        template_id: tracker.template_id,
        source: 'event_trigger',
        trigger_id: trigger.trigger_id,
        trigger_key: evaluation.trigger_key,
        after,
        patch: trigger.patch,
        reason: `Event trigger ${trigger.trigger_id}`,
        source_event_ids: [event.event_id],
        source_refs: event.source_refs,
      }));
    }
    return results;
  }

  async proposalsForDueTime(
    campaignId: StableId,
    branchId: StableId,
    nowInput = new Date().toISOString(),
  ): Promise<TrackerProposal[]> {
    const branch = await this.ensureBranchMigrated(campaignId, branchId);
    if (!['canonical', 'draft'].includes(branch.status)) return [];
    const results: TrackerProposal[] = [];
    for (const trigger of Object.values(branch.head.state.tracker_triggers)) {
      if (trigger.kind !== 'time') continue;
      const tracker = branch.head.state.trackers[trigger.tracker_id];
      if (!tracker) continue;
      const evaluation = await evaluateTrackerTrigger(trigger, tracker, { now: nowInput });
      if (!evaluation.matched || !evaluation.trigger_key) continue;
      const after = deepClone(tracker);
      after.data = applyTrackerPatch(after.data, trigger.patch);
      after.updated_revision = branch.head.revision + 1;
      after.updated_at = nowInput;
      results.push(await this.prepareProposal({
        campaign_id: campaignId,
        branch_id: branchId,
        tracker_id: tracker.tracker_id,
        template_id: tracker.template_id,
        source: 'time_trigger',
        trigger_id: trigger.trigger_id,
        trigger_key: evaluation.trigger_key,
        after,
        patch: trigger.patch,
        reason: `Manual time check for ${trigger.trigger_id}`,
      }));
    }
    return results;
  }
}
