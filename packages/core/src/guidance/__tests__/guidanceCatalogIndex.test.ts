import { buildGuidanceCatalogIndex } from '../catalog/guidanceCatalogIndex';

describe('buildGuidanceCatalogIndex', () => {
  it('dedupes by source and id and stays read-only', () => {
    const index = buildGuidanceCatalogIndex([
      { definitionId: 'host-static-site', source: 'playbook', title: 'Host' },
      { definitionId: ' host-static-site ', source: 'playbook', title: 'dup' },
      { definitionId: 'host-static-site', source: 'recipe', title: 'Recipe' },
      { definitionId: '  ', source: 'journey' },
    ]);
    expect(index.readOnly).toBe(true);
    expect(index.schema).toBe('guidance-catalog-index.v0');
    expect(index.rows).toEqual([
      { definitionId: 'host-static-site', source: 'playbook', title: 'Host' },
      { definitionId: 'host-static-site', source: 'recipe', title: 'Recipe' },
    ]);
  });
});
