/**
 * MCP URL / token helpers (promoted from genetic-ai-starter recipe-common).
 * Genetic tag: repo.tooling.user_cli.gen1 · repo.platform.sdk.gen1
 */

/** Derive MCP origin URL from REST apiBase (`…/api` → `…/mcp`). */
export function resolveMcpUrl(apiBase: string): string {
  const trimmed = String(apiBase || '').replace(/\/$/, '');
  const origin = trimmed.endsWith('/api') ? trimmed.slice(0, -4) : trimmed;
  return `${origin}/mcp`;
}

/** Hosted game plane — cookie session at /s/{projectId}/mcp (G6b). */
export function resolveHostedMcpUrl(
  projectId: number,
  apiBase?: string,
): string {
  const trimmed = String(apiBase || 'https://agentstack.tech/api').replace(/\/$/, '');
  const origin = trimmed.endsWith('/api') ? trimmed.slice(0, -4) : trimmed;
  return `${origin}/s/${projectId}/mcp`;
}

/** Bearer / API key for MCP from standard env vars. */
export function resolveMcpAuthToken(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = typeof process !== 'undefined'
    ? process.env
    : {},
): string | undefined {
  const v =
    env.AGENTSTACK_API_KEY?.trim() ||
    env.AGENTSTACK_ACCESS_TOKEN?.trim() ||
    env.AGENTSTACK_TOKEN?.trim();
  return v || undefined;
}

/** Public site origin for Activate URL (strip trailing /api). */
export function resolvePublicOrigin(apiBase: string): string {
  const trimmed = String(apiBase || 'https://agentstack.tech/api').replace(/\/$/, '');
  return trimmed.endsWith('/api') ? trimmed.slice(0, -4) : trimmed;
}

const HOSTED_SITE_PATH_RE = /^\/s\/(\d+)(?:\/|$)/;

/** Active `/s/{pid}/…` journal or preview shell (browser only). */
export function hostedMcpProjectIdFromLocation(): number | null {
  if (typeof window === 'undefined') return null;
  const m = window.location.pathname.match(HOSTED_SITE_PATH_RE);
  if (!m) return null;
  const pid = Number(m[1]);
  return Number.isFinite(pid) && pid > 0 ? pid : null;
}

/** Apex `/mcp` + Bearer vs hosted `/s/{pid}/mcp` + cookie session (G6b). */
export function resolveSpaMcpTransport(
  projectId: number,
  apiBase: string,
): { mcpUrl: string; cookieSessionMcp: boolean } {
  const hostedPid = hostedMcpProjectIdFromLocation();
  if (hostedPid != null && hostedPid === projectId) {
    return {
      mcpUrl: resolveHostedMcpUrl(projectId, apiBase),
      cookieSessionMcp: true,
    };
  }
  return { mcpUrl: resolveMcpUrl(apiBase), cookieSessionMcp: false };
}
