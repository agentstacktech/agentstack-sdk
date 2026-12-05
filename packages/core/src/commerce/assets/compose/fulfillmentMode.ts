/** Mirrors shared/commerce/asset_fulfillment_mode.py — keep the two tables identical. */

const PRESET_MODE: Record<string, string> = {
  consumable: 'inventory_backed',
  game_resource: 'inventory_backed',
  game_card: 'inventory_backed',
  subscription_entitlement: 'subscription',
  game_currency: 'currency',
  exchange_pair: 'currency',
  physical_sku: 'physical',
  course_digital: 'download',
  asset_bundle: 'bundle',
};

const TYPE_MODE: Record<string, string> = {
  currency: 'currency',
  physical_item: 'physical',
  physical: 'physical',
  service: 'service',
  digital_item: 'digital_item',
  nft: 'digital_file',
};

const KNOWN = new Set([
  'digital_file',
  'digital_item',
  'download',
  'service',
  'service_ticket',
  'access',
  'subscription',
  'inventory_backed',
  'physical',
  'currency',
  'bundle',
]);

type AssetLike = {
  type?: string;
  fulfillment_mode?: string;
  components?: {
    metadata?: {
      fulfillment_mode?: string;
      created_by_preset?: string;
      consumable?: boolean;
      subscription_period_days?: number;
    };
  };
};

export function resolveFulfillmentMode(asset: AssetLike): string {
  const meta = asset.components?.metadata ?? {};
  const explicit = String(meta.fulfillment_mode || asset.fulfillment_mode || '').trim();
  if (explicit && explicit !== 'catalog_definition' && KNOWN.has(explicit)) return explicit;
  const preset = String(meta.created_by_preset || '');
  if (PRESET_MODE[preset]) return PRESET_MODE[preset];
  return TYPE_MODE[String(asset.type || '')] || 'digital_file';
}

export function stampFulfillmentMetadata<T extends AssetLike>(draft: T): T {
  const components = { ...(draft.components ?? {}) };
  const metadata = { ...(components.metadata ?? {}) };
  const mode = resolveFulfillmentMode({ ...draft, components: { ...components, metadata } });
  metadata.fulfillment_mode = mode;
  if (metadata.created_by_preset === 'consumable' || metadata.consumable === true) {
    metadata.consumable = true;
  }
  if (mode === 'subscription' && !metadata.subscription_period_days) {
    metadata.subscription_period_days = 30;
  }
  components.metadata = metadata;
  return { ...draft, components };
}
