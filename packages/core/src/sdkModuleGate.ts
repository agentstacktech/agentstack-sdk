/**
 * C-4: guard SDK surface against ``SDKConfig.modules`` gates.
 */

import { AgentStackError } from './errors';
import type { SDKConfig } from './types/shared/SDKConfig';
import type { SDKDomainModuleId } from './types/shared/SDKConfig';

export function assertSdkModuleEnabled(
  config: SDKConfig,
  module: SDKDomainModuleId,
): void {
  if (config.modules?.[module] === false) {
    throw new AgentStackError(
      `AgentStack SDK module "${String(module)}" is disabled (SDKConfig.modules.${String(module)} = false).`,
    );
  }
}