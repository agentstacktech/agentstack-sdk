/**
 * Read-only federated guidance catalog (W0).
 *
 * ADR: docs/adr/GUIDANCE_SUBSTRATE_UNIFICATION.md
 * Views keep their own UX. This index does not write sessions or compile paths.
 */

export const GUIDANCE_CATALOG_INDEX_SCHEMA = 'guidance-catalog-index.v0' as const;

export type GuidanceCatalogSource = 'playbook' | 'recipe' | 'journey' | 'micropath';

export interface GuidanceCatalogRow {
  definitionId: string;
  source: GuidanceCatalogSource;
  title?: string;
}

export interface GuidanceCatalogIndex {
  schema: typeof GUIDANCE_CATALOG_INDEX_SCHEMA;
  readOnly: true;
  rows: readonly GuidanceCatalogRow[];
}

export function buildGuidanceCatalogIndex(
  rows: readonly GuidanceCatalogRow[],
): GuidanceCatalogIndex {
  const seen = new Set<string>();
  const out: GuidanceCatalogRow[] = [];
  for (const row of rows) {
    const definitionId = String(row.definitionId || '').trim();
    if (!definitionId) continue;
    const key = `${row.source}:${definitionId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    out.push({
      definitionId,
      source: row.source,
      ...(title ? { title } : {}),
    });
  }
  return {
    schema: GUIDANCE_CATALOG_INDEX_SCHEMA,
    readOnly: true,
    rows: out,
  };
}
