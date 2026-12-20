import { mcpExecute } from '../execute';
import { coalesceDuplicatePlanGetInBatch } from '../../protocol/mcpBatchPlanGetCoalesce';

describe('MCP batch step handoff', () => {
  it('only coalesces adjacent anonymous plan reads with identical full params', () => {
    const { batch, dropped } = coalesceDuplicatePlanGetInBatch({
      steps: [
        {
          action: 'agents.plan_get',
          params: { project_id: 7, node_id: 'root', max_depth: 1 },
        },
        {
          action: 'agents.plan_get',
          params: { project_id: 7, node_id: 'root', max_depth: 1 },
        },
        {
          action: 'agents.plan_get',
          params: { project_id: 7, node_id: 'root', max_depth: 3 },
        },
        {
          id: 'plan-a',
          action: 'agents.plan_get',
          params: { project_id: 7, node_id: 'root', max_depth: 3 },
        },
        {
          id: 'plan-b',
          action: 'agents.plan_get',
          params: { project_id: 7, node_id: 'root', max_depth: 3 },
        },
      ],
    });

    expect(dropped).toBe(1);
    expect(batch.steps.map((step) => step.id ?? step.params?.max_depth)).toEqual([
      1,
      3,
      'plan-a',
      'plan-b',
    ]);
  });

  it('keeps anonymous row IDs stable when later steps reference their original positions', () => {
    const duplicateRows = [
      {
        action: 'agents.plan_get',
        params: { project_id: 7, node_id: 'root', max_depth: 1 },
      },
      {
        action: 'agents.plan_get',
        params: { project_id: 7, node_id: 'root', max_depth: 1 },
      },
    ];
    const laterStepMetadata = [
      { dependsOn: ['step_1'] },
      { condition: { exists: { from: 'step_1.result.revision' } } },
      { params: { revision: { from: 'step_1.result.revision' } } },
    ];

    for (const metadata of laterStepMetadata) {
      const batch = {
        steps: [
          ...duplicateRows,
          { action: 'agents.plan_patch', ...metadata },
        ],
      };
      const result = coalesceDuplicatePlanGetInBatch(batch);

      expect(result.dropped).toBe(0);
      expect(result.batch).toBe(batch);
    }
  });

  it('leaves non-JSON cyclic inputs alone without recursing forever', () => {
    const cyclicParams: Record<string, unknown> = { project_id: 7 };
    cyclicParams.self = cyclicParams;
    const batch = {
      steps: [
        { action: 'agents.plan_get', params: cyclicParams },
        { action: 'agents.plan_get', params: cyclicParams },
      ],
    };

    const result = coalesceDuplicatePlanGetInBatch(batch);

    expect(result.dropped).toBe(0);
    expect(result.batch).toBe(batch);
  });

  it('preserves IDs, read projection params, dependencies, conditions and refs on the wire', async () => {
    const steps = [
      {
        id: 'plan-shallow',
        action: 'agents.plan_get',
        params: { project_id: 7, node_id: 'root', max_depth: 1 },
      },
      {
        id: 'plan-deep',
        action: 'agents.plan_get',
        params: {
          project_id: 7,
          node_id: 'root',
          max_depth: 3,
          include_execution_eligibility: true,
        },
      },
      {
        action: 'agents.plan_get',
        params: { project_id: 7, node_id: 'root', max_depth: 3 },
      },
      {
        action: 'agents.plan_get',
        params: { project_id: 7, node_id: 'root', max_depth: 3 },
      },
      {
        id: 'patch',
        action: 'agents.plan_patch',
        dependsOn: ['plan-deep'],
        condition: { exists: { from: 'plan-deep.result.data.revision' } },
        params: {
          if_match_revision: { from: 'plan-deep.result.data.revision' },
        },
      },
    ];
    const originalFetch = globalThis.fetch;
    let requestBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ result: { results: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      await mcpExecute(steps, {
        mcpUrl: 'https://agentstack.tech/mcp',
        token: 'tok',
        projectId: 7,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    const rpcParams = requestBody?.params as
      | { arguments?: { steps?: Array<Record<string, unknown>> } }
      | undefined;
    const wireSteps = rpcParams?.arguments?.steps ?? [];
    expect(wireSteps.map((step) => step.id)).toEqual([
      'plan-shallow',
      'plan-deep',
      'step_2',
      'step_3',
      'patch',
    ]);
    expect((wireSteps[0]?.params as Record<string, unknown>)?.max_depth).toBe(1);
    expect((wireSteps[1]?.params as Record<string, unknown>)?.max_depth).toBe(3);
    expect(wireSteps[4]?.dependsOn).toEqual(['plan-deep']);
    expect(wireSteps[4]?.if).toEqual(steps[4]?.condition);
    expect(wireSteps[4]).not.toHaveProperty('condition');
    expect(
      (wireSteps[4]?.params as Record<string, { from?: string }>)?.if_match_revision?.from,
    ).toBe('plan-deep.result.data.revision');
  });
});
