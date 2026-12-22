/**
 * Merchant IAP owner SKU REST — keep UI off raw /commerce httpClient.post.
 */
import type { HTTPClient } from '../../client/http-client';

export type IapOwnerProduct = {
  sku_id: string;
  status?: string;
  eligible?: boolean;
  prices?: { currency: string; amount_minor: number }[];
};

function unwrap<T>(payload: unknown): T {
  const row = payload as { data?: T };
  return (row?.data !== undefined ? row.data : payload) as T;
}

export async function listIapOwnerProducts(
  http: HTTPClient,
  projectId: number,
): Promise<IapOwnerProduct[]> {
  const res = await http.get('/commerce/iap/owner/products', {
    params: { project_id: projectId },
  });
  return unwrap<{ products?: IapOwnerProduct[] }>(res.data ?? res).products ?? [];
}

export async function getIapOwnerEnablementHttp(
  http: HTTPClient,
  projectId: number,
): Promise<Record<string, unknown>> {
  const res = await http.get('/commerce/iap/owner/enablement', {
    params: { project_id: projectId },
  });
  return unwrap<Record<string, unknown>>(res.data ?? res);
}

export type IapOwnerOrderRow = {
  order_id: string;
  sku_id?: string;
  currency?: string;
  amount_minor?: number;
  status?: string;
  terminal?: boolean;
  awaiting_fulfillment?: boolean;
  fulfillment_phase?: string;
  created_at?: string;
  last_grant_error?: string | null;
  channel_pass_invites_pending?: string[];
  channel_pass_invite_recovery?: string;
  recovery_hint?: string;
};

export async function listIapOwnerOrders(
  http: HTTPClient,
  projectId: number,
  opts?: { limit?: number; attentionOnly?: boolean },
): Promise<IapOwnerOrderRow[]> {
  const res = await http.get('/commerce/iap/owner/orders', {
    project_id: projectId,
    limit: opts?.limit ?? 10,
    ...(opts?.attentionOnly ? { attention_only: 1 } : {}),
  });
  return unwrap<{ orders?: IapOwnerOrderRow[] }>(res.data ?? res).orders ?? [];
}

export async function upsertIapOwnerProduct(
  http: HTTPClient,
  projectId: number,
  body: Record<string, unknown>,
): Promise<unknown> {
  return http.post(
    `/commerce/iap/owner/products?project_id=${encodeURIComponent(projectId)}`,
    body,
  );
}
