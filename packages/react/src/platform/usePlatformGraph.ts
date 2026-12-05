import { useQuery } from '@tanstack/react-query';

import type { AgentStackSDK } from '@agentstack/sdk';

import { platformGraphQueryKey } from '../hooks/useGraph';

export { platformGraphQueryKey };

/** @deprecated Prefer {@link useGraph} with SDKProvider. */
export function usePlatformGraph(sdk: AgentStackSDK, projectId: number, enabled = true) {
  return useQuery({
    queryKey: platformGraphQueryKey(projectId),
    enabled: enabled && projectId > 0,
    queryFn: () =>
      sdk.agentsFleet.planGet(projectId, {
        compact: true,
        detail: 'cards',
      }),
  });
}
