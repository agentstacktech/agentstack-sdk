import { useSDKInstance } from '../context/SDKContext';
import { useSDKQuery, type SDKQueryOptions } from './useSDKQuery';

export function platformGraphQueryKey(projectId: number) {
  return ['agents', 'plan-get', 'summary', projectId] as const;
}

/** Work Graph plan snapshot (sdk.agentsFleet.planGet compact cards). */
export function useGraph(
  projectId: number,
  options?: SDKQueryOptions<unknown>,
) {
  const sdk = useSDKInstance();
  return useSDKQuery(
    sdk,
    platformGraphQueryKey(projectId),
    () =>
      sdk.agentsFleet.planGet(projectId, {
        compact: true,
        detail: 'cards',
      }),
    {
      enabled: projectId > 0,
      staleTime: 60_000,
      ...options,
    },
  );
}