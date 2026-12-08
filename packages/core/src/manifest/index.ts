/**
 * @agentstack/sdk/manifest — UAM v1 schemas (AI builder parity).
 * Genetic tag: repo.platform.app_manifest.gen1
 */
export {
  appManifestSchema,
  routeSpecSchema,
  dataBindingSpecSchema,
} from './schema';
export type { AppManifestV1, RouteSpecV1, DataBindingSpecV1 } from './schema';
export type {
  AppStudioBuildStatus,
  AppStudioDiagnostic,
  AppStudioSourceFile,
} from './appStudio';
export { createAppStudioClient } from './appStudioClient';
export type { AppStudioHttp } from './appStudioClient';
export {
  pollAppStudioBuildUntilTerminal,
  type PollAppStudioBuildOptions,
} from './pollAppStudioBuild';
