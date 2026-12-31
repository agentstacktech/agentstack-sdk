/** Normalized project bucket for local path keys (`fe27-guidance-scope-storage`). */
export function pathStorageScopeSegment(projectId?: number | null): string {
  if (projectId != null && Number.isFinite(projectId) && projectId > 0) {
    return `p${Math.trunc(projectId)}`;
  }
  return 'global';
}

export function pathStateMatchesScope(
  stateProjectId: number | null | undefined,
  scopeProjectId?: number | null,
): boolean {
  const scope = pathStorageScopeSegment(scopeProjectId);
  if (scope === 'global') {
    return stateProjectId == null || stateProjectId <= 0;
  }
  return stateProjectId === Math.trunc(scopeProjectId as number);
}