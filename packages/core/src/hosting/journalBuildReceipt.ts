/**
 * hosting.site.build_status journal ship receipt (core.hosting.agent_ship.gen1).
 */
import { z } from 'zod';

export const journalBuildReceiptSchema = z.object({
  job_id: z.string().min(1),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']),
  preview_url: z.string().optional(),
  prod_url: z.string().optional(),
  built_from_sha: z.string().optional(),
  git_commit_requested: z.boolean().optional(),
  honesty_code: z.string().optional(),
  compile_root_enqueued: z.string().optional(),
  compile_root_resolved: z.string().optional(),
  compile_root_mismatch_warning: z.boolean().optional(),
  worktree_kind: z.enum(['journal', 'protected', 'prod_main', 'none']).optional(),
  /** True when git journal reflects the put (hosting.workspace.file.put honesty). */
  journal_committed: z.boolean().optional(),
  /** Alias for UI: git journal matched workspace write (inverse of journal_write_drift). */
  git_commit_honesty: z.boolean().optional(),
  issues: z.array(z.unknown()).optional(),
  next_actions: z.array(z.record(z.unknown())).optional(),
  poll_backoff_ms: z.number().int().nonnegative().optional(),
});

export type JournalBuildReceipt = z.infer<typeof journalBuildReceiptSchema>;

export function parseJournalBuildReceipt(body: Record<string, unknown>): JournalBuildReceipt {
  const job = (body.job ?? {}) as Record<string, unknown>;
  const status = String(job.status ?? body.status ?? 'pending');
  const preview =
    String(job.preview_url ?? body.preview_url ?? job.url ?? '').trim() || undefined;
  const gitCommitted = job.git_committed ?? body.git_committed;
  const journalCommitted =
    typeof gitCommitted === 'boolean'
      ? gitCommitted
      : String(body.journal_commit_state ?? job.journal_commit_state ?? '').trim() ===
          'already_committed'
        ? true
        : undefined;
  return journalBuildReceiptSchema.parse({
    job_id: String(job.job_id ?? body.job_id ?? ''),
    status,
    preview_url: preview,
    prod_url: typeof body.prod_url === 'string' ? body.prod_url : undefined,
    built_from_sha: String(job.sources_sha ?? job.built_from_sha ?? '').trim() || undefined,
    git_commit_requested:
      typeof body.git_commit_requested === 'boolean'
        ? body.git_commit_requested
        : typeof job.git_commit_requested === 'boolean'
          ? job.git_commit_requested
          : undefined,
    honesty_code:
      String(body.honesty_code ?? job.honesty_code ?? '').trim() || undefined,
    compile_root_enqueued:
      String(job.compile_root_enqueued ?? body.compile_root_enqueued ?? '').trim() || undefined,
    compile_root_resolved:
      String(job.compile_root_resolved ?? body.compile_root_resolved ?? '').trim() || undefined,
    compile_root_mismatch_warning: Boolean(
      job.compile_root_mismatch_warning ?? body.compile_root_mismatch_warning,
    ),
    worktree_kind:
      (['journal', 'protected', 'prod_main', 'none'] as const).find(
        (k) => k === String(job.worktree_kind ?? body.worktree_kind ?? '').trim(),
      ) ?? undefined,
    journal_committed: journalCommitted,
    git_commit_honesty:
      journalCommitted === true && !Boolean(body.journal_write_drift ?? job.journal_write_drift),
    issues: Array.isArray(job.issues) ? job.issues : Array.isArray(body.issues) ? body.issues : [],
    next_actions: Array.isArray(body.next_actions) ? body.next_actions : [],
    poll_backoff_ms: Number(body.poll_backoff_ms ?? job.poll_backoff_ms ?? 0) || undefined,
  });
}