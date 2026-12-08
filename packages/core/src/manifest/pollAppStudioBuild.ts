import type { AppStudioBuildStatus } from './appStudio';
import type { createAppStudioClient } from './appStudioClient';

type AppStudioClient = ReturnType<typeof createAppStudioClient>;

const TERMINAL_STATUSES = new Set([
  'completed',
  'cached',
  'failed',
  'cancelled',
  'not_found',
  'none',
]);

const PENDING_STATUSES = new Set(['queued', 'pending', 'building', 'running']);

export type PollAppStudioBuildOptions = {
  projectId: number;
  buildUuid?: string;
  maxAttempts?: number;
  intervalMs?: number;
  onTick?: (row: AppStudioBuildStatus) => void;
  signal?: AbortSignal;
  /** Test hook — replaces default timer sleep. */
  sleep?: (ms: number) => Promise<void>;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffMs(attempt: number, capMs: number): number {
  return Math.min(capMs, 1500 * 2 ** Math.min(attempt, 3));
}

/** Poll App Studio build status until terminal (read-only; never enqueues a build). */
export async function pollAppStudioBuildUntilTerminal(
  client: AppStudioClient,
  options: PollAppStudioBuildOptions,
): Promise<AppStudioBuildStatus> {
  const {
    projectId,
    buildUuid: initialUuid,
    maxAttempts = 90,
    intervalMs = 2_000,
    onTick,
    signal,
    sleep: sleepFn = defaultSleep,
  } = options;
  let uuid = initialUuid?.trim() || undefined;
  const capMs = Math.max(intervalMs, 10_000);

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const row = uuid
      ? await client.buildStatus(projectId, uuid)
      : await client.buildStatusLatest(projectId);
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    if (uuid && row.build_uuid && row.build_uuid !== uuid) {
      throw new Error('build_status_mismatch');
    }
    uuid = uuid ?? (row.build_uuid || undefined);
    const status = row.status || 'pending';
    if (!TERMINAL_STATUSES.has(status) && !PENDING_STATUSES.has(status)) {
      throw new Error('build_status_unknown');
    }
    onTick?.(row);
    if (TERMINAL_STATUSES.has(status)) {
      return row;
    }
    if (attempt + 1 < maxAttempts) {
      await sleepFn(backoffMs(attempt, capMs));
    }
  }
  throw new Error('build_timeout');
}