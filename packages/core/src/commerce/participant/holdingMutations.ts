import type { HTTPClient } from '../../client/http-client';

export async function revokeParticipantHolding(
  client: HTTPClient,
  projectId: number,
  body: { user_id: number; asset_id: string; quantity: number },
): Promise<void> {
  await client.post(`/commerce/participant/revoke-holding?project_id=${projectId}`, body);
}

export async function useParticipantHolding(
  client: HTTPClient,
  projectId: number,
  body: { asset_id: string; quantity: number; user_id?: number; idempotency_ref?: string },
): Promise<void> {
  await client.post(`/commerce/participant/use-holding?project_id=${projectId}`, body);
}
