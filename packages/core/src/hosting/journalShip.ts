/**
 * Git journal ship helpers — poll + receipt parse (sdk.hosting.gen2).
 */
import {
  pollBuildUntilTerminal,
  type BuildStatusPollResult,
  type ExecuteMcp,
  type PollBuildOptions,
} from './pollBuildUntilTerminal';
import { parseJournalBuildReceipt, type JournalBuildReceipt } from './journalBuildReceipt';

export type JournalShipClient = {
  projectId: number;
  execute: ExecuteMcp;
  bucketName?: string;
  bucketId?: string;
};

export async function pollPreviewUntilReady(
  execute: ExecuteMcp,
  jobId: string,
  options?: Partial<Omit<PollBuildOptions, 'jobId' | 'execute'>>,
): Promise<BuildStatusPollResult & { receipt: JournalBuildReceipt }> {
  const terminal = await pollBuildUntilTerminal({
    jobId,
    execute,
    initialDelayMs: options?.initialDelayMs ?? 2_000,
    maxDelayMs: options?.maxDelayMs ?? 30_000,
    timeoutMs: options?.timeoutMs,
    onPoll: options?.onPoll,
  });
  return {
    ...terminal,
    receipt: parseJournalBuildReceipt(terminal.body),
  };
}

/** Read hosting plane + workspace meta before journal edits. */
export async function readJournalShipPlane(
  client: JournalShipClient,
): Promise<Record<string, unknown>> {
  return client.execute('hosting.project.status', {
    project_id: client.projectId,
    include_workspace_meta: true,
    ...(client.bucketId ? { bucket_id: client.bucketId } : {}),
    ...(client.bucketName ? { bucket_name: client.bucketName } : {}),
  });
}

/** Flow A: workspace put (optional) → commit_paths → push dev → build dev (recipe mcp_hosting_git_journal_v1). */
export async function shipJournalDev(
  client: JournalShipClient,
  opts?: {
    commitMessage?: string;
    paths?: string[];
    pollBuild?: boolean;
  },
): Promise<Record<string, unknown>> {
  const bucketKey = client.bucketId ?? client.bucketName;
  if (!bucketKey) {
    throw new Error('journal_ship_bucket_required');
  }
  const params: Record<string, unknown> = { bucket_id: bucketKey };
  if (opts?.paths?.length) {
    const commit = await client.execute('hosting.git.commit_paths', {
      ...params,
      paths: opts.paths,
      message: opts.commitMessage ?? 'journal ship',
    });
    if (commit && typeof commit === 'object' && (commit as { error_code?: string }).error_code) {
      return commit as Record<string, unknown>;
    }
  }
  const push = await client.execute('hosting.git.push', {
    ...params,
    remote: 'agentstack',
    ref: 'HEAD:dev',
  });
  const pushRec = push as Record<string, unknown>;
  const pushData =
    pushRec.data && typeof pushRec.data === 'object'
      ? (pushRec.data as Record<string, unknown>)
      : {};
  const existingJobId = String(
    pushRec.job_id ??
      pushData.job_id ??
      pushRec.last_job_id ??
      pushData.last_job_id ??
      pushRec.active_job_id ??
      pushData.active_job_id ??
      '',
  ).trim();
  let build: Record<string, unknown> | undefined;
  if (!existingJobId) {
    build = (await client.execute('hosting.site.build', {
      project_id: client.projectId,
      bucket_id: bucketKey,
      target: 'dev',
      async: opts?.pollBuild !== true,
    })) as Record<string, unknown>;
  }
  const out: Record<string, unknown> = { push, ...(build ? { build } : { build_skipped: true }) };
  if (opts?.pollBuild) {
    const buildRec = build as Record<string, unknown> | undefined;
    const buildData =
      buildRec?.data && typeof buildRec.data === 'object'
        ? (buildRec.data as Record<string, unknown>)
        : {};
    const jobId =
      existingJobId ||
      String(buildRec?.job_id ?? buildData.job_id ?? '').trim();
    if (jobId) {
      out.poll = await pollPreviewUntilReady(client.execute, String(jobId));
    }
  }
  return out;
}