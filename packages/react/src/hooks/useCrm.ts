import { useSDKInstance } from '../context/SDKContext';
import { crmKeys, type CrmContactsKeyParams } from '../crm/crmQueryKeys';
import { useSDKQuery, type SDKQueryOptions } from './useSDKQuery';

export function useCrm(
  projectId: number,
  params?: CrmContactsKeyParams,
  options?: SDKQueryOptions<{ contacts: unknown[]; total: number }>,
) {
  const sdk = useSDKInstance();
  return useSDKQuery(
    sdk,
    crmKeys.contacts(projectId, params),
    () =>
      sdk.crm
        .listContacts(projectId, params)
        .then((res) => res.data as { contacts: unknown[]; total: number }),
    {
      enabled: projectId > 0,
      staleTime: 30_000,
      ...options,
    },
  );
}