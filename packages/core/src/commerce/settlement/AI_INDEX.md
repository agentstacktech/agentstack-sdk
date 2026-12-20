# commerce/settlement — AI Index

**Genetic code:** `sdk.commerce.settlement.gen1`

| File | Role |
|------|------|
| `walletCredit.ts` | `isWalletCreditOk` (money landed), `isLedgerSettled` (`ok` or `grant_only`), `isCheckoutSessionPaid` (landed only) |
| `pollWalletCredit.ts` | `pollUntilWalletCredit` — `until: 'landed'` (default) or `'settled'` |
| `index.ts` | Public exports for `@agentstack/sdk/commerce/settlement` |

**Rule:** Provider `status=completed` is not the receipt. Money on a wallet is `wallet_credit=ok` (`isWalletCreditOk`). A buyer entitlement (subscription, tenant IAP) is settled on `ok` or `grant_only` (`isLedgerSettled`). API status is `payment_terminal_status` in `shared/payments/payment_slice_status.py`. Shop checkout uses `isCheckoutSessionPaid` (`ok` only).

**Consumers:** `commerceTopUpRecipe`, `CheckoutClient.pollUntilTerminal` (+ `returnLastOnTimeout`), SPA `waitForWalletCredit`, widget `paymentReceipt.ts`, embed `commerce.surface.complete` with `wallet_credit=ok`.
