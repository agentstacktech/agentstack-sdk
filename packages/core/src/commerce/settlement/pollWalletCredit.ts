import { isLedgerSettled, isWalletCreditOk } from './walletCredit';

/** `landed` waits for wallet money (`ok`). `settled` also accepts `grant_only`. */
export type WalletCreditPollUntil = 'landed' | 'settled';

export type WalletCreditPollOptions = {
  intervalMs?: number;
  timeoutMs?: number;
  maxAttempts?: number;
  until?: WalletCreditPollUntil;
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Poll until the ledger receipt matches `until`, or the payment fails. */
export async function pollUntilWalletCredit(
  read: () => Promise<string | undefined | { wallet_credit?: unknown; status?: string }>,
  options?: WalletCreditPollOptions,
): Promise<boolean> {
  const interval = options?.intervalMs;
  const timeout = options?.timeoutMs;
  const maxAttempts = options?.maxAttempts ?? (timeout ? undefined : 8);
  const sleep = options?.sleep ?? defaultSleep;
  const done = options?.until === 'settled' ? isLedgerSettled : isWalletCreditOk;
  const start = Date.now();
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      const raw = await read();
      const credit =
        typeof raw === 'object' && raw !== null
          ? raw.wallet_credit
          : raw;
      const status =
        typeof raw === 'object' && raw !== null ? String(raw.status ?? '') : '';
      if (done(credit)) return true;
      if (
        status === 'failed' ||
        status === 'refunded' ||
        status === 'cancelled' ||
        status === 'expired'
      ) {
        return false;
      }
    } catch {
      /* read can race webhook */
    }
    if (maxAttempts !== undefined && attempt >= maxAttempts) return false;
    if (timeout !== undefined && Date.now() - start >= timeout) return false;
    const wait = interval ?? (Date.now() - start < 60_000 ? 2000 : 5000);
    await sleep(wait);
  }
}
