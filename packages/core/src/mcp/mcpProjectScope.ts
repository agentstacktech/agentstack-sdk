/**
 * Cross-project MCP execute scope (OAuth identity bearer vs vault project).
 * Mirrors agentstack-frontend assertProjectWriteScope.ts for headless clients.
 */

export type McpProjectScopeInput = {
  vaultProjectId: number | undefined;
  effectiveProjectId: number;
  /** HTTP client / session already scoped to effectiveProjectId */
  httpScopeAligned: boolean;
  /** Non-empty Connect / identity bearer when vault PID differs */
  hasIdentityBearer: boolean;
};

export function usesCrossProjectIdentityMcpScope(input: McpProjectScopeInput): boolean {
  const effective = Number(input.effectiveProjectId);
  if (!Number.isFinite(effective) || effective <= 0) return false;
  const active = Number(input.vaultProjectId ?? 0);
  if (active > 0 && active === effective) return false;
  if (input.httpScopeAligned) return false;
  return Boolean(input.hasIdentityBearer);
}

/**
 * When false, callers should align HTTP vault scope before MCP mutate (SPA pattern).
 */
export function mcpWriteScopeReady(input: McpProjectScopeInput): boolean {
  if (usesCrossProjectIdentityMcpScope(input)) return true;
  const effective = Number(input.effectiveProjectId);
  if (!Number.isFinite(effective) || effective <= 0) return false;
  return input.httpScopeAligned;
}