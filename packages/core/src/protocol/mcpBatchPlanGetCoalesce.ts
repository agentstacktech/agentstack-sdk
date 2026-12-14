/**
 * Client-side dedupe for repeated agents.plan_get in one execute batch (W2.6 / log 094533).
 * Server coalesces too; avoids shipping duplicate plan_get steps from SDK batches.
 */

export type McpBatchStep = {
  action: string;
  params?: Record<string, unknown>;
  id?: string;
  dependsOn?: string[];
};

export type McpBatchPayload = {
  context?: { project_id?: number };
  steps: McpBatchStep[];
  options?: Record<string, unknown>;
};

function planGetFingerprint(params: Record<string, unknown> | undefined): string {
  if (!params || typeof params !== 'object') return '';
  return JSON.stringify({
    project_id: params.project_id ?? '',
    detail: params.detail ?? 'compact',
    home: params.home ?? 'project',
    env_uuid: params.env_uuid ?? params.generation_env_uuid ?? '',
    node_id: params.node_id ?? '',
    page_id: params.page_id ?? '',
    limit: params.limit ?? '',
    projection: params.projection ?? '',
    public_summary: params.public_summary ?? false,
  });
}

export function coalesceDuplicatePlanGetInBatch(batch: McpBatchPayload): {
  batch: McpBatchPayload;
  dropped: number;
} {
  const steps = batch?.steps;
  if (!Array.isArray(steps) || steps.length < 2) {
    return { batch, dropped: 0 };
  }

  const keepIndex = new Map<string, number>();
  const dropIndices = new Set<number>();
  const idMap = new Map<string, string>();

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step?.action !== 'agents.plan_get') continue;
    const fp = planGetFingerprint(step.params);
    if (!fp) continue;
    const prev = keepIndex.get(fp);
    if (prev !== undefined) {
      dropIndices.add(i);
      if (step.id && steps[prev]?.id) {
        idMap.set(String(step.id), String(steps[prev].id));
      }
      continue;
    }
    keepIndex.set(fp, i);
  }

  if (dropIndices.size === 0) return { batch, dropped: 0 };

  const nextSteps = steps
    .filter((_, i) => !dropIndices.has(i))
    .map((step) => {
      if (!Array.isArray(step.dependsOn) || !step.dependsOn.length) return step;
      return {
        ...step,
        dependsOn: step.dependsOn.map((id) => idMap.get(String(id)) || id),
      };
    });
  return {
    batch: { ...batch, steps: nextSteps },
    dropped: dropIndices.size,
  };
}