/**
 * Git journal MCP helpers — sdk.hosting.gen2 / core.hosting.agent_ship.gen1
 */
import type { HTTPClient } from '../client/http-client';

import { parseJournalBuildReceipt, type JournalBuildReceipt } from './journalBuildReceipt';
import { mcpHostingStep } from './mcpHostingStep';

async function mcpHostingStepForProject<T>(
  client: HTTPClient,
  projectId: number,
  action: string,
  params: Record<string, unknown>,
): Promise<T> {
  return mcpHostingStep<T>(client, action, { ...params, project_id: projectId });
}

export type HostingDevBuildRow = {
  job_id?: string;
  status?: string;
  at?: string;
  target?: 'dev' | 'prod';
  requested_at?: string;
  requested_sha?: string | null;
  built_from_sha?: string | null;
  handoff_pending?: boolean;
  error_code?: string;
};

export type HostingLastHookResult = {
  ok?: boolean;
  code?: string;
  detail?: string;
  bucket_id?: string;
  build_target?: string;
  pushed_sha?: string;
  at?: string;
};

export type HostingGitStatus = {
  ok?: boolean;
  dirty?: boolean;
  last_job_id?: string;
  last_build_status?: string;
  active_job?: HostingDevBuildRow | null;
  latest_terminal_job?: HostingDevBuildRow | null;
  requested_sha?: string | null;
  built_from_sha?: string | null;
  live_dev_sha?: string;
  can_promote?: boolean;
  recent_dev_builds?: HostingDevBuildRow[];
  next_actions?: Record<string, unknown>[];
  journal_root?: string;
  last_hook?: HostingLastHookResult;
  hook_failed?: boolean;
  recovery_hint?: string;
};

export async function getHostingGitStatus(
  client: HTTPClient,
  params: { project_id: number; bucket_id?: string; bucket_name?: string },
): Promise<HostingGitStatus> {
  return mcpHostingStepForProject<HostingGitStatus>(
    client,
    params.project_id,
    'hosting.git.status',
    params,
  );
}

export async function getHostingBuildJobStatus(
  client: HTTPClient,
  jobId: string,
): Promise<{ receipt: JournalBuildReceipt; raw: Record<string, unknown> }> {
  const projectId = Number(client.getConfig().projectId ?? 1);
  const raw = await mcpHostingStepForProject<Record<string, unknown>>(
    client,
    projectId,
    'hosting.site.build_status',
    { job_id: jobId },
  );
  return { receipt: parseJournalBuildReceipt(raw), raw };
}

export async function promoteHostingGitBranch(
  client: HTTPClient,
  params: {
    project_id: number;
    bucket_id?: string;
    bucket_name?: string;
    ref?: string;
    target?: 'dev' | 'prod';
  },
): Promise<Record<string, unknown>> {
  return mcpHostingStepForProject<Record<string, unknown>>(
    client,
    params.project_id,
    'hosting.git.promote_branch',
    {
    ref: 'dev',
    target: 'prod',
      ...params,
    },
  );
}
