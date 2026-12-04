jest.mock('../../src/utils/DiagnosticLogger', () => ({
  diagnosticLogger: { log: jest.fn() },
}));

import { AgentDNA } from '../../src/modules/AgentDNA';
import type { HTTPClient } from '../../src/client/http-client';

describe('AgentDNA.query', () => {
  it('delegates to list with match/limit/offset params', async () => {
    const get = jest.fn().mockResolvedValue({
      data: { items: [], total: 0 },
    });
    const http = { get } as unknown as HTTPClient;
    const dna = new AgentDNA(http);

    await dna.query('data_projects_user', {
      match: { project_id: 1 },
      limit: 10,
      offset: 5,
    });

    expect(get).toHaveBeenCalledWith(
      '/dna/data_projects_user?project_id=1&limit=10&offset=5'
    );
  });
});