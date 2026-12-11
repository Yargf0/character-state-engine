import {
  KNOWLEDGE_INTEROP_VERSION,
  type AcceptedKnowledgeLayer,
  type NarrativeArc,
} from '@character-state-engine/contracts';
import { stableId } from './utils.js';

export function createNarrativeArc(
  layer: AcceptedKnowledgeLayer,
  input: Pick<NarrativeArc, 'title' | 'note' | 'status' | 'source_entry_ids'>,
  now = new Date().toISOString(),
): AcceptedKnowledgeLayer {
  if (!input.title.trim() || !input.note.trim()) throw new Error('NARRATIVE_ARC_CONTENT_REQUIRED');
  const arc: NarrativeArc = {
    ...input,
    title: input.title.trim(), note: input.note.trim(),
    arc_id: stableId('narrative_arc', `${input.title}:${now}`),
    author_confirmed: true, created_at: now, updated_at: now,
  };
  return {
    layer_version: KNOWLEDGE_INTEROP_VERSION,
    entries: layer.entries,
    arcs: [...layer.arcs, arc],
    audit: [...layer.audit, {
      audit_id: stableId('knowledge_audit', `${arc.arc_id}:${now}`),
      action: 'arc_created', batch_id: null, entry_ids: input.source_entry_ids,
      timestamp: now, details: { arc_id: arc.arc_id },
    }],
  };
}
