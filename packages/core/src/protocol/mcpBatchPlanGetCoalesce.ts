/**
 * Conservative coalescing helper for anonymous adjacent agents.plan_get rows.
 * Named rows remain distinct so step IDs, receipts, dependencies, and references survive.
 *
 * @deprecated Prefer server ingress (`optimize_batch_ingress_steps` in batch_envelope.py).
 * Client-side coalesce duplicates server behavior and can hide batch step identity bugs in tests.
 */

export type McpBatchStep = {
  action: string;
  params?: Record<string, unknown>;
  id?: string;
  dependsOn?: string[];
  depends_on?: string[];
  condition?: unknown;
  if?: unknown;
};

export type McpBatchPayload = {
  context?: { project_id?: number };
  steps: McpBatchStep[];
  options?: Record<string, unknown>;
};

function containsStepReference(
  value: unknown,
  seen = new Set<object>(),
): boolean {
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => containsStepReference(item, seen));
  }
  const record = value as Record<string, unknown>;
  if (typeof record.from === 'string' && record.from.trim()) return true;
  return Object.values(record).some((item) => containsStepReference(item, seen));
}

function planGetFingerprint(params: Record<string, unknown> | undefined): string | null {
  try {
    // Full params are part of read identity. A missing field may select a different
    // projection (max_depth, archive paging, filters, expand panels, etc.).
    return JSON.stringify(params ?? {});
  } catch {
    // Non-JSON payloads are not candidates for coalescing.
    return null;
  }
}

export function coalesceDuplicatePlanGetInBatch(batch: McpBatchPayload): {
  batch: McpBatchPayload;
  dropped: number;
} {
  const steps = batch?.steps;
  if (!Array.isArray(steps) || steps.length < 2) {
    return { batch, dropped: 0 };
  }
  // Dropping a row renumbers implicit step_N IDs. Keep the full batch whenever
  // any dependency, condition, or {from: "stepId.path"} reference could bind to
  // a particular row, even when the plan_get rows themselves are anonymous.
  if (
    steps.some(
      (step) =>
        step?.dependsOn !== undefined ||
        step?.depends_on !== undefined ||
        step?.condition !== undefined ||
        step?.if !== undefined ||
        containsStepReference(step?.params),
    ) ||
    containsStepReference(batch.context) ||
    containsStepReference(batch.options)
  ) {
    return { batch, dropped: 0 };
  }

  const nextSteps: McpBatchStep[] = [];
  let previousAnonymousFingerprint: string | null = null;
  let dropped = 0;

  for (const step of steps) {
    if (step?.action !== 'agents.plan_get') {
      nextSteps.push(step);
      previousAnonymousFingerprint = null;
      continue;
    }

    // Named rows are logical steps: callers can read each result, depend on its ID,
    // or use it as a {from: "stepId.path"} source. Keep every such ID intact.
    const hasExplicitId = step.id !== undefined;
    const hasDependencyMetadata =
      step.dependsOn !== undefined || step.depends_on !== undefined;
    const hasCondition = step.condition !== undefined || step.if !== undefined;
    if (hasExplicitId || hasDependencyMetadata || hasCondition) {
      nextSteps.push(step);
      previousAnonymousFingerprint = null;
      continue;
    }

    const fingerprint = planGetFingerprint(step.params);
    if (fingerprint !== null && fingerprint === previousAnonymousFingerprint) {
      dropped += 1;
      continue;
    }
    nextSteps.push(step);
    previousAnonymousFingerprint = fingerprint;
  }

  if (dropped === 0) return { batch, dropped: 0 };
  return {
    batch: { ...batch, steps: nextSteps },
    dropped,
  };
}
