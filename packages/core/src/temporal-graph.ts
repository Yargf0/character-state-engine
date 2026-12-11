import {
  TEMPORAL_GRAPH_VERSION,
  type EngineAggregate,
  type RelationshipEvidenceEvent,
  type StableId,
  type TemporalGraphBenchmarkResult,
  type TemporalGraphEdge,
  type TemporalGraphNode,
  type TemporalGraphQuery,
  type TemporalGraphReadModel,
  type TemporalGraphResult,
  type TemporalGraphScope,
} from '@character-state-engine/contracts';
import { sha256, stableId } from './utils.js';

export interface TemporalGraphBuildInput {
  aggregate: EngineAggregate;
  relationshipEvidence?: readonly RelationshipEvidenceEvent[];
  campaignId?: StableId | null;
  branchId?: StableId | null;
}

const scopeKey = (scope: TemporalGraphScope): string =>
  `${[...scope.actor_ids].sort().join(',')}|${scope.campaign_id ?? ''}|${scope.branch_id ?? ''}`;

function node(
  nodeId: StableId,
  kind: TemporalGraphNode['kind'],
  label: string,
  scope: TemporalGraphScope,
  provenanceId: StableId,
): TemporalGraphNode {
  return { node_id: nodeId, kind, label, scope, provenance_ids: [provenanceId] };
}

function edge(
  from: StableId,
  to: StableId,
  relation: string,
  revision: number,
  scope: TemporalGraphScope,
  provenanceId: StableId,
): TemporalGraphEdge {
  return {
    edge_id: stableId('tg_edge', `${from}:${relation}:${to}:${revision}:${scopeKey(scope)}`),
    from_node_id: from, to_node_id: to, relation,
    valid_from_revision: revision, valid_to_revision: null,
    scope, provenance_ids: [provenanceId],
  };
}

function operationEntityIds(value: unknown): StableId[] {
  if (!value || typeof value !== 'object') return [];
  const ids: string[] = [];
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if ((key.endsWith('_id') || key.endsWith('_ids')) && typeof child === 'string') ids.push(child);
    else if ((key.endsWith('_ids') || key === 'participants' || key === 'witnesses') && Array.isArray(child)) {
      ids.push(...child.filter((item): item is string => typeof item === 'string'));
    }
  }
  return [...new Set(ids)];
}

/** Builds a disposable, deterministic read-model exclusively from accepted records/evidence. */
export async function buildTemporalGraph(input: TemporalGraphBuildInput): Promise<TemporalGraphReadModel> {
  const { aggregate } = input;
  const actorId = aggregate.character_core.character_id;
  const baseScope: TemporalGraphScope = {
    actor_ids: [actorId], campaign_id: input.campaignId ?? null, branch_id: input.branchId ?? null,
  };
  const nodes = new Map<StableId, TemporalGraphNode>();
  const edges = new Map<StableId, TemporalGraphEdge>();
  const entitiesByEvent = new Map<StableId, Set<StableId>>();
  const putNode = (value: TemporalGraphNode) => {
    const previous = nodes.get(value.node_id);
    if (!previous) nodes.set(value.node_id, value);
    else previous.provenance_ids = [...new Set([...previous.provenance_ids, ...value.provenance_ids])].sort();
  };
  const putEdge = (value: TemporalGraphEdge) => {
    const previous = edges.get(value.edge_id);
    if (!previous) edges.set(value.edge_id, value);
    else previous.provenance_ids = [...new Set([...previous.provenance_ids, ...value.provenance_ids])].sort();
  };

  putNode(node(actorId, 'actor', String(aggregate.character_core.identity.name ?? actorId), baseScope, actorId));
  for (const record of [...aggregate.records].filter((item) => item.status === 'committed').sort((a, b) => a.revision_after - b.revision_after || a.record_id.localeCompare(b.record_id))) {
    const revisionId = stableId('revision', `${aggregate.instance_id}:${record.revision_after}`);
    putNode(node(revisionId, 'revision', `Revision ${record.revision_after}`, baseScope, record.record_id));
    const eventIds = record.event_ids?.length ? record.event_ids : [record.event_id];
    for (const eventId of eventIds) {
      putNode(node(eventId, 'event', record.event_type, baseScope, record.record_id));
      putEdge(edge(actorId, eventId, 'experienced', record.revision_after, baseScope, record.record_id));
      putEdge(edge(eventId, revisionId, 'produced', record.revision_after, baseScope, record.record_id));
      for (const operation of record.operations) {
        for (const entityId of operationEntityIds(operation.payload)) {
          if ([actorId, eventId].includes(entityId)) continue;
          putNode(node(entityId, 'entity', entityId, baseScope, record.record_id));
          putEdge(edge(eventId, entityId, operation.op, record.revision_after, baseScope, record.record_id));
          const eventEntities = entitiesByEvent.get(eventId) ?? new Set<StableId>();
          eventEntities.add(entityId);
          entitiesByEvent.set(eventId, eventEntities);
        }
      }
    }
  }
  for (const memory of Object.values(aggregate.head.memories)
    .sort((left, right) => left.memory_id.localeCompare(right.memory_id))) {
    const knownActorIds = Object.entries(memory.knowledge_scope)
      .filter(([, knowledge]) => knowledge !== 'unknown')
      .map(([knownActorId]) => knownActorId)
      .sort();
    // An empty actor scope is globally visible to scopeVisible(). Memories with
    // no explicit knower must therefore stay out of the graph entirely.
    if (knownActorIds.length === 0) continue;
    const memoryScope: TemporalGraphScope = {
      actor_ids: knownActorIds,
      campaign_id: memory.campaign_id ?? baseScope.campaign_id,
      branch_id: memory.branch_id ?? baseScope.branch_id,
    };
    putNode(node(memory.memory_id, 'memory', memory.event, memoryScope, memory.memory_id));
    for (const eventId of memory.source_event_ids) {
      putNode(node(eventId, 'event', eventId, memoryScope, memory.memory_id));
      putEdge(edge(
        eventId,
        memory.memory_id,
        'remembered_as',
        memory.created_revision,
        memoryScope,
        memory.memory_id,
      ));
      for (const entityId of entitiesByEvent.get(eventId) ?? []) {
        putEdge(edge(
          memory.memory_id,
          entityId,
          'memory_context',
          memory.created_revision,
          memoryScope,
          memory.memory_id,
        ));
      }
    }
  }
  for (const evidence of [...(input.relationshipEvidence ?? [])]
    .filter((item) => ['accepted', 'edited'].includes(item.status))
    .sort((a, b) => a.event_id.localeCompare(b.event_id))) {
    const evidenceScope: TemporalGraphScope = { ...baseScope, actor_ids: [evidence.actor_id] };
    putNode(node(evidence.actor_id, 'actor', evidence.actor_id, evidenceScope, evidence.event_id));
    putNode(node(evidence.target_id, 'actor', evidence.target_id, evidenceScope, evidence.event_id));
    putNode(node(evidence.event_id, 'event', evidence.summary, evidenceScope, evidence.event_id));
    putEdge(edge(evidence.actor_id, evidence.event_id, evidence.event_type, evidence.accepted_revision ?? 0, evidenceScope, evidence.event_id));
    putEdge(edge(evidence.event_id, evidence.target_id, 'targets', evidence.accepted_revision ?? 0, evidenceScope, evidence.event_id));
  }

  const sortedNodes = [...nodes.values()].sort((a, b) => a.node_id.localeCompare(b.node_id));
  const sortedEdges = [...edges.values()].sort((a, b) => a.edge_id.localeCompare(b.edge_id));
  const graphHash = await sha256({
    graph_version: TEMPORAL_GRAPH_VERSION,
    source_head_hash: aggregate.head.state_hash,
    nodes: sortedNodes,
    edges: sortedEdges,
  });
  return {
    graph_version: TEMPORAL_GRAPH_VERSION,
    source_head_hash: aggregate.head.state_hash,
    graph_hash: graphHash,
    nodes: sortedNodes,
    edges: sortedEdges,
  };
}

function scopeVisible(edgeScope: TemporalGraphScope, requested: TemporalGraphScope): boolean {
  if (edgeScope.campaign_id !== requested.campaign_id || edgeScope.branch_id !== requested.branch_id) return false;
  if (requested.actor_ids.length === 0) return edgeScope.actor_ids.length === 0;
  return edgeScope.actor_ids.every((id) => requested.actor_ids.includes(id));
}

export function traverseTemporalGraph(
  graph: TemporalGraphReadModel,
  query: TemporalGraphQuery,
): TemporalGraphResult {
  const visibleEdges = graph.edges.filter((item) =>
    scopeVisible(item.scope, query.scope)
    && (query.at_revision === null
      || (item.valid_from_revision <= query.at_revision
        && (item.valid_to_revision === null || item.valid_to_revision >= query.at_revision))),
  );
  const visibleNodeIds = new Set(visibleEdges.flatMap((item) => [item.from_node_id, item.to_node_id]));
  const visited = new Set(query.seed_node_ids.filter((id) => visibleNodeIds.has(id)));
  const selectedEdges = new Set<string>();
  let frontier = [...visited];
  for (let hop = 0; hop < Math.max(0, Math.min(query.max_hops, 5)); hop += 1) {
    const next: string[] = [];
    for (const item of visibleEdges) {
      const adjacent = frontier.includes(item.from_node_id) ? item.to_node_id
        : frontier.includes(item.to_node_id) ? item.from_node_id : null;
      if (!adjacent) continue;
      selectedEdges.add(item.edge_id);
      if (!visited.has(adjacent)) { visited.add(adjacent); next.push(adjacent); }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }
  const provenance = visibleEdges
    .filter((item) => selectedEdges.has(item.edge_id))
    .flatMap((item) => item.provenance_ids);
  return {
    node_ids: [...visited].sort(),
    edge_ids: [...selectedEdges].sort(),
    provenance_ids: [...new Set(provenance)].sort(),
  };
}

export interface TemporalBenchmarkCase {
  baseline_node_ids: readonly StableId[];
  graph_node_ids: readonly StableId[];
  expected_node_ids: readonly StableId[];
}

export function evaluateTemporalGraphGate(cases: readonly TemporalBenchmarkCase[]): TemporalGraphBenchmarkResult {
  const metrics = (key: 'baseline_node_ids' | 'graph_node_ids') => {
    let hits = 0; let expected = 0; let falsePositives = 0;
    for (const item of cases) {
      const truth = new Set(item.expected_node_ids); expected += truth.size;
      for (const id of new Set(item[key])) truth.has(id) ? hits += 1 : falsePositives += 1;
    }
    return { recall: expected === 0 ? 1 : hits / expected, falsePositives };
  };
  const baseline = metrics('baseline_node_ids');
  const graph = metrics('graph_node_ids');
  const gain = graph.recall - baseline.recall;
  return {
    baseline_recall: baseline.recall, graph_recall: graph.recall,
    baseline_false_positives: baseline.falsePositives,
    graph_false_positives: graph.falsePositives,
    gain,
    passed: cases.length >= 3 && gain >= 0.2 && graph.falsePositives <= baseline.falsePositives,
  };
}

/** Graph retrieval is strictly optional; false returns the untouched baseline. */
export function graphAwareRetrievalSignal(
  baselineNodeIds: readonly StableId[],
  graph: TemporalGraphReadModel,
  query: TemporalGraphQuery,
  enabled: boolean,
): StableId[] {
  if (!enabled) return [...baselineNodeIds];
  return [...new Set([...baselineNodeIds, ...traverseTemporalGraph(graph, query).node_ids])];
}
