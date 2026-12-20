/**
 * Optimistic CAS for hosting bucket file patch — sdk.hosting.gen2
 */
import type { HTTPClient } from '../client/http-client';
import { mcpHostingStep, HostingMcpStepError, isHostingMcpStepError } from './mcpHostingStep';

export type HostedFilePatchCasOptions = {
  maxRetries?: number;
  projectId: number;
  bucketId: string;
  path: string;
  content: string;
  plane?: 'live' | 'workspace';
};

export function isHostingRevisionConflict(err: unknown): boolean {
  if (!isHostingMcpStepError(err)) return false;
  const code = String(err.data.error_code ?? err.data.code ?? '').trim();
  return code === 'revision_conflict' || code === 'workspace_revision_conflict';
}

export async function executeHostedFilePatchCas(
  client: HTTPClient,
  opts: HostedFilePatchCasOptions,
): Promise<Record<string, unknown>> {
  const maxRetries = Math.max(1, opts.maxRetries ?? 3);
  const plane = opts.plane ?? 'workspace';
  const base = {
    project_id: opts.projectId,
    bucket_id: opts.bucketId,
    path: opts.path,
    plane,
  };

  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    const cur = await mcpHostingStep<{
      content_sha256?: string;
    }>(client, 'hosting.bucket.file.get', {
      ...base,
      include_content_sha256: true,
    });
    const sha = String(cur.content_sha256 ?? '').trim();
    if (!sha) {
      throw new Error('hosting.bucket.file.get: missing content_sha256');
    }
    try {
      return await mcpHostingStep<Record<string, unknown>>(
        client,
        'hosting.bucket.file.patch',
        {
          ...base,
          content: opts.content,
          expected_sha256: sha,
          write_mode: 'replace',
        },
      );
    } catch (err) {
      if (!isHostingRevisionConflict(err) || attempt + 1 >= maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 50 + Math.random() * 150));
    }
  }
  throw new HostingMcpStepError('hosted_file_patch_cas_exhausted', {
    error_code: 'revision_conflict',
  });
}