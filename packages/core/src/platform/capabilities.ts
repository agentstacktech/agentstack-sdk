/**
 * Typed capability registry helpers — matrix + build receipt (`sdk.platform.gen1`).
 * @see docs/SDK_AI_SURFACE.md · `repo.platform.sdk.ai_surface.gen1`
 */

import {
  buildCapabilityMatrix,
  flattenCapabilityMatrix,
  type SDKCapabilityMatrix,
} from '../platform-surface';
import { SDK_VERSION } from '../version';
import type { SDKAudience } from '../config/integratorScope';

export type CapabilityRegistryReceipt = {
  public_catalog_sha256?: string;
  public_action_count?: number;
  internal_action_count?: number;
  generated_at?: string;
};

/** Resolve receipt sha from Vite/build env when present (hosted + platform SPA). */
export function readCapabilityRegistryReceiptSha(): string | undefined {
  const env =
    typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string> }).env
      ? (import.meta as { env?: Record<string, string> }).env
      : undefined;
  const fromVite = env?.VITE_CAPABILITY_REGISTRY_SHA?.trim();
  if (fromVite) return fromVite;
  if (typeof process !== 'undefined' && process.env?.VITE_CAPABILITY_REGISTRY_SHA) {
    return String(process.env.VITE_CAPABILITY_REGISTRY_SHA).trim() || undefined;
  }
  return undefined;
}

export function buildPlatformCapabilities(
  modules?: Partial<Record<string, boolean>>,
  audience?: SDKAudience,
): { matrix: SDKCapabilityMatrix; registrySha?: string } {
  const matrix = buildCapabilityMatrix(
    SDK_VERSION.semantic,
    SDK_VERSION.generation,
    modules,
    audience,
  );
  return { matrix, registrySha: readCapabilityRegistryReceiptSha() };
}

/** Map a domain module key (e.g. `commerce`) to flat capability rows. */
export function listDomainCapabilities(
  domain: string,
  modules?: Partial<Record<string, boolean>>,
  audience?: SDKAudience,
): Array<{ key: string; enabled: boolean }> {
  const { matrix } = buildPlatformCapabilities(modules, audience);
  const flat = flattenCapabilityMatrix(matrix);
  const prefix = `${domain}.`;
  return Object.entries(flat)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, enabled]) => ({ key, enabled: Boolean(enabled) }));
}

/** Lookup one capability flag by dotted key (`commerce.cart`, `mcp.execute`, …). */
export function resolveCapability(
  capabilityKey: string,
  modules?: Partial<Record<string, boolean>>,
  audience?: SDKAudience,
): boolean {
  const { matrix } = buildPlatformCapabilities(modules, audience);
  const flat = flattenCapabilityMatrix(matrix);
  return Boolean(flat[capabilityKey]);
}

export type { SDKCapabilityMatrix };