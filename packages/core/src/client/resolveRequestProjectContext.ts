/**
 * Resolve request project binding — Hosted Contour SoT (Session OS V3.2 H1).
 *
 * Genetic: core.auth.session_cache_contour.gen1
 *
 * Invariant: on hosted `/s/{pid}`, never rewrite X-Project-ID to JWT project_id.
 * Prefer vault Bearer for route pid, else guest (omit Bearer).
 * Shell workspace: one identity JWT covers every accessible project.
 * Keep Bearer and honor X-Project-ID; the server rebinds membership.
 */

import {
  isEcosystemScopedApiPath,
  isIdentityBearerSessionPath,
  isIdentityScopedApiPath,
  isProjectOverviewApiPath,
  isPlatformOperatorApiPath,
  requestProjectId,
} from './routeScopeClassifier';
import { ECOSYSTEM_PROJECT_ID } from '../config/ecosystemProject';

export type ProjectBindingMode = 'hosted' | 'shell' | 'guest';

export type ResolveRequestProjectContextInput = {
  /** Pathname project from `/s/:pid` or workspace active id */
  routeProjectId?: number | null;
  jwtProjectId?: number | null;
  headerProjectId?: number | null;
  /** Vault (or memory) token for route/active project when known */
  vaultToken?: string | null;
  /** Request URL/path for ecosystem vs hosted classifier (shell finance/profile). */
  requestPath?: string | null;
};

export type ResolveRequestProjectContextResult = {
  mode: ProjectBindingMode;
  projectId: number;
  /** When undefined/empty, Authorization must be omitted */
  bearer?: string;
};

function parsePid(v: number | null | undefined): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Decode JWT payload project_id without verification (header alignment only).
 */
export function jwtProjectIdFromToken(token: string | null | undefined): number | null {
  if (!token || !token.trim()) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(atob(parts[1]));
    return parsePid(payload?.project_id);
  } catch {
    return null;
  }
}

/**
 * Parse `/s/{pid}/...` hosted storefront path.
 */
export function hostedRouteProjectIdFromPath(pathname: string | null | undefined): number | null {
  if (!pathname) return null;
  const m = String(pathname).match(/^\/s\/(\d+)(?:\/|$)/i);
  return m ? parsePid(Number(m[1])) : null;
}

export function resolveRequestProjectContext(
  input: ResolveRequestProjectContextInput,
): ResolveRequestProjectContextResult {
  const routePid = parsePid(input.routeProjectId);
  const jwtPid = parsePid(input.jwtProjectId);
  const headerPid = parsePid(input.headerProjectId);
  const vault = input.vaultToken?.trim() || '';

  if (routePid != null) {
    if (vault) {
      const vaultPid = jwtProjectIdFromToken(vault);
      if (vaultPid === routePid) {
        return { mode: 'hosted', projectId: routePid, bearer: vault };
      }
    }
    // Guest / wrong vault — honor route pid, no Bearer
    return { mode: 'guest', projectId: routePid };
  }

  const platformRoute =
    input.requestPath != null && isPlatformOperatorApiPath(input.requestPath);
  if (platformRoute) {
    const vaultPid = vault ? jwtProjectIdFromToken(vault) : null;
    if (vault && (vaultPid === ECOSYSTEM_PROJECT_ID || jwtPid === ECOSYSTEM_PROJECT_ID)) {
      // Workspace header may already be a tenant while the live JWT is still pid 1.
      return { mode: 'shell', projectId: ECOSYSTEM_PROJECT_ID, bearer: vault };
    }
    // Same identity session. Admin/diagnostics stay on ecosystem pid;
    // membership rebind applies that working project server-side.
    if (vault) {
      return { mode: 'shell', projectId: ECOSYSTEM_PROJECT_ID, bearer: vault };
    }
    return { mode: 'shell', projectId: ECOSYSTEM_PROJECT_ID };
  }

  const shellPid = headerPid ?? jwtPid ?? ECOSYSTEM_PROJECT_ID;
  const overviewPid = isProjectOverviewApiPath(input.requestPath ?? '')
    ? requestProjectId(input.requestPath ?? '')
    : null;
  if (overviewPid != null) {
    const vaultPid = vault ? jwtProjectIdFromToken(vault) : null;
    if (vault && vaultPid === overviewPid) {
      return { mode: 'shell', projectId: overviewPid, bearer: vault };
    }
    if (!vault && jwtPid === overviewPid) {
      return { mode: 'shell', projectId: overviewPid };
    }
    return { mode: 'guest', projectId: overviewPid };
  }
  if (vault && jwtProjectIdFromToken(vault) === shellPid) {
    return { mode: 'shell', projectId: shellPid, bearer: vault };
  }
  if (jwtPid != null && headerPid != null && jwtPid !== headerPid) {
    const vaultPid = vault ? jwtProjectIdFromToken(vault) : null;
    if (vaultPid === headerPid) {
      return { mode: 'shell', projectId: headerPid, bearer: vault };
    }
    const identityRoute =
      input.requestPath != null && isIdentityBearerSessionPath(input.requestPath);
    if (identityRoute && vault) {
      // User-scoped (PAT + GET /projects list) — keep live JWT on pid mismatch (G-A157).
      return {
        mode: 'shell',
        projectId: vaultPid ?? jwtPid ?? headerPid,
        bearer: vault,
      };
    }
    const ecosystemRoute =
      input.requestPath != null && isEcosystemScopedApiPath(input.requestPath);
    if (ecosystemRoute && headerPid === ECOSYSTEM_PROJECT_ID) {
      // Personal finance/profile stays on ecosystem pid, same identity Bearer.
      if (vault) {
        return { mode: 'shell', projectId: headerPid, bearer: vault };
      }
      return { mode: 'shell', projectId: headerPid };
    }
    if (vault) {
      // One session: working project is the header, identity stays on the JWT.
      return { mode: 'shell', projectId: headerPid, bearer: vault };
    }
    return { mode: 'guest', projectId: headerPid };
  }
  if (vault) {
    return { mode: 'shell', projectId: shellPid, bearer: vault };
  }
  return { mode: 'shell', projectId: shellPid };
}
