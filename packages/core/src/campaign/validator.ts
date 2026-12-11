import {
  CAMPAIGN_SCHEMA_VERSION,
  type Campaign,
  type CampaignBranchAggregate,
  type CampaignProposalContext,
  type CampaignScene,
  type CampaignTransaction,
  type CampaignValidationIssue,
  type CampaignValidationReport,
  type SceneHandoffProposal,
  type SourceRef,
  type StableId,
} from '@character-state-engine/contracts';
import {
  applyCampaignTransaction,
  assertCampaignInvariants,
  CampaignRuleError,
} from './reducer.js';
import { deepClone, stableId, stableStringify } from '../utils.js';

const stableIdPattern = /^[a-z][a-z0-9_]{2,63}$/;
const hashPattern = /^[a-f0-9]{64}$/;

const sameRefs = (left: SourceRef[], right: SourceRef[]): boolean =>
  stableStringify(left) === stableStringify(right);

const issue = (
  code: string,
  path: string,
  message: string,
  operationId?: StableId,
): CampaignValidationIssue => ({
  code,
  path,
  message,
  ...(operationId ? { operation_id: operationId } : {}),
});

function validateSourceRefs(refs: SourceRef[]): CampaignValidationIssue[] {
  const issues: CampaignValidationIssue[] = [];
  const keys = new Set<string>();
  refs.forEach((ref, index) => {
    if (
      !stableIdPattern.test(ref.message_id) ||
      !stableIdPattern.test(ref.chat_binding_id)
    ) {
      issues.push(
        issue(
          'CAMPAIGN_SOURCE_REF_ID_INVALID',
          `$.source_refs[${index}]`,
          'Source message and binding IDs must be stable IDs.',
        ),
      );
    }
    if (!hashPattern.test(ref.content_hash)) {
      issues.push(
        issue(
          'CAMPAIGN_SOURCE_REF_HASH_INVALID',
          `$.source_refs[${index}].content_hash`,
          'Source content hash must be lowercase SHA-256.',
        ),
      );
    }
    const key = stableStringify(ref);
    if (keys.has(key)) {
      issues.push(
        issue(
          'CAMPAIGN_SOURCE_REF_DUPLICATE',
          `$.source_refs[${index}]`,
          'Source references must be unique.',
        ),
      );
    }
    keys.add(key);
  });
  return issues;
}

export function validateSceneHandoffProposal(
  proposal: SceneHandoffProposal,
  context: CampaignProposalContext,
  campaign: Campaign,
  branch: CampaignBranchAggregate,
  scene: CampaignScene,
): CampaignValidationReport {
  const issues: CampaignValidationIssue[] = [];
  const events = (proposal.events ?? []).map((event) => ({
    ...event,
    scope: event.scope ?? {
      character_instance_id: null,
      campaign_id: proposal.campaign_id,
      branch_id: proposal.branch_id,
      scene_id: proposal.scene_id,
    },
    witness_ids: event.witness_ids ?? event.participant_ids ?? [],
    absent_character_ids: event.absent_character_ids ?? [],
    secrecy: event.secrecy ?? 'public',
    source_refs: event.source_refs ?? proposal.source_refs,
    created_at: event.created_at ?? new Date().toISOString(),
  }));
  const relationshipImpacts = proposal.relationship_impacts ?? [];
  if (proposal.schema_version !== CAMPAIGN_SCHEMA_VERSION) {
    issues.push(
      issue(
        'CAMPAIGN_SCHEMA_VERSION_UNSUPPORTED',
        '$.schema_version',
        'Unsupported campaign schema version.',
      ),
    );
  }
  const scopeChecks: Array<
    [unknown, unknown, string, string]
  > = [
    [
      proposal.campaign_id,
      context.expected_campaign_id,
      '$.campaign_id',
      'CAMPAIGN_ID_MISMATCH',
    ],
    [
      proposal.branch_id,
      context.expected_branch_id,
      '$.branch_id',
      'CAMPAIGN_BRANCH_MISMATCH',
    ],
    [
      proposal.scene_id,
      context.expected_scene_id,
      '$.scene_id',
      'CAMPAIGN_SCENE_MISMATCH',
    ],
    [
      proposal.base_revision,
      context.expected_base_revision,
      '$.base_revision',
      'CAMPAIGN_REVISION_MISMATCH',
    ],
    [
      proposal.source_hash,
      context.expected_source_hash,
      '$.source_hash',
      'CAMPAIGN_SOURCE_HASH_MISMATCH',
    ],
  ];
  for (const [actual, expected, path, code] of scopeChecks) {
    if (actual !== expected) {
      issues.push(issue(code, path, 'Proposal context does not match.'));
    }
  }
  if (
    campaign.campaign_id !== proposal.campaign_id ||
    branch.campaign_id !== proposal.campaign_id ||
    scene.campaign_id !== proposal.campaign_id ||
    branch.branch_id !== proposal.branch_id ||
    scene.branch_id !== proposal.branch_id
  ) {
    issues.push(
      issue(
        'CAMPAIGN_SCOPE_MISMATCH',
        '$',
        'Campaign, branch, and scene do not share one canonical scope.',
      ),
    );
  }
  if (!['canonical', 'draft'].includes(branch.status)) {
    issues.push(
      issue(
        'CAMPAIGN_BRANCH_NOT_WRITABLE',
        '$.branch_id',
        `Branch status ${branch.status} is read-only.`,
      ),
    );
  }
  if (scene.status !== 'active') {
    issues.push(
      issue(
        'CAMPAIGN_SCENE_NOT_ACTIVE',
        '$.scene_id',
        'Only an active scene can be closed.',
      ),
    );
  }
  if (branch.head.revision !== proposal.base_revision) {
    issues.push(
      issue(
        'CAMPAIGN_STALE_REVISION',
        '$.base_revision',
        'Campaign branch advanced after the handoff was prepared.',
      ),
    );
  }
  if (branch.processed_proposal_ids.includes(proposal.proposal_id)) {
    issues.push(
      issue(
        'CAMPAIGN_PROPOSAL_REPLAY',
        '$.proposal_id',
        'Proposal was already processed.',
      ),
    );
  }
  if (
    !stableIdPattern.test(proposal.proposal_id) ||
    !stableIdPattern.test(proposal.handoff_id)
  ) {
    issues.push(
      issue(
        'CAMPAIGN_PROPOSAL_ID_INVALID',
        '$.proposal_id',
        'Proposal and handoff IDs must be stable IDs.',
      ),
    );
  }
  if (!sameRefs(proposal.source_refs, context.expected_source_refs)) {
    issues.push(
      issue(
        'CAMPAIGN_SOURCE_REFS_MISMATCH',
        '$.source_refs',
        'Proposal source references do not match the compiled scene.',
      ),
    );
  }
  issues.push(...validateSourceRefs(proposal.source_refs));
  if (!hashPattern.test(proposal.source_hash)) {
    issues.push(
      issue(
        'CAMPAIGN_SOURCE_HASH_INVALID',
        '$.source_hash',
        'Scene source hash must be lowercase SHA-256.',
      ),
    );
  }
  if (
    !proposal.scene_summary.trim() ||
    proposal.scene_summary.length > 4_000
  ) {
    issues.push(
      issue(
        'CAMPAIGN_SUMMARY_INVALID',
        '$.scene_summary',
        'Scene summary must contain 1-4000 characters.',
      ),
    );
  }
  if (
    !proposal.next_scene_seed.suggested_title.trim() ||
    !proposal.next_scene_seed.opening_context.trim() ||
    proposal.next_scene_seed.suggested_title.length > 140 ||
    proposal.next_scene_seed.opening_context.length > 4_000
  ) {
    issues.push(
      issue(
        'CAMPAIGN_NEXT_SCENE_SEED_INVALID',
        '$.next_scene_seed',
        'Next scene title and opening context are required and bounded.',
      ),
    );
  }
  const eventIds = new Set<StableId>();
  for (const [index, event] of events.entries()) {
    if (
      !event ||
      typeof event !== 'object' ||
      !event.scope ||
      typeof event.summary !== 'string' ||
      !Array.isArray(event.participant_ids) ||
      !Array.isArray(event.witness_ids) ||
      !Array.isArray(event.absent_character_ids)
    ) {
      issues.push(
        issue(
          'CAMPAIGN_EVENT_INVALID',
          `$.events[${index}]`,
          'Campaign event is structurally incomplete.',
        ),
      );
      continue;
    }
    if (!stableIdPattern.test(event.event_id) || eventIds.has(event.event_id)) {
      issues.push(
        issue(
          'CAMPAIGN_EVENT_ID_INVALID',
          `$.events[${index}].event_id`,
          'Event IDs must be unique stable IDs.',
        ),
      );
    }
    eventIds.add(event.event_id);
    if (branch.processed_event_ids.includes(event.event_id)) {
      issues.push(
        issue(
          'CAMPAIGN_EVENT_REPLAY',
          `$.events[${index}].event_id`,
          'Event ID was already committed.',
        ),
      );
    }
    if (
      !event.summary.trim() ||
      event.summary.length > 2_000 ||
      event.confidence < 0 ||
      event.confidence > 1
    ) {
      issues.push(
        issue(
          'CAMPAIGN_EVENT_INVALID',
          `$.events[${index}]`,
          'Campaign event summary or confidence is invalid.',
        ),
      );
    }
    if (
      event.scope.campaign_id !== proposal.campaign_id ||
      event.scope.branch_id !== proposal.branch_id ||
      event.scope.scene_id !== proposal.scene_id
    ) {
      issues.push(
        issue(
          'CAMPAIGN_EVENT_SCOPE_MISMATCH',
          `$.events[${index}].scope`,
          'Observed event scope must match the handoff.',
        ),
      );
    }
  }
  for (const [index, impact] of relationshipImpacts.entries()) {
    const participant = campaign.participants[impact.character_id];
    if (
      !participant ||
      participant.character_instance_id !== impact.character_instance_id
    ) {
      issues.push(
        issue(
          'CAMPAIGN_RELATIONSHIP_PARTICIPANT_MISMATCH',
          `$.relationship_impacts[${index}]`,
          'Relationship impact must target the bound campaign participant instance.',
        ),
      );
    }
    if (
      !Number.isInteger(impact.base_revision) ||
      impact.base_revision < 0 ||
      impact.applied_revision !== null ||
      impact.applied_overlay_revision !== null ||
      impact.event_ids.some((eventId) => !eventIds.has(eventId))
    ) {
      issues.push(
        issue(
          'CAMPAIGN_RELATIONSHIP_IMPACT_INVALID',
          `$.relationship_impacts[${index}]`,
          'Relationship impact revision and event links must be valid.',
        ),
      );
    }
  }
  const operationIds = new Set<StableId>();
  for (const [index, operation] of proposal.operations.entries()) {
    if (
      !stableIdPattern.test(operation.operation_id) ||
      operationIds.has(operation.operation_id)
    ) {
      issues.push(
        issue(
          'CAMPAIGN_OPERATION_ID_INVALID',
          `$.operations[${index}].operation_id`,
          'Operation IDs must be unique stable IDs.',
          operation.operation_id,
        ),
      );
    }
    operationIds.add(operation.operation_id);
    if (!eventIds.has(operation.source_event_id)) {
      issues.push(
        issue(
          'CAMPAIGN_SOURCE_EVENT_MISSING',
          `$.operations[${index}].source_event_id`,
          'Operation must reference an event in this handoff.',
          operation.operation_id,
        ),
      );
    }
    const outsideEvidence = operation.evidence_source_refs.some(
      (ref) =>
        !proposal.source_refs.some(
          (source) => stableStringify(source) === stableStringify(ref),
        ),
    );
    if (outsideEvidence || operation.evidence_source_refs.length === 0) {
      issues.push(
        issue(
          'CAMPAIGN_OPERATION_EVIDENCE_INVALID',
          `$.operations[${index}].evidence_source_refs`,
          'Operation evidence must reference the compiled scene.',
          operation.operation_id,
        ),
      );
    }
  }
  if (
    events.length > 32 ||
    proposal.operations.length > 64 ||
    proposal.source_refs.length === 0
  ) {
    issues.push(
      issue(
        'CAMPAIGN_PROPOSAL_LIMIT_EXCEEDED',
        '$',
        'Campaign handoff exceeds the Alpha limits.',
      ),
    );
  }
  if (issues.length > 0) {
    return { valid: false, issues };
  }
  const transaction: CampaignTransaction = {
    schema_version: CAMPAIGN_SCHEMA_VERSION,
    transaction_id: stableId('campaign_tx', proposal.proposal_id),
    proposal_id: proposal.proposal_id,
    campaign_id: proposal.campaign_id,
    branch_id: proposal.branch_id,
    scene_id: proposal.scene_id,
    base_revision: proposal.base_revision,
    events: deepClone(events),
    relationship_impacts: deepClone(relationshipImpacts),
    operations: deepClone(proposal.operations),
    source_refs: deepClone(proposal.source_refs),
    source_hash: proposal.source_hash,
    created_at: new Date().toISOString(),
  };
  try {
    const next = applyCampaignTransaction(
      branch.head.state,
      transaction,
      campaign,
    );
    const invariantErrors = assertCampaignInvariants(next, campaign, branch.branch_id);
    if (invariantErrors.length > 0) {
      return {
        valid: false,
        issues: invariantErrors.map((code) =>
          issue(code, '$', 'Campaign invariant failed after dry-run.'),
        ),
      };
    }
  } catch (error) {
    if (error instanceof CampaignRuleError) {
      return {
        valid: false,
        issues: [
          issue(
            error.code,
            error.path,
            error.message,
            error.operationId,
          ),
        ],
      };
    }
    return {
      valid: false,
      issues: [
        issue(
          'CAMPAIGN_DRY_RUN_FAILED',
          '$',
          'Campaign dry-run failed unexpectedly.',
        ),
      ],
    };
  }
  return { valid: true, issues: [], transaction };
}
