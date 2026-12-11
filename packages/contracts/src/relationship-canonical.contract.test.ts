import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

describe('Relationship V2 canonical source contract', () => {
  it('keeps removed relationship layers out of production source', () => {
    const workspacePackages = resolve(import.meta.dirname, '../..');
    const forbidden = [
      `RelationshipState${'V2'}`,
      `Relationship${'Values'}`,
      `relationship_${'v2'}`,
      `compatibility_${'stage'}`,
      `stage_since_${'revision'}`,
      `projectLegacy${'Relationship'}`,
      `migrateLegacy${'Relationship'}`,
      'relationship.values',
      'relationship.tiers',
    ];
    const violations = sourceFiles(workspacePackages).flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return forbidden
        .filter((token) => text.includes(token))
        .map((token) => `${file}: ${token}`);
    });
    expect(violations).toEqual([]);
  });
});
