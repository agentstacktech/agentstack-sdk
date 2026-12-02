/**
 * SDK journal edit batch — put chain + single commit (LOG-H04).
 */

import type { HTTPClient } from '../client/http-client';
import { mcpExecute, type McpStep } from '../mcp/execute';
import { mcpStepData, mcpStepFailed } from '../mcp/batchStepData';
import { resolveMcpUrl } from '../mcp/urls';
import { HostingMcpStepError, hostingMcpFailureData } from './mcpHostingStep';

export type JournalFilePut = {
  path: string;
  content?: string;
  content_base64?: string;
};

export async function hostingJournalPutAndCommit(
  client: HTTPClient,
  params: {
    project_id: number;
    bucket_id?: string;
    bucket_name?: string;
    files: readonly JournalFilePut[];
    commit_message: string;
    preflight_status?: boolean;
  },
): Promise<Record<string, unknown>> {
  const token = client.getAuthToken();
  if (!token) {
    throw new Error('hostingJournalPutAndCommit: auth token required');
  }
  const steps: McpStep[] = [];
  if (params.preflight_status !== false) {
    steps.push({
      action: 'hosting.git.status',
      params: {
        project_id: params.project_id,
        bucket_id: params.bucket_id,
        bucket_name: params.bucket_name,
      },
    });
  }
  for (const row of params.files) {
    steps.push({
      action: 'hosting.workspace.file.put',
      params: {
        project_id: params.project_id,
        bucket_id: params.bucket_id,
        bucket_name: params.bucket_name,
        path: row.path,
        content: row.content,
        content_base64: row.content_base64,
        git_commit: false,
      },
    });
  }
  steps.push({
    action: 'hosting.git.commit',
    params: {
      project_id: params.project_id,
      bucket_id: params.bucket_id,
      bucket_name: params.bucket_name,
      message: params.commit_message,
    },
  });
  const envelope = await mcpExecute(steps, {
    token,
    projectId: params.project_id,
    mcpUrl: resolveMcpUrl(client.getConfig().apiBase ?? ''),
    executionIntent: 'direct',
    stopOnError: true,
  });
  const commitStep = envelope.results[envelope.results.length - 1];
  if (!envelope.ok || mcpStepFailed(commitStep)) {
    const failed =
      envelope.results.find((s) => mcpStepFailed(s)) ?? commitStep;
    const message =
      failed?.error || envelope.error || envelope.error_code || 'hostingJournalPutAndCommit failed';
    throw new HostingMcpStepError(message, hostingMcpFailureData(envelope, failed));
  }
  return mcpStepData(commitStep) as Record<string, unknown>;
}