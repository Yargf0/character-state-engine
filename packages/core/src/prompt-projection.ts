import type { MemoryEntry } from '@character-state-engine/contracts';
import type { PromptBlock } from './prompt-packer.js';

export interface PromptProjectionRow {
  kind: 'field' | 'bullet' | 'instruction';
  labelKey: string | null;
  value: string;
  minimum: boolean;
}

export interface PromptProjectionBlock {
  id: string;
  titleKey: string;
  priority: number;
  mandatory: boolean;
  softTokenLimit: number;
  rows: PromptProjectionRow[];
}

export interface CharacterPromptProjection {
  blocks: PromptProjectionBlock[];
  memories: MemoryEntry[];
}

function rowFrom(line: string, minimum: boolean): PromptProjectionRow {
  if (line.startsWith('- ')) {
    return { kind: 'bullet', labelKey: null, value: line.slice(2), minimum };
  }
  const field = line.match(/^([^:=]{1,80})(:|=)\s*(.*)$/u);
  if (field) {
    return {
      kind: 'field',
      labelKey: field[1]!.trim().toLocaleLowerCase().replaceAll(' ', '_'),
      value: field[3]!,
      minimum,
    };
  }
  return { kind: 'instruction', labelKey: null, value: line, minimum };
}

export function projectPromptBlocks(blocks: PromptBlock[]): PromptProjectionBlock[] {
  return blocks.map((block) => {
    const lines = block.text.split('\n');
    const minimumLines = new Set(block.minimumText.split('\n').slice(1));
    return {
      id: block.id,
      titleKey: block.id,
      priority: block.priority,
      mandatory: block.mandatory,
      softTokenLimit: block.softTokenLimit,
      rows: lines.slice(1).map((line) => rowFrom(line, minimumLines.has(line))),
    };
  });
}
