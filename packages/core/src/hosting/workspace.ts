/**
 * Hosting workspace MCP helpers — sdk.hosting.gen2
 */

import type { HTTPClient } from '../client/http-client';
import { mcpHostingStep } from './mcpHostingStep';

export type WorkspaceInitParams = {
  project_id: number;
  bucket_id?: string;
  bucket_name?: string;
  profile?: 'static' | 'node_vite' | string;
  seed_from_live?: boolean;
};

export type WorkspaceFilePutParams = {
  project_id: number;
  bucket_id?: string;
  bucket_name?: string;
  path: string;
  content?: string;
  content_base64?: string;
  storage_file_id?: string;
  git_commit?: boolean;
};

/** MCP hosting.workspace.file.put wire honesty (journal_write_drift guard). */
export type HostingWorkspacePutResult = {
  path?: string;
  bytes?: number;
  git_committed?: boolean;
  journal_committed?: boolean;
  git_commit_honesty?: boolean;
  journal_write_drift?: boolean;
  error_code?: string;
  journal_commit_state?: string;
};

export async function initWorkspace(client: HTTPClient, params: WorkspaceInitParams) {
  return mcpHostingStep<Record<string, unknown>>(client, 'hosting.workspace.init', params);
}

export async function getWorkspaceMeta(
  client: HTTPClient,
  params: { project_id: number; bucket_id?: string; bucket_name?: string },
) {
  return mcpHostingStep<{
    workspace_initialized?: boolean;
    sources_sha?: string;
    sources_sha_truncated?: boolean;
  }>(client, 'hosting.workspace.meta', params);
}

export async function listWorkspaceFiles(
  client: HTTPClient,
  params: { project_id: number; bucket_id?: string; prefix?: string; limit?: number },
) {
  return mcpHostingStep<{ paths?: string[]; files?: { path: string; bytes: number }[] }>(
    client,
    'hosting.workspace.files.list',
    params,
  );
}

export async function getWorkspaceFile(
  client: HTTPClient,
  params: { project_id: number; bucket_id?: string; path: string },
) {
  return mcpHostingStep<{
    content?: string;
    content_base64?: string;
    encoding?: string;
    bytes?: number;
  }>(client, 'hosting.workspace.file.get', params);
}

export async function putWorkspaceFile(client: HTTPClient, params: WorkspaceFilePutParams) {
  return mcpHostingStep<HostingWorkspacePutResult>(
    client,
    'hosting.workspace.file.put',
    params,
  );
}

export async function deleteWorkspaceFile(
  client: HTTPClient,
  params: { project_id: number; bucket_id?: string; bucket_name?: string; path: string },
) {
  return mcpHostingStep<Record<string, unknown>>(client, 'hosting.workspace.file.delete', params);
}

export async function renameWorkspaceFile(
  client: HTTPClient,
  params: {
    project_id: number;
    bucket_id?: string;
    bucket_name?: string;
    path: string;
    dest_path: string;
  },
) {
  return mcpHostingStep<Record<string, unknown>>(client, 'hosting.workspace.file.rename', params);
}

export async function mkdirWorkspace(
  client: HTTPClient,
  params: { project_id: number; bucket_id?: string; bucket_name?: string; path: string },
) {
  return mcpHostingStep<Record<string, unknown>>(client, 'hosting.workspace.mkdir', params);
}