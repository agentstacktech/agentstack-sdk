/**
 * Client mirror of `shared/mcp/execute_budget.py` heavy catalog gating.
 * Regenerate: repo `npm run sync:mcp-heavy-actions` (shared snapshot SoT).
 */
import snapshot from './mcpHeavyActions.snapshot.json';

export const MCP_HEAVY_LLM_ACTIONS: ReadonlySet<string> = new Set(snapshot.actions);

export const MCP_HEAVY_LLM_PREFIXES: readonly string[] = snapshot.prefixes;

export const MCP_CPU_HEAVY_ACTIONS: ReadonlySet<string> = new Set(
  (snapshot as { cpu_heavy_actions?: string[] }).cpu_heavy_actions ?? [],
);

export const MCP_HEAVY_EXECUTE_TIMEOUT_MS = 195_000;

export type McpHeavyActionParams = {
  wait?: boolean;
  use_llm?: boolean;
};

export function isMcpHeavyAction(
  actionId: string | null | undefined,
  params?: McpHeavyActionParams,
): boolean {
  const act = String(actionId ?? '').trim();
  if (!act) return false;
  if (act === 'agents.run' && params?.wait === false) return false;
  if (act === 'agents.plan_suggest_tree' && params?.use_llm === false) return false;
  if (MCP_HEAVY_LLM_ACTIONS.has(act)) return true;
  return MCP_HEAVY_LLM_PREFIXES.some((prefix) => act.startsWith(prefix));
}

export function timeoutMsForMcpStep(
  action: string,
  params?: McpHeavyActionParams,
  syncBatchTimeoutMs?: number,
): number {
  const act = String(action ?? '').trim();
  if (isMcpHeavyAction(action, params)) {
    return MCP_HEAVY_EXECUTE_TIMEOUT_MS;
  }
  if (MCP_CPU_HEAVY_ACTIONS.has(act)) {
    return MCP_HEAVY_EXECUTE_TIMEOUT_MS;
  }
  return syncBatchTimeoutMs ?? 130_000;
}