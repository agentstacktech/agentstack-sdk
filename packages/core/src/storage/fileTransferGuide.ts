/**
 * MCP `storage.file_transfer_guide` — agent file ingress matrix (handles, not bytes).
 * Gene: shared.mcp.agent_file_transfer.gen1
 */

import type { HTTPClient } from '../client/http-client';
import { mcpExecute } from '../mcp/execute';
import { resolveMcpUrl } from '../mcp/urls';

export type FileTransferMethod = {
  id: string;
  title: string;
  when?: string;
  mcp_action?: string;
  consume_as?: string;
  params_hint?: Record<string, unknown> | string;
  max_bytes?: number | null;
  rest?: string;
  note?: string;
  also?: string;
  read_action?: string;
};

export type FileTransferGuidePayload = {
  ok?: boolean;
  schema_version?: number;
  principle?: string;
  project_id?: number;
  methods?: FileTransferMethod[];
  execute_batch_files?: Record<string, unknown>;
  agent_file_handle_ladder?: unknown[];
  discovery_action?: string;
};

async function runMcpGuide(
  http: HTTPClient,
  projectId: number,
): Promise<FileTransferGuidePayload> {
  const token = http.getAuthToken?.() ?? undefined;
  if (!token) throw new Error('MCP: missing auth token');
  const apiBase = http.getConfig().apiBase ?? '';
  const res = await mcpExecute(
    [
      {
        id: 'ftg',
        action: 'storage.file_transfer_guide',
        params: { project_id: projectId },
      },
    ],
    {
      token,
      projectId,
      mcpUrl: resolveMcpUrl(apiBase),
      executionIntent: 'direct',
    },
  );
  if (!res.ok) throw new Error(res.error ?? 'storage.file_transfer_guide');
  const step = res.results?.[0];
  const raw = (step?.result ?? step?.data) as Record<string, unknown> | undefined;
  if (raw?.data !== undefined) return raw.data as FileTransferGuidePayload;
  return (raw ?? {}) as FileTransferGuidePayload;
}

/** MCP read: full ingress matrix for agents and connectors. */
export async function getFileTransferGuide(opts: {
  http: HTTPClient;
  projectId?: number;
}): Promise<FileTransferGuidePayload> {
  const projectId = opts.projectId ?? 1;
  return runMcpGuide(opts.http, projectId);
}