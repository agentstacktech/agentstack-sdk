/**
 * Thin A2A 1.0 HTTP facade (fleet runs). Genetic: core.agents.fleet.gen1
 */
import type { HTTPClient } from '../client/http-client';

export type A2aSendOpts = {
  projectId: number;
  agentUuid: string;
  text: string;
  messageId?: string;
  contextId?: string;
  wait?: boolean;
  a2aVersion?: string;
};

export async function a2aSendMessage(
  client: HTTPClient,
  opts: A2aSendOpts,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/a2a+json',
    'A2A-Version': opts.a2aVersion ?? '1.0',
  };
  const body = {
    message: {
      role: 'ROLE_USER',
      messageId: opts.messageId ?? crypto.randomUUID(),
      contextId: opts.contextId,
      parts: [{ text: opts.text }],
    },
    configuration: { returnImmediately: opts.wait !== true },
  };
  const path = `/api/a2a/projects/${opts.projectId}/agents/${opts.agentUuid}/message:send`;
  const res = await client.post(path, body, { headers });
  return (res?.data ?? res) as Record<string, unknown>;
}

/** Storage refs, bus attachments, and draft assets carried on an A2A task. */
export function a2aTaskHandoff(task: Record<string, unknown> | null | undefined): {
  storageRefs: unknown[];
  busAttachments: unknown[];
  assetDrafts: unknown[];
  inputStorageRefs: unknown[];
  inputBusAttachments: unknown[];
} {
  const meta = (task?.metadata ?? {}) as Record<string, unknown>;
  const asList = (value: unknown) => (Array.isArray(value) ? value : []);
  return {
    storageRefs: asList(meta.storageRefs),
    busAttachments: asList(meta.busAttachments),
    assetDrafts: asList(meta.assetDrafts),
    inputStorageRefs: asList(meta.inputStorageRefs),
    inputBusAttachments: asList(meta.inputBusAttachments),
  };
}

export function a2aAgentCardUrl(baseUrl: string, projectId: number, agentUuid: string): string {
  const base = baseUrl.replace(/\/$/, '');
  return `${base}/api/a2a/projects/${projectId}/agents/${agentUuid}/agent-card.json`;
}