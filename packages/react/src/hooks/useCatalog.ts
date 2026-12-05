import type { ListOffersParams } from '@agentstack/sdk/commerce';

import { useStorefront } from './useStorefront';
import type { SDKQueryOptions } from './useSDKQuery';

/** Commerce catalog / offers list (alias of {@link useStorefront}, arch-react-sdk-hooks). */
export function useCatalog(
  params?: ListOffersParams,
  options?: SDKQueryOptions<unknown>,
) {
  return useStorefront(params, options);
}