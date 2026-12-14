/**
 * MCP + Device Code surface for headless / CLI clients.
 * Genetic tag: repo.tooling.user_cli.gen1
 */
export { resolveMcpUrl, resolveHostedMcpUrl, resolveSpaMcpTransport, hostedMcpProjectIdFromLocation, resolveMcpAuthToken, resolvePublicOrigin, } from './urls';
export { MCP_CLIENT_HEAVY_SYNC_TIMEOUT_MS, MCP_SYNC_BATCH_CLIENT_TIMEOUT_MS, MCP_SYNC_BATCH_LANE_MS_DEFAULT, readMcpExecuteBudget, resolveMcpSyncBatchClientTimeoutMs, } from './budgets';
export { mcpExecute, withSemanticAnchor, runInverseWorkflowLoop, isMcpPartialSuccess, summarizeMcpBatchOutcome, readInverseEnvelope, mergeExecuteEnvelopeIntoPacket, normalizeWorkflowStatus, extractBatchMeta, goalVerificationFromEnvelope, normalizeGoalVerificationWire, batchEnvelopeHasWorkGraphBlock, isWorkGraphBlockResultKind, WORK_GRAPH_BLOCK_RESULT_KINDS, } from './execute';
export { mcpWriteScopeReady, usesCrossProjectIdentityMcpScope, } from './mcpProjectScope';
export { APP_STUDIO_MCP_ALIASES, APP_STUDIO_MCP_CANONICAL_ACTIONS, isAppStudioMcpAction, resolveAppStudioMcpAction, } from './appStudioMcpActions.generated';
export { parseMcpExecuteUiOutcome, parseMcpExecuteUiOutcome as parseMcpExecuteResponse, extractFirstMcpStepPayload, } from './parseMcpExecuteUiOutcome';
export { mcpStepFailed, mcpStepData } from './batchStepData';
export { extractMcpAsyncJobId, unwrapMcpJobStatusRecord, extractMcpJobTerminalStepData, pollMcpAsyncJobUntilTerminal, } from './pollMcpAsyncJob';
export { simulatePatAction, simulatePatActionWithToken, } from './permissions';
export { loginWithDeviceCodeForm, deviceCodeActivateUrl, DEFAULT_DEVICE_SCOPES, } from './deviceCode';
export { pickDiscoveryNextStep, } from './discoveryClient';
export { mcpDiscoverByIntent, mcpGetDiscovery, } from './discover';
export { resolveGoalRoute, goalRoutePlaybookId, } from './goalRoute';
export { MCP_GUIDANCE_PROMPTS, MCP_GUIDANCE_URLS, MCP_ONBOARDING_RECIPE_IDS, MCP_EXTENDED_RECIPE_IDS, recommendedMcpPrompts, recommendedMcpRecipes, recommendedDiscoveryLadder, discoveryLadderSteps, httpBootstrapLadderSteps, closedLoopLadderSteps, WORK_GRAPH_HARNESS_INVARIANTS, WORK_GRAPH_WHEN_BLOCKED, WORK_GRAPH_WHEN_BLOCKED_LOCALES, WAVE_XIX_ATOM_LOCALES, sessionSetupLadderPhases, buildMcpCatalogActionsUrl, mergeMcpCatalogDelta, resolveMcpGuidanceUrl, readPublicMcpResource, readPublicMcpOnboardingBundle, readPublicMcpWorkGraphLadder, fetchMcpActionsSummary, getMcpCatalogFacts, formatMcpCatalogShorthandSocial, formatMcpCatalogShorthandSeo, fetchMcpAiPrompt, mcpListOrgans, mcpListActions, refreshMcpCatalogWithDelta, runMcpPreflight, fetchMcpPreflight, DEFAULT_MCP_LIST_PROJECTION, buildMcpUserContext, parseListProjection, fetchDiscoveryStatus, fetchDiscoverySearch, buildFlowReceipt, buildCertificationReceipt, runMcpCertificationRecipe, runMcpPlaybookRecipe, runMcpTenantBusinessAssistantRecipe, MCP_CERTIFICATION_RECIPE_ID, MCP_TENANT_BUSINESS_ASSISTANT_RECIPE_ID, parseMcpClientManifest, } from './guidance';
export { buildMcpCatalogActionsUrl as buildCatalogActionsUrl, mergeMcpCatalogDelta as mergeCatalogDelta, isCatalogDeltaPayload, isMcpCatalogDeltaFallbackFull, resolveMcpCatalogActionsAfterFetch, } from './catalogDelta';
export { inferDocAudience, filterTenantActions, } from './catalogFilter';
export { flattenMcpActionsCatalog, actionsFromSnapshot, } from './catalogFlatten';
export { mcpCapabilityDescriptorSlimSchema, parseMcpCapabilityDescriptorSlim, mcpCatalogActionRowSchema, parseMcpCatalogActionRow, } from '../fabric/capabilityDescriptor';
import { mcpExecute } from './execute';
import { resolveMcpUrl, resolveMcpAuthToken, resolveSpaMcpTransport, } from './urls';
import { loginWithDeviceCodeForm } from './deviceCode';
import { mcpDiscoverByIntent, mcpGetDiscovery } from './discover';
import { fetchDiscoveryStatus, fetchDiscoverySearch, fetchMcpActionsSummary, fetchMcpAiPrompt, mcpListActions, mcpListOrgans, refreshMcpCatalogWithDelta, runMcpCertificationRecipe, runMcpPlaybookRecipe, runMcpTenantBusinessAssistantRecipe, runMcpPreflight, } from './guidance';
/** Facade attached as `sdk.mcp`. */
export class AgentMcp {
    getApiBase;
    getToken;
    getProjectId;
    constructor(getApiBase, getToken, getProjectId) {
        this.getApiBase = getApiBase;
        this.getToken = getToken;
        this.getProjectId = getProjectId;
    }
    resolveUrl() {
        return resolveMcpUrl(this.getApiBase());
    }
    /** Manual day-ring correction — wraps `analytics.bump` MCP action. */
    async analyticsBump(params) {
        const allowed = new Set(['ae', 'ee', 'pe', 'rc', 'ec', 'eo']);
        for (const key of Object.keys(params.deltas)) {
            if (!allowed.has(key) && !key.startsWith('ev.')) {
                throw new Error(`analytics.bump: unknown catalog key "${key}"`);
            }
        }
        return this.execute([
            {
                action: 'analytics.bump',
                params: {
                    project_id: params.project_id,
                    deltas: params.deltas,
                    epoch_day: params.epoch_day,
                    hour: params.hour,
                    minute: params.minute,
                },
            },
        ]);
    }
    async execute(steps, overrides) {
        const projectId = overrides?.projectId ?? this.getProjectId();
        if (projectId == null || !Number.isFinite(Number(projectId))) {
            throw new Error('mcp.execute: missing projectId');
        }
        const apiBase = this.getApiBase();
        const transport = overrides?.mcpUrl != null
            ? {
                mcpUrl: overrides.mcpUrl,
                cookieSessionMcp: overrides?.cookieSessionMcp === true,
            }
            : resolveSpaMcpTransport(Number(projectId), apiBase);
        const cookieSessionMcp = overrides?.cookieSessionMcp === true || transport.cookieSessionMcp;
        const token = overrides?.token ??
            (cookieSessionMcp ? '' : this.getToken() ?? resolveMcpAuthToken());
        if (!cookieSessionMcp && !token) {
            throw new Error('mcp.execute: missing token (set AGENTSTACK_API_KEY)');
        }
        return mcpExecute(steps, {
            token: token ?? '',
            projectId: Number(projectId),
            mcpUrl: overrides?.mcpUrl ?? transport.mcpUrl,
            cookieSessionMcp,
            idempotencyKey: overrides?.idempotencyKey,
            recipeId: overrides?.recipeId,
            recipeParams: overrides?.recipeParams,
            goal: overrides?.goal,
            focusNodeId: overrides?.focusNodeId,
            planExecuteMode: overrides?.planExecuteMode,
            executionIntent: overrides?.executionIntent,
            routedGoal: overrides?.routedGoal,
            observed: overrides?.observed,
            workflowRunId: overrides?.workflowRunId,
            density: overrides?.density,
            locale: overrides?.locale,
            stopOnError: overrides?.stopOnError,
            timeoutMs: overrides?.timeoutMs,
            maxAttempts: overrides?.maxAttempts,
            signal: overrides?.signal,
            async: overrides?.async,
            mcpTool: overrides?.mcpTool,
        });
    }
    async loginWithDeviceCode(opts) {
        return loginWithDeviceCodeForm({
            ...opts,
            apiBase: opts.apiBase ?? this.getApiBase(),
        });
    }
    /** Intent search — POST /mcp/discover/by_intent (REST, not JSON-RPC). */
    async discoverByIntent(intent, overrides) {
        const token = overrides?.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.discoverByIntent: missing token');
        const projectId = overrides?.projectId ?? this.getProjectId();
        if (projectId == null || !Number.isFinite(Number(projectId))) {
            throw new Error('mcp.discoverByIntent: missing projectId');
        }
        return mcpDiscoverByIntent(intent, {
            apiBase: this.getApiBase(),
            token,
            projectId: Number(projectId),
            locale: overrides?.locale,
        });
    }
    /** Capability context — GET /mcp/discovery. */
    async getDiscovery(overrides) {
        const token = overrides?.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.getDiscovery: missing token');
        const projectId = overrides?.projectId ?? this.getProjectId();
        return mcpGetDiscovery({
            apiBase: this.getApiBase(),
            token,
            ...(projectId != null ? { projectId: Number(projectId) } : {}),
            locale: overrides?.locale,
        });
    }
    async fetchActionsSummary() {
        return fetchMcpActionsSummary(this.getApiBase());
    }
    async listActions(overrides) {
        const token = overrides?.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.listActions: missing token');
        return mcpListActions({
            apiBase: overrides?.apiBase ?? this.getApiBase(),
            token,
            hot: overrides?.hot,
            sinceEtag: overrides?.sinceEtag,
            delta: overrides?.delta,
            locale: overrides?.locale,
        });
    }
    async refreshCatalogWithDelta(opts) {
        const token = opts.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.refreshCatalogWithDelta: missing token');
        return refreshMcpCatalogWithDelta({
            ...opts,
            apiBase: opts.apiBase ?? this.getApiBase(),
            token,
        });
    }
    async fetchAiPrompt(overrides) {
        const token = overrides?.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.fetchAiPrompt: missing token');
        return fetchMcpAiPrompt({
            apiBase: overrides?.apiBase ?? this.getApiBase(),
            token,
            mode: overrides?.mode,
        });
    }
    async listOrgans(overrides) {
        const token = overrides?.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.listOrgans: missing token');
        return mcpListOrgans({
            apiBase: overrides?.apiBase ?? this.getApiBase(),
            token,
            domain: overrides?.domain,
            kind: overrides?.kind,
        });
    }
    async runMcpCertificationRecipe(overrides) {
        const token = overrides?.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.runMcpCertificationRecipe: missing token');
        const projectId = overrides?.projectId ?? this.getProjectId();
        if (projectId == null || !Number.isFinite(Number(projectId))) {
            throw new Error('mcp.runMcpCertificationRecipe: missing projectId');
        }
        return runMcpCertificationRecipe({
            apiBase: overrides?.apiBase ?? this.getApiBase(),
            token,
            projectId: Number(projectId),
            idempotencyKey: overrides?.idempotencyKey,
            locale: overrides?.locale,
        });
    }
    async runMcpPlaybookRecipe(overrides) {
        const token = overrides?.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.runMcpPlaybookRecipe: missing token');
        const projectId = overrides?.projectId ?? this.getProjectId();
        const recipeId = overrides?.recipeId?.trim();
        if (projectId == null || !Number.isFinite(Number(projectId))) {
            throw new Error('mcp.runMcpPlaybookRecipe: missing projectId');
        }
        if (!recipeId)
            throw new Error('mcp.runMcpPlaybookRecipe: missing recipeId');
        return runMcpPlaybookRecipe({
            apiBase: overrides?.apiBase ?? this.getApiBase(),
            token,
            projectId: Number(projectId),
            recipeId,
            idempotencyKey: overrides?.idempotencyKey,
            recipeParams: overrides?.recipeParams,
            locale: overrides?.locale,
            async: overrides?.async,
            preflight: overrides?.preflight,
            timeoutMs: overrides?.timeoutMs,
        });
    }
    async runMcpTenantBusinessAssistantRecipe(overrides) {
        const token = overrides?.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.runMcpTenantBusinessAssistantRecipe: missing token');
        const projectId = overrides?.projectId ?? this.getProjectId();
        if (projectId == null || !Number.isFinite(Number(projectId))) {
            throw new Error('mcp.runMcpTenantBusinessAssistantRecipe: missing projectId');
        }
        return runMcpTenantBusinessAssistantRecipe({
            apiBase: overrides?.apiBase ?? this.getApiBase(),
            token,
            projectId: Number(projectId),
            idempotencyKey: overrides?.idempotencyKey,
            recipeParams: overrides?.recipeParams,
            locale: overrides?.locale,
        });
    }
    async fetchDiscoveryStatus(overrides) {
        const token = overrides?.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.fetchDiscoveryStatus: missing token');
        return fetchDiscoveryStatus({
            apiBase: overrides?.apiBase ?? this.getApiBase(),
            token,
            projectId: overrides?.projectId ?? this.getProjectId() ?? 1,
            locale: overrides?.locale,
        });
    }
    async fetchDiscoverySearch(q, overrides) {
        const token = overrides?.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.fetchDiscoverySearch: missing token');
        return fetchDiscoverySearch({
            apiBase: overrides?.apiBase ?? this.getApiBase(),
            token,
            projectId: overrides?.projectId ?? this.getProjectId() ?? 1,
            q,
            locale: overrides?.locale,
            limit: overrides?.limit,
        });
    }
    async preflight(overrides) {
        const token = overrides?.token ?? this.getToken() ?? resolveMcpAuthToken();
        if (!token)
            throw new Error('mcp.preflight: missing token');
        const projectId = overrides?.projectId ?? this.getProjectId();
        if (projectId == null || !Number.isFinite(Number(projectId))) {
            throw new Error('mcp.preflight: missing projectId');
        }
        return runMcpPreflight({
            apiBase: overrides?.apiBase ?? this.getApiBase(),
            token,
            projectId: Number(projectId),
            requiredCaps: overrides?.requiredCaps,
            locale: overrides?.locale,
        });
    }
}
