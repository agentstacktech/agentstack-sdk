export type HoldingRow = {
  asset_id: string;
  name?: string;
  quantity: number;
  available: number;
  locked_quantity: number;
  consumable?: boolean;
  fulfillment_mode?: string;
  source?: string;
  updated_at?: string;
};

export type WalletSummary = {
  holdings: HoldingRow[];
  holdings_count: number;
  recent_orders: unknown[];
  project_id?: number | null;
  usdt_spendable?: string | null;
  wallet_balance_usdt?: string | null;
};
