/**
 * MCP batch step unwrap — parity with hosted-sdk-cdn hostedWireCore (G6b).
 * Gene: repo.platform.sdk.cdn.gen1 · core.mcp.self_description.gen1
 */
import { normalizeMcpToolEnvelope } from '../agents/planGraph';

export type McpStepLike = {
  ok?: boolean;
  status?: string;
  result?: unknown;
  data?: unknown;
  error?: string | null;
  capability_result?: {
    ok?: boolean;
    data?: unknown;
    error?: { message?: string; code?: string } | string;
  };
};

export type McpBatchPayloadLike = {
  steps?: McpStepLike[];
  results?: McpStepLike[];
};

/** Parity with shared/mcp/wire_hoist_keys.MCP_STACKSCRIPT_MP_HOIST_KEYS (hosted MP wire). */
export const MCP_STACKSCRIPT_MP_HOIST_KEYS = [
  'timings',
  'dna_persisted',
  'runtime_neural_staged',
  'neural_pending_paths',
  'failure_phase',
  'write_set_applied',
  'idempotent_replay',
] as const;

function mcpPayloadReportsFailure(payload: unknown): boolean {
  const row =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  if (!row) return false;
  if (row.ok === false || row.success === false) return true;
  const code = row.error_code;
  if (typeof code === 'string' && code.trim()) return true;
  if (row.error != null && row.error !== '') return true;
  const inner = row.data;
  if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
    return mcpPayloadReportsFailure(inner);
  }
  return false;
}

/** True when a batch step envelope reports failure (CDN wire parity). */
export function mcpStepFailed(step: McpStepLike | undefined): boolean {
  if (!step) return true;
  const status = typeof step.status === 'string' ? step.status : '';
  if (status === 'error' || status === 'skipped') return true;
  if (step.ok === false) return true;
  if ((step as { success?: boolean }).success === false) return true;
  if (step.error) return true;
  const stepCode = (step as { error_code?: string }).error_code;
  if (typeof stepCode === 'string' && stepCode.trim()) return true;
  if ((step as { isError?: boolean }).isError === true) return true;
  const cap = step.capability_result;
  if (cap && typeof cap === 'object' && cap.ok === false) return true;
  if (mcpPayloadReportsFailure(step.result)) return true;
  if (mcpPayloadReportsFailure(step.data)) return true;
  return false;
}

export function firstMcpBatchStep(
  payload: McpBatchPayloadLike | undefined,
): McpStepLike | undefined {
  if (!payload) return undefined;
  const steps = payload.steps ?? payload.results;
  return Array.isArray(steps) && steps.length ? steps[0] : undefined;
}

/** All steps from batch envelope (`steps` or `results`). */
export function listMcpBatchSteps(raw: unknown): McpStepLike[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const row = raw as Record<string, unknown>;
  const { data: normalized } = normalizeMcpToolEnvelope(raw);
  const inner =
    row.data && typeof row.data === 'object' && !Array.isArray(row.data)
      ? (row.data as Record<string, unknown>)
      : {};
  const stepsRaw =
    row.steps ?? inner.steps ?? normalized.steps ?? row.results ?? inner.results;
  if (!Array.isArray(stepsRaw)) return [];
  return stepsRaw.filter(
    (s): s is McpStepLike => Boolean(s) && typeof s === 'object',
  );
}

/** Find batch step by `id` (hosted multi-step CAS: preview → commit). */
export function mcpBatchStepById(
  raw: unknown,
  stepId: string,
): McpStepLike | undefined {
  const want = String(stepId || '').trim();
  if (!want) return undefined;
  for (const step of listMcpBatchSteps(raw)) {
    const row = step as McpStepLike & { id?: string };
    if (String(row.id ?? '') === want) return step;
  }
  return undefined;
}

function unwrapMcpPayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
    return obj.data as Record<string, unknown>;
  }
  return obj;
}

export function mcpStepData(step: McpStepLike | undefined): Record<string, unknown> {
  if (!step) return {};
  const row = step as Record<string, unknown>;
  let out = unwrapMcpPayload(step.result ?? step.data);
  if (Object.keys(out).length === 0) {
    const cap = step.capability_result;
    if (cap && typeof cap === 'object') out = unwrapMcpPayload(cap.data);
  }
  for (const key of MCP_STACKSCRIPT_MP_HOIST_KEYS) {
    if (key in row && row[key] !== undefined && !(key in out)) {
      out[key] = row[key];
    }
  }
  return out;
}

/** Build one MCP batch step — ``project_id`` required for hosted ingress guard. */
export function mcpBatchStep(
  action: string,
  params: Record<string, unknown>,
  projectId: number,
  id = 'step_0',
): { id: string; action: string; params: Record<string, unknown> } {
  return {
    id,
    action,
    params: { project_id: projectId, ...params },
  };
}

/** Unwrap one step payload by id; falls back to first step when id omitted. */
export function unwrapMcpBatchStepData(
  raw: unknown,
  stepId?: string,
): Record<string, unknown> {
  const step = stepId
    ? mcpBatchStepById(raw, stepId)
    : firstMcpBatchStep({ steps: listMcpBatchSteps(raw) });
  const { data: normalized } = normalizeMcpToolEnvelope(raw);
  const fromStep = mcpStepData(step);
  if (Object.keys(fromStep).length > 0) {
    return { ...normalized, ...fromStep };
  }
  return normalized;
}

/** Unwrap MCP batch execute to the first step payload (operator + hosted). */
export function unwrapFirstMcpBatchStepData(raw: unknown): Record<string, unknown> {
  const row = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const { data: normalized } = normalizeMcpToolEnvelope(raw);
  const stepsRaw = row.steps ?? normalized.steps;
  const step = firstMcpBatchStep({
    steps: Array.isArray(stepsRaw) ? (stepsRaw as McpStepLike[]) : undefined,
  });
  const fromStep = mcpStepData(step);
  if (Object.keys(fromStep).length > 0) {
    return { ...normalized, ...fromStep };
  }
  return normalized;
}
