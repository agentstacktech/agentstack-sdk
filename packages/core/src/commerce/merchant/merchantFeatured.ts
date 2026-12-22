/**
 * Merchant featured collection REST — sdk.commerce.merchant (no raw UI httpClient).
 */
import type { HTTPClient } from '../../client/http-client';

function unwrapUuids(payload: unknown): string[] {
  const row = payload as { listing_uuids?: string[]; data?: { listing_uuids?: string[] } };
  return row.listing_uuids ?? row.data?.listing_uuids ?? [];
}

export async function getMerchantFeatured(
  http: HTTPClient,
  projectId: number,
): Promise<string[]> {
  const response = await http.get('/commerce/merchant/featured', {
    project_id: projectId,
  });
  return unwrapUuids(response.data ?? response);
}

export async function putMerchantFeatured(
  http: HTTPClient,
  projectId: number,
  listingUuids: string[],
): Promise<void> {
  await http.put(`/commerce/merchant/featured?project_id=${encodeURIComponent(projectId)}`, {
    listing_uuids: listingUuids,
  });
}
