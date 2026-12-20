/**
 * Single MCP execute spine for hosting SDK helpers — sdk.hosting.gen2
 */

import type { HTTPClient } from '../client/http-client';
import { mcpExecute, type McpExecuteResult, type McpStep } from '../mcp/execute';
import {
  timeoutMsForMcpStep,
  type McpHeavyActionParams,
} from '../mcp/mcpHeavyActions';
import { mcpStepData, mcpStepFailed, type McpStepLike } from '../mcp/batchStepData';
import { resolveMcpUrl } from '../mcp/urls';

const HOSTING_FAILURE_HOIST = [
  'error_code',
  'when_blocked',
  'next_actions',
  'hint',
  'recovery',
] as const;

export function hostingMcpFailureData(
  envelope: McpExecuteResult,
  step?: McpStepLike,
): Record<string, unknown> {
  const base = { ...(mcpStepData(step) as Record<string, unknown>) };
  const stepRec = (step ?? {}) as Record<string, unknown>;
  const envRec = envelope as unknown as Record<string, unknown>;
  if (envelope.error_code && !base.error_code) {
    base.error_code = envelope.error_code;
  }
  for (const key of HOSTING_FAILURE_HOIST) {
    const fromData = base[key];
    const fromStep = stepRec[key];
    const fromSlice =
      key === 'when_blocked' || key === 'next_actions' || key === 'hint'
        ? (envelope.instruction_slice as Record<string, unknown> | undefined)?.[key]
        : envRec[key];
    const picked = fromData ?? fromStep ?? fromSlice;
    if (picked !== undefined && picked !== null) {
      base[key] = picked;
    }
  }
  return base;
}

export class HostingMcpStepError extends Error {
  readonly data: Record<string, unknown>;

  constructor(message: string, data: Record<string, unknown>) {
    super(message);
    this.name = 'HostingMcpStepError';
    this.data = data;
  }
}

export function isHostingMcpStepError(err: unknown): err is HostingMcpStepError {
  return err instanceof HostingMcpStepError;
}

export async function mcpHostingStep<T>(
  client: HTTPClient,
  action: string,
  params: Record<string, unknown>,
): Promise<T> {
  const token = client.getAuthToken();
  if (!token) {
    throw new Error(`${action}: auth token required`);
  }
  const pid = Number(params.project_id ?? 0) || undefined;
  const envelope = await mcpExecute([{ action, params } satisfies McpStep], {
    token,
    projectId: pid,
    mcpUrl: resolveMcpUrl(client.getConfig().apiBase ?? ''),
    executionIntent: 'direct',
    stopOnError: true,
    timeoutMs: timeoutMsForMcpStep(action, params as McpHeavyActionParams),
  });
  const step = envelope.results[0];
  if (!envelope.ok || mcpStepFailed(step)) {
    const message =
      step?.error || envelope.error || envelope.error_code || `${action}: MCP step failed`;
    throw new HostingMcpStepError(message, hostingMcpFailureData(envelope, step));
  }
  return mcpStepData(step) as T;
}