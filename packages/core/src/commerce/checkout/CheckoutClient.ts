import type { HTTPClient } from '../../client/http-client';
import { mapCommerceHttpError } from '../errors/mapCommerceHttpError';
import { checkoutSessionStillOpen } from './checkoutStateMachine';
import { isWalletCreditOk } from '../settlement/walletCredit';

export type CreateCheckoutSessionRequest = {
  listing_uuid: string;
  rail?: string;
  buyer_project_id?: number;
  lines?: Array<{ listing_uuid: string; quantity: number }>;
  /** Link paid order to CRM deal (DOCS-G8 / PE crm_lead_to_cash). */
  crm_deal_id?: string;
  crm_project_id?: number;
  metadata?: Record<string, unknown>;
  /** When set on wallet_internal, the server settles in the same create call. */
  payment_source?: Record<string, unknown>;
};

function mapCheckoutHttpError(err: unknown): never {
  const e = err as {
    status?: number;
    response?: { status?: number; data?: Record<string, unknown> };
    data?: Record<string, unknown>;
  };
  const status = Number(e?.status ?? e?.response?.status ?? 0);
  const body = (e?.response?.data ?? e?.data) as
    | { error?: string; detail?: string | Record<string, unknown>; error_code?: string }
    | undefined;
  throw mapCommerceHttpError(status || 500, body);
}

export class CheckoutClient {
  constructor(private readonly http: HTTPClient) {}

  /** Hosted / AgentPay checkout — returns `surface_url` + `embed` when server provides them. */
  async openCheckout(
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<Record<string, unknown>> {
    const headers = idempotencyKey
      ? { 'Idempotency-Key': idempotencyKey }
      : undefined;
    try {
      const response = await this.http.post('/payments', body, {
        headers,
        timeout: 60_000,
      });
      const data = (response.data ?? response) as Record<string, unknown>;
      const payment =
        (data.payment as Record<string, unknown>) ?? data;
      const surfaceUrl =
        (data.surface_url as string) ||
        (payment.surface_url as string) ||
        undefined;
      return {
        ...data,
        surface_url: surfaceUrl,
        embed: data.embed ?? Boolean(surfaceUrl),
        payment,
      };
    } catch (err) {
      mapCheckoutHttpError(err);
    }
  }

  async createSession(
    body: CreateCheckoutSessionRequest,
    idempotencyKey?: string,
  ) {
    const headers = idempotencyKey
      ? { 'Idempotency-Key': idempotencyKey }
      : undefined;
    try {
      const response = await this.http.post(
        '/commerce/checkout/sessions',
        body,
        { headers, timeout: 60_000 },
      );
      return response.data ?? response;
    } catch (err) {
      mapCheckoutHttpError(err);
    }
  }

  async getSession(sessionId: string) {
    const response = await this.http.get(
      `/commerce/checkout/sessions/${sessionId}`,
    );
    return response.data ?? response;
  }

  async confirmSession(sessionId: string, idempotencyKey?: string) {
    const headers = idempotencyKey
      ? { 'Idempotency-Key': idempotencyKey }
      : undefined;
    try {
      const response = await this.http.post(
        `/commerce/checkout/sessions/${sessionId}/confirm`,
        {},
        { headers, timeout: 60_000 },
      );
      return response.data ?? response;
    } catch (err) {
      mapCheckoutHttpError(err);
    }
  }

  /** Create checkout from server cart (wallet confirms inline; fiat awaits external pay). */
  async createFromCart(
    rail = 'wallet_internal',
    idempotencyKey?: string,
    opts?: {
      crm_deal_id?: string;
      crm_project_id?: number;
      metadata?: Record<string, unknown>;
      payment_source?: Record<string, unknown>;
    },
  ) {
    const headers = idempotencyKey
      ? { 'Idempotency-Key': idempotencyKey }
      : undefined;
    const body: Record<string, unknown> = {};
    if (opts?.crm_deal_id) body.crm_deal_id = opts.crm_deal_id;
    if (opts?.crm_project_id) body.crm_project_id = opts.crm_project_id;
    if (opts?.metadata) body.metadata = opts.metadata;
    if (opts?.payment_source) body.payment_source = opts.payment_source;
    try {
      const response = await this.http.post('/commerce/cart/checkout', body, {
        params: { rail },
        headers,
        timeout: 60_000,
      });
      return response.data ?? response;
    } catch (err) {
      mapCheckoutHttpError(err);
    }
  }

  async pollUntilTerminal(
    sessionId: string,
    opts?: {
      intervalMs?: number;
      timeoutMs?: number;
      returnLastOnTimeout?: boolean;
      signal?: AbortSignal;
    },
  ) {
    const timeout = opts?.timeoutMs ?? 60_000;
    const start = Date.now();
    let lastResult: Awaited<ReturnType<typeof this.getSession>> | undefined;
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        if (opts?.signal?.aborted) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, ms);
        opts?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    while (Date.now() - start < timeout) {
      if (opts?.signal?.aborted) break;
      const result = await this.getSession(sessionId);
      lastResult = result;
      if (opts?.signal?.aborted) break;
      const session = result.session ?? result;
      const status = String(session?.status ?? '');
      const credit = String(session?.wallet_credit ?? '');
      if (status === 'failed' || status === 'expired' || status === 'cancelled' || status === 'refunded') {
        return result;
      }
      if (status === 'completed' && isWalletCreditOk(credit)) {
        return result;
      }
      const waitMs =
        opts?.intervalMs ?? (Date.now() - start < 60_000 ? 2000 : 5000);
      if (!checkoutSessionStillOpen(status)) {
        return result;
      }
      await sleep(waitMs);
    }
    if (opts?.signal?.aborted && lastResult) {
      return lastResult;
    }
    if (opts?.returnLastOnTimeout && lastResult) {
      return lastResult;
    }
    throw new Error('checkout_poll_timeout');
  }
}
