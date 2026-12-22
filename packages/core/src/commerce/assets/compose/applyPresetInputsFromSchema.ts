import type { AssetDraft, AssetPresetDefinition } from '../schemas';
import { deepMerge } from './deepMerge';

const GAME_STAT_KEYS = new Set(['attack', 'hp', 'defense', 'speed']);

/**
 * Maps presetInputs from JSON Schema keys into components (game.stats, metadata.custom_fields).
 */
export function applyPresetInputsFromSchema(
  preset: AssetPresetDefinition,
  inputs: Record<string, unknown>,
  base: AssetDraft['components'],
): AssetDraft['components'] {
  const patch: Record<string, unknown> = {};
  const metaAccum: Record<string, unknown> = {};
  const custom: Record<string, unknown> = {
    ...((base.metadata?.custom_fields as Record<string, unknown>) ?? {}),
  };
  const stats: Record<string, number> = {
    ...(((base.game as Record<string, unknown>)?.stats as Record<string, number>) ?? {}),
  };
  const gameMeta: Record<string, unknown> = {
    ...(((base.game as Record<string, unknown>)?.game_metadata as Record<string, unknown>) ?? {}),
  };

  for (const [key, raw] of Object.entries(inputs)) {
    if (raw === undefined || raw === '') continue;
    if (preset.id === 'project_transfer_v1' && key === 'transfer_project_id') {
      const id = Number(raw);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('transfer_project_id_required');
      metaAccum.transfer_project_id = id;
      continue;
    }
    if (GAME_STAT_KEYS.has(key)) {
      stats[key] = Number(raw) || 0;
      continue;
    }
    if (key === 'max_stack') {
      patch.properties = {
        ...(patch.properties as Record<string, unknown>),
        max_stack: Number(raw),
      };
      continue;
    }
    if (key === 'display_unit') {
      gameMeta.display_unit = String(raw);
      continue;
    }
    if (key === 'delivery_url' || key === 'shipping_hint' || key === 'listing_price') {
      custom[key] = raw;
      continue;
    }
    if (key === 'buff_template_id') {
      metaAccum.buff_template_id = String(raw);
      continue;
    }
    if (key === 'quote_asset_name') {
      metaAccum.exchange_pair = { quote_asset_name: String(raw) };
      continue;
    }
    if (key === 'bundle_asset_ids') {
      metaAccum.bundle_asset_ids = String(raw)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      continue;
    }
    if (key === 'fulfillment_mode') {
      metaAccum.fulfillment_mode = String(raw);
      continue;
    }
    if (key === 'genetic_tags') {
      const parts = Array.isArray(raw) ? raw.map((item) => String(item)) : String(raw).split(',');
      metaAccum.genetic_tags = parts
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 8);
      continue;
    }
    if (key === 'storage_id') {
      const payload = {
        ...((metaAccum.payload as Record<string, unknown> | undefined) ?? {}),
        storage_id: String(raw),
      };
      metaAccum.payload = payload;
      continue;
    }
    if (key === 'subscription_period_days') {
      metaAccum.subscription_period_days = Number(raw) || 30;
      continue;
    }
    if (key === 'consumable') {
      metaAccum.consumable = raw === true || raw === 'true' || raw === '1' || raw === 1;
      continue;
    }
    custom[key] = raw;
  }

  const gamePatch: Record<string, unknown> = {};
  if (Object.keys(stats).length) gamePatch.stats = stats;
  if (Object.keys(gameMeta).length) gamePatch.game_metadata = gameMeta;

  const merged: Record<string, unknown> = { ...patch };
  if (Object.keys(gamePatch).length) {
    merged.game = deepMerge((base.game ?? {}) as Record<string, unknown>, gamePatch);
  }
  const metaPatch: Record<string, unknown> = { ...metaAccum };
  if (Object.keys(custom).length) metaPatch.custom_fields = custom;
  if (Object.keys(metaPatch).length) {
    merged.metadata = deepMerge((base.metadata ?? {}) as Record<string, unknown>, metaPatch);
  }

  return deepMerge(base as Record<string, unknown>, merged) as AssetDraft['components'];
}
