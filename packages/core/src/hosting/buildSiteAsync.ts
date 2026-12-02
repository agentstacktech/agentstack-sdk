/**
 * Poll hosting.site.build jobs — sdk.hosting.gen2
 */

import type { HTTPClient } from '../client/http-client';
import { mcpHostingStep } from './mcpHostingStep';
import { pollBuildUntilTerminal } from './pollBuildUntilTerminal';

export class HostingBuildError extends Error {
  readonly code: string;
  readonly job?: Record<string, unknown>;

  constructor(message: string, opts?: { code?: string; job?: Record<string, unknown> }) {
    super(message);
    this.name = 'HostingBuildError';
    this.code = opts?.code ?? 'build_failed';
    this.job = opts?.job;
  }
}

export type BuildSiteAsyncParams = {
  project_id: number;
  bucket_id?: string;
  bucket_name?: string;
  profile?: string;
  publish?: boolean;
  target?: 'dev' | 'prod';
  force?: boolean;
};

export type BuildSiteAsyncOptions = {
  timeoutMs?: number;
  pollIntervalMs?: number;
  onStatus?: (job: Record<string, unknown>) => void;
};

export async function buildSiteAsync(
  client: HTTPClient,
  params: BuildSiteAsyncParams,
  opts?: BuildSiteAsyncOptions,
): Promise<Record<string, unknown>> {
  const enq = await mcpHostingStep<Record<string, unknown>>(client, 'hosting.site.build', {
    ...params,
    async: true,
  });
  const body = enq as Record<string, unknown>;
  const jobId = String(body.job_id ?? (body as { job_id?: string }).job_id ?? '');
  if (!jobId) {
    if (body.status === 'completed' || body.result) {
      return body;
    }
    throw new HostingBuildError('missing job_id', { code: 'missing_job_id' });
  }
  try {
    const { status, body: pollBody } = await pollBuildUntilTerminal({
      jobId,
      execute: (action, p) =>
        mcpHostingStep(client, action, { ...p, project_id: params.project_id }),
      timeoutMs: opts?.timeoutMs,
      initialDelayMs: opts?.pollIntervalMs ?? 1500,
      onPoll: (raw) => opts?.onStatus?.((raw.job ?? raw) as Record<string, unknown>),
    });
    const job = (pollBody.job ?? pollBody) as Record<string, unknown>;
    if (status === 'completed') {
      return job;
    }
    if (status === 'failed') {
      throw new HostingBuildError(String(job.error ?? 'build failed'), {
        code: 'build_failed',
        job,
      });
    }
    if (status === 'cancelled') {
      throw new HostingBuildError(String(job.error ?? 'build cancelled'), {
        code: 'build_cancelled',
        job,
      });
    }
    throw new HostingBuildError('build timeout', { code: 'build_timeout' });
  } catch (err) {
    if (err instanceof HostingBuildError) {
      throw err;
    }
    if (err instanceof Error && err.message.includes('poll timeout')) {
      throw new HostingBuildError('build timeout', { code: 'build_timeout' });
    }
    throw err;
  }
}

export async function cancelHostingBuild(
  client: HTTPClient,
  params: { job_id: string; project_id?: number },
): Promise<Record<string, unknown>> {
  return mcpHostingStep<Record<string, unknown>>(client, 'hosting.site.build_cancel', params);
}

export async function hostingGitMigrate(
  client: HTTPClient,
  params: {
    project_id: number;
    bucket_id: string;
    dry_run?: boolean;
    path_prefixes?: string[];
  },
): Promise<Record<string, unknown>> {
  return mcpHostingStep<Record<string, unknown>>(client, 'hosting.git.migrate', params);
}