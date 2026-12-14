/** Ledger receipt: provider "completed" is not paid until this is `ok`. */
export const WALLET_CREDIT_OK = 'ok' as const;

export function isWalletCreditOk(credit: unknown): boolean {
  return String(credit ?? '') === WALLET_CREDIT_OK;
}

/** Terminal ledger receipt: buyer wallet credit, or grant without a deposit. */
export function isLedgerSettled(credit: unknown): boolean {
  const value = String(credit ?? '');
  return value === WALLET_CREDIT_OK || value === 'grant_only';
}

function creditOf(payload: Record<string, unknown> | null | undefined): unknown {
  if (!payload) return undefined;
  const payment = payload.payment as Record<string, unknown> | undefined;
  const session = payload.session as Record<string, unknown> | undefined;
  return payload.wallet_credit ?? payment?.wallet_credit ?? session?.wallet_credit;
}

/** Shop checkout is paid only when money landed (`wallet_credit=ok`). */
export function isCheckoutSessionPaid(
  payload: Record<string, unknown> | null | undefined,
): boolean {
  return isWalletCreditOk(creditOf(payload));
}

export function isPaymentWalletCredited(
  payload: Record<string, unknown> | null | undefined,
): boolean {
  if (!payload) return false;
  return isLedgerSettled(creditOf(payload));
}
