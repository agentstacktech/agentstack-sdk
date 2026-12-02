/**
 * hosting.sync.plan + client diff helper — sdk.hosting.gen2
 *
 * After diff, upload via hosting.deploy_files (≤50/call) then hosting.sync.commit.
 */

import type { HTTPClient } from '../client/http-client';
import { mcpHostingStep } from './mcpHostingStep';
import {
  HOSTING_SYNC_COMMIT_ACTION,
  HOSTING_SYNC_PLAN_ACTION,
  type HostingSyncCommitParams,
  type HostingSyncPlanParams,
} from './hostingSyncMcp';
import { buildSyncDiff, type LocalManifestRow, type ServerManifestRow } from './buildSyncDiff';

export type HostingSyncPlanResult = {
  files?: ServerManifestRow[];
  file_count?: number;
  total_bytes?: number;
  bucket_id?: string;
};

export async function fetchHostingSyncPlan(
  client: HTTPClient,
  params: HostingSyncPlanParams,
): Promise<HostingSyncPlanResult> {
  const raw = await mcpHostingStep<HostingSyncPlanResult>(client, HOSTING_SYNC_PLAN_ACTION, params);
  return raw;
}

export function diffHostingSyncPlan(
  local: ReadonlyMap<string, LocalManifestRow>,
  plan: HostingSyncPlanResult,
) {
  return buildSyncDiff(local, plan.files ?? []);
}

export async function commitHostingSync(
  client: HTTPClient,
  params: HostingSyncCommitParams,
) {
  return mcpHostingStep<Record<string, unknown>>(client, HOSTING_SYNC_COMMIT_ACTION, params);
}

/** Plan + diff in one call (upload batches remain separate deploy_files steps). */
export async function deploySyncPlan(
  client: HTTPClient,
  params: HostingSyncPlanParams & { local: ReadonlyMap<string, LocalManifestRow> },
) {
  const plan = await fetchHostingSyncPlan(client, params);
  const diff = diffHostingSyncPlan(params.local, plan);
  return { plan, diff };
}
