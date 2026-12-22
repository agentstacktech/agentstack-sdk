/**
 * Merchant coupon REST helpers — sdk.commerce.merchant (no raw UI httpClient).
 */
import type { HTTPClient } from '../../client/http-client';

export type MerchantCouponRow = {
  code: string;
  type?: string;
  percent?: number;
  amount_minor?: number;
  active?: boolean;
  description?: string;
  source?: string;
  expires_at?: string;
  max_redemptions?: number;
  redemption_count?: number;
  listing_uuids?: string[];
};

function unwrapCoupons(payload: unknown): MerchantCouponRow[] {
  const row = payload as { coupons?: MerchantCouponRow[]; data?: { coupons?: MerchantCouponRow[] } };
  return row.coupons ?? row.data?.coupons ?? [];
}

export async function listMerchantCoupons(
  http: HTTPClient,
  projectId: number,
): Promise<MerchantCouponRow[]> {
  const response = await http.get('/commerce/merchant/coupons', {
    params: { project_id: projectId },
  });
  return unwrapCoupons(response.data ?? response);
}

export async function listCouponRegistry(
  http: HTTPClient,
  projectId: number,
): Promise<MerchantCouponRow[]> {
  const response = await http.get('/commerce/coupons/registry', {
    params: { project_id: projectId },
  });
  return unwrapCoupons(response.data ?? response);
}

export async function upsertMerchantCoupon(
  http: HTTPClient,
  projectId: number,
  payload: Record<string, unknown>,
  editingCode?: string | null,
): Promise<void> {
  if (editingCode) {
    await http.put(
      `/commerce/merchant/coupons/${encodeURIComponent(editingCode)}`,
      payload,
      { params: { project_id: projectId } },
    );
    return;
  }
  await http.post('/commerce/merchant/coupons', payload, {
    params: { project_id: projectId },
  });
}

export async function deleteMerchantCoupon(
  http: HTTPClient,
  projectId: number,
  code: string,
): Promise<void> {
  await http.delete(`/commerce/merchant/coupons/${encodeURIComponent(code)}`, {
    params: { project_id: projectId },
  });
}
