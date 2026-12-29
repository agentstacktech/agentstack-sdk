/**
 * Modern HTTP Client for AgentStack SDK
 * Features: retry, caching, interceptors, metrics, error handling
 *
 * **AbortSignal:** `RequestConfig.signal` is linked to the internal timeout
 * controller — React Query cancellation aborts the fetch without logging a false timeout.
 *
 * **React Query:** TanStack Query owns retry/backoff for server-state reads. Pass
 * `retry: { maxAttempts: 0 }` on SDK calls inside `queryFn` / `mutationFn` so transport
 * retries do not stack with Query retries. See `REACT_QUERY_TRANSPORT_RETRY`.
 *
 * **Deadline hint:** `X-Request-Timeout-Ms` is sent from the effective request timeout
 * for server `DeadlineMiddleware` alignment.
 */

import { SimpleEventEmitter } from '../utils/event-emitter';
import { logger } from '../utils/logger';
import { getOrCreateCorrelationIds } from '../utils/optrace';
import {
  maskSecretForLog,
  maskBearerAuthorizationForLog,
  maskHeaderValueForLog
} from '../utils/maskSecretForLog';
import { CircuitBreakerManager } from '../utils/CircuitBreaker';
import { AuthStateStore } from '../utils/auth-state';
import { RequestBatcher, setRequestBatchSecurityContext } from '../utils/request-batcher';
import { ProteinCache } from '../storage/protein-cache';
import { getStorageItem, setStorageItem, removeStorageItem } from '../utils/storage-utils';
import {
  readBrowserAccessToken,
  writeBrowserAccessToken,
  clearBrowserAccessTokenIfJtiPrefix,
} from '../utils/browserAccessToken';
import { AGENTSTACK_DEV_API_BASE } from '../config/agentstackEndpoints';
import { ECOSYSTEM_PROJECT_ID } from '../config/ecosystemProject';
import {
  isMissingAuthHeadersDetail,
  isTransientBrowserNetworkError,
  noteTransientNetworkError,
} from './networkErrors';
import {
  isTypedDna503Code,
  isTransportShed503Code,
  shouldPurgeClientSessionOnMiss,
  isProjectScopeContentionCode,
} from '../utils/classifyAuthFailure';
import {
  API_WARMING_UP_CODE,
  dispatchBackendReconnectingEvent,
  isApiWarmingUpError,
  isBackendReconnectingError,
  parseApiWarmingFromBody,
  warmingRetryDelayMs,
} from './apiWarming';
import { applyCsrfHeader, shouldIncludeCredentials } from '../security/csrf';
import { assertIntegratorMayCallAdminApi } from '../config/integratorScope';
import {
  normalizeProjectId,
  readProjectIdHeader,
  readProjectIdFromBrowserStorage,
  resolveEffectiveProjectId,
} from '../config/projectContext';
import { isSdkPublicRoute } from '../utils/publicRoutes';
import {
  jwtProjectIdFromToken,
  resolveRequestProjectContext,
} from './resolveRequestProjectContext';
import {
  isAdminScopedApiPath,
  isForeignProjectRequest,
  isNonSession401Path,
  isProjectOverviewApiPath,
  isUserScopedSessionPath,
  requestProjectId,
} from './routeScopeClassifier';
import {
  isAuthMintCredentialPath,
  isExpectedAuthMintPollResponse,
  isSessionAuthEndpoint,
  isSwitchProjectEndpoint,
} from './authEndpointClassifier';
import { attemptSavedCredentialRelogin } from './savedCredentialRelogin';
import {
  SDKConfig,
  RequestConfig,
  APIResponse,
  HTTPMethod,
  AgentStackError,
  BadRequestError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  RateLimitError,
  ServerError,
  ServerBusyError,
  TimeoutError,
  DemoReadOnlyError,
  BudgetExceededError,
  RetryConfig,
  CacheEntry,
  CacheConfig,
  SDKMetrics
} from '../types';

/** Use on SDK calls inside React Query `queryFn` / `mutationFn` — transport retry off. */
export const REACT_QUERY_TRANSPORT_RETRY: Partial<RetryConfig> = { maxAttempts: 0 };

/** Copy JSON-like query values so caller/interceptor references cannot change an in-flight request. */
function snapshotQueryParams<T>(params: T): T {
  const copies = new WeakMap<object, object>();

  const cloneValue = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') return value;

    const previous = copies.get(value);
    if (previous) return previous;

    if (Array.isArray(value)) {
      const copy: unknown[] = new Array(value.length);
      copies.set(value, copy);
      for (const key of Object.keys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor) continue;
        if ('value' in descriptor) descriptor.value = cloneValue(descriptor.value);
        Object.defineProperty(copy, key, descriptor);
      }
      return copy;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;

    const copy = Object.create(prototype) as Record<string, unknown>;
    copies.set(value, copy);
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor) continue;
      if ('value' in descriptor) descriptor.value = cloneValue(descriptor.value);
      Object.defineProperty(copy, key, descriptor);
    }
    return copy;
  };

  return cloneValue(params) as T;
}

const MUTATING_METHODS = new Set<HTTPMethod>([
  HTTPMethod.POST,
  HTTPMethod.PUT,
  HTTPMethod.PATCH,
  HTTPMethod.DELETE,
]);

/** Keys hoisted from the 2nd `get()` argument into {@link RequestConfig} (not query string). */
const HTTP_GET_OPTION_KEYS = new Set<string>([
  'skipBatching',
  'skipCache',
  'skipAuthStateCheck',
  'skipAuthCriticalDefer',
  'cookieSessionMcp',
  'signal',
  'timeout',
  'retry',
  'headers',
  'body',
  'idempotencyKey',
  'fetchPriority',
]);

/**
 * Normalizes the second argument of {@link HTTPClient.get}.
 * SDK modules historically pass Axios-style `{ params: flatQuery }`; `HTTPClient.get`
 * expects the **flat** query object as the second argument. When the object has a
 * single key `params` whose value is a plain object, unwrap it.
 *
 * Also unwraps `{ params: flat, skipBatching, ... }` when every other key is a known
 * {@link RequestConfig} field (fixes AgentCoin and similar modules passing options inline).
 *
 * @see repo.platform.sdk.gen1 — single transport contract, observability-friendly URLs.
 */
export function normalizeGetQueryArg(
  arg?: Record<string, any>,
): Record<string, any> | undefined {
  if (arg == null || typeof arg !== 'object' || Array.isArray(arg)) {
    return arg as Record<string, any> | undefined;
  }
  const keys = Object.keys(arg);
  if (
    keys.length === 1 &&
    keys[0] === 'params' &&
    arg.params != null &&
    typeof arg.params === 'object' &&
    !Array.isArray(arg.params)
  ) {
    return arg.params as Record<string, any>;
  }
  if (
    keys.includes('params') &&
    arg.params != null &&
    typeof arg.params === 'object' &&
    !Array.isArray(arg.params)
  ) {
    const rest = keys.filter((k) => k !== 'params');
    if (rest.length === 0 || rest.every((k) => HTTP_GET_OPTION_KEYS.has(k))) {
      const inner = { ...(arg.params as Record<string, any>) };
      for (const k of Object.keys(inner)) {
        if (inner[k] === undefined) {
          delete inner[k];
        }
      }
      return Object.keys(inner).length ? inner : undefined;
    }
  }
  return arg;
}

interface CacheWriteFence {
  invalidated: boolean;
  proteinCacheWrite?: Promise<void>;
}

interface RequestIdentityContext {
  authGeneration: number;
  hasBearer: boolean;
  userId?: number;
  projectScope: string;
  configuredProjectScope: string;
  switchGeneration: number;
}

interface RequestCredentials {
  authToken: string | null;
  apiKey: string | null;
}

interface ScopedRequestConfig extends RequestConfig {
  _requestIdentity?: RequestIdentityContext;
  _requestContextPrepared?: boolean;
}

export class HTTPClient extends SimpleEventEmitter {
  private config: Required<SDKConfig>;
  /** Max age for stale ETag entries kept for conditional GET (ms). */
  private static readonly STALE_ETAG_MAX_MS = 24 * 60 * 60 * 1000;

  private cache = new Map<string, CacheEntry<any>>();
  private metrics: SDKMetrics;
  private requestQueue = new Map<string, Promise<any>>();
  /** Active cacheable GETs, fenced by the same project/switch-aware key as the response caches. */
  private activeCacheWriteFences = new Map<string, Set<CacheWriteFence>>();
  private requestQueueTimestamps = new Map<string, number>(); // ✅ MEMORY LEAK FIX: Время создания запросов в очереди
  private circuitBreakers: CircuitBreakerManager; // v0.1.39: Safe State Machines!
  private authToken: string | null = null;
  private apiKey: string | null = null;
  /** Changes whenever credentials change; never contains credential material. */
  private authGeneration = 0;
  /** Credential snapshots stay private; request config/events carry only safe identity metadata. */
  private requestCredentials = new WeakMap<RequestIdentityContext, RequestCredentials>();
  private requestHeaders = new WeakMap<RequestIdentityContext, Record<string, string>>();
  /** Last seen auth:session epoch from ``X-AgentStack-Cache-Epoch`` (Scale CFD-02). */
  private cacheEpoch: string | null = null;
  /** API-key cache revision is a separate namespace from the session revision. */
  private apiKeyCacheEpoch: string | null = null;
  /** Workspace switch fence. In-flight requests keep the generation they started with. */
  private activeSwitchGeneration = 0;
  private static readonly CACHE_EPOCH_HEADER = 'X-AgentStack-Cache-Epoch';
  private static readonly API_KEY_CACHE_EPOCH_HEADER = 'X-AgentStack-Cache-Epoch-Auth-Api-Keys';
  private authStateStore: AuthStateStore;
  private isRefreshingToken: boolean = false; // Предотвращает бесконечные циклы refresh
  private purgeSessionInFlight = false;
  private refreshAttempts: number = 0; // Счетчик попыток refresh
  private urlRetryCounts = new Map<string, number>(); // Счетчик retry по URL
  private urlRetryDelays = new Map<string, number>(); // Задержки retry по URL
  private lastRetryTime = new Map<string, number>(); // Время последнего retry по URL
  private refreshRetryDepth = new Map<string, number>(); // Глубина рекурсии после refresh по URL (защита от бесконечных циклов)
  private requestBatcher?: RequestBatcher; // Батчер запросов
  private proteinCache?: ProteinCache; // Кеш белков (8DNA формат)
  
  // ✅ MEMORY LEAK FIX: Глобальная защита от конкурентных refresh
  private globalRefreshAttempts: number = 0; // Глобальный счетчик попыток refresh
  private globalRefreshAttemptsResetTime: number = 0; // Время сброса глобального счетчика
  private pendingRequestsDuringRefresh: Array<{
    config: RequestConfig;
    resolve: (value: APIResponse<any>) => void;
    reject: (error: any) => void;
    startTime: number;
  }> = []; // Очередь запросов, ожидающих завершения refresh
  private refreshLock: Promise<boolean> | null = null; // Lock для предотвращения конкурентных refresh
  private cleanupInterval: NodeJS.Timeout | null = null; // Интервал для периодической очистки
  private lastRefreshTime: number = 0; // Время последнего refresh (для защиты от слишком частых попыток)
  private refreshBlockedUntil: number = 0; // Время до которого refresh заблокирован
  /** Suppress session_expired after login while stale in-flight 401s may still land. */
  private postLoginGraceUntil: number = 0;
  /** Floor iat from successful mint — block LS resurrect of older JTIs during grace (E1b-03). */
  private mintFloorIat: number = 0;
  /** Post-login grace covers slow mint (server p95 can be 15–45s). Plan P2. */
  static readonly POST_LOGIN_GRACE_MS = 60_000;
  private globalRefreshDepth: number = 0; // ✅ MEMORY LEAK FIX: Глобальная глубина рекурсии refresh
  
  // ✅ MEMORY LEAK FIX: Константы для ограничения накопления запросов
  private static readonly MAX_PENDING_REQUESTS = 50; // Максимальный размер очереди ожидающих запросов
  private static readonly PENDING_REQUEST_TIMEOUT = 30 * 1000; // 30 секунд - таймаут для старых запросов
  private static readonly MAX_RETRY_RECURSION_DEPTH = 3; // Максимальная глубина рекурсии при retry
  private static readonly MAX_RETRY_MAP_SIZE = 1000; // Максимальный размер retry Maps перед принудительной очисткой
  
  // ✅ MEMORY LEAK FIX: Счетчик глубины рекурсии для retryPendingRequests
  private retryRecursionDepth: number = 0;

  constructor(config: SDKConfig, authStateStore?: AuthStateStore) {
    super();
    
    this.config = {
      timeout: 30000,
      retryAttempts: 3,
      retryDelay: 1000,
      enableCaching: true,
      enableMetrics: true,
      demoMode: false,
      defaultHeaders: {},
      requestInterceptor: (config: RequestConfig) => config,
      responseInterceptor: (response: any) => response,
      errorInterceptor: (error: any) => error,
      
      // Neural Architecture конфигурация
      neural: {
        cache: {
          enabled: true,
          ttl: 300,
          maxSize: 1000
        },
        events: {
          enabled: true,
          bufferSize: 10000
        }
      },
      
      // Retry конфигурация
      retry: {
        attempts: 3,
        delay: 1000,
        backoff: 'exponential'
      },
      
      // Cache конфигурация
      cache: {
        enabled: true,
        ttl: 300
      },
      
      // Logging конфигурация
      logging: {
        level: 'info',
        enabled: true
      },
      
      ...config,
      // Ensure baseUrl is set from apiBase with /api suffix
      // Add /api if not already present
      // ✅ CRITICAL FIX: In production, always use full URL with host and port
      baseUrl: (() => {
        const base = (config.apiBase || config.baseUrl || '').trim();
        if (!base) {
          if (typeof window !== 'undefined') {
            const isProduction = window.location.protocol === 'https:' ||
                                !window.location.hostname.includes('localhost');
            if (isProduction) {
              const finalBaseUrl = `${window.location.origin}/api`;
              logger.warn('⚠️ HTTPClient: apiBase is empty in production, using same-origin fallback:', {
                finalBaseUrl,
                origin: window.location.origin
              });
              return finalBaseUrl;
            }
          }
          return AGENTSTACK_DEV_API_BASE;
        }
        // Remove trailing slash
        const cleanBase = base.replace(/\/$/, '');
        // Check if /api is already present
        let finalBaseUrl: string;
        if (cleanBase.endsWith('/api')) {
          finalBaseUrl = cleanBase;
        } else {
          finalBaseUrl = `${cleanBase}/api`;
        }
        
        // Only restore port 8000 when the passed apiBase explicitly had :8000 (don't override same-origin)
        if (cleanBase.includes(':8000') && !finalBaseUrl.includes(':8000')) {
          try {
            const urlObj = new URL(finalBaseUrl);
            urlObj.port = '8000';
            finalBaseUrl = urlObj.toString().replace(/\/$/, '');
            logger.debug('🔍 HTTPClient: Port 8000 restored in baseUrl construction', {
              restored: finalBaseUrl
            });
          } catch (e) {
            if (finalBaseUrl.includes('://') && !finalBaseUrl.match(/:\d+/)) {
              finalBaseUrl = finalBaseUrl.replace(/(https?:\/\/[^\/]+)/, '$1:8000');
            }
          }
        }
        
        logger.debug('🔍 HTTPClient baseUrl construction:', {
          originalBase: base,
          cleanBase,
          finalBaseUrl,
          hasPort: finalBaseUrl.includes(':8000')
        });

        /** Same-origin and mobile WebViews: relative `/api` must become absolute for fetch(). */
        if (typeof window !== 'undefined' && finalBaseUrl.startsWith('/')) {
          try {
            return new URL(finalBaseUrl, window.location.origin).href.replace(/\/$/, '');
          } catch {
            /* keep finalBaseUrl */
          }
        }

        return finalBaseUrl;
      })(),
      apiBase: (() => {
        const base = (config.apiBase || config.baseUrl || '').trim();
        if (!base) {
          const rel = '/api';
          if (typeof window !== 'undefined') {
            try {
              return new URL(rel, window.location.origin).href.replace(/\/$/, '');
            } catch {
              return rel;
            }
          }
          return rel;
        }
        // Remove trailing slash
        const cleanBase = base.replace(/\/$/, '');
        let api: string;
        if (cleanBase.endsWith('/api')) {
          api = cleanBase;
        } else {
          api = `${cleanBase}/api`;
        }
        if (typeof window !== 'undefined' && api.startsWith('/')) {
          try {
            return new URL(api, window.location.origin).href.replace(/\/$/, '');
          } catch {
            return api;
          }
        }
        return api;
      })(),
      apiKey: config.apiKey || '',
      projectId: config.projectId || 0,
      modules: config.modules ?? {},
      // Batching defaults (host may omit these; Required<SDKConfig> needs concrete numbers)
      maxBatchWaitMs: config.maxBatchWaitMs ?? 220,
      batchTimeout: config.batchTimeout ?? 50,
      maxBatchSize: config.maxBatchSize ?? 50,
      enableBatching: config.enableBatching !== false,
      shouldDeferBatchUrl: config.shouldDeferBatchUrl ?? (() => false),
      sdkAudience: config.sdkAudience ?? 'integrator',
      sandboxEnv: config.sandboxEnv ?? '',
      aiTimeout: config.aiTimeout ?? 180_000,
      skipStorageTokenHydration: config.skipStorageTokenHydration ?? false,
    } as Required<SDKConfig>;

    this.metrics = this.initializeMetrics();
    this.authStateStore = authStateStore || new AuthStateStore();

    // Initialize circuit breakers — open briefly after repeated 502/timeout (auth resilience P4).
    this.circuitBreakers = new CircuitBreakerManager({
      maxFailures: 5,
      resetTimeout: 5_000,
      maxResetTimeout: 15_000,
    });
    
    // Initialize request batcher (optional, enabled by default)
    if (this.config.enableBatching !== false) {
      this.requestBatcher = new RequestBatcher(
        this.config.baseUrl,
        async () => {
          if (this.config.requestInterceptor) {
            await this.config.requestInterceptor({
              url: '/api/batch',
              method: HTTPMethod.POST,
              headers: {},
              skipAuthStateCheck: true,
              skipBatching: true,
            });
          }
          return this.buildHeaders({}, '/api/batch');
        },
        {
          batchTimeout: this.config.batchTimeout,
          maxBatchSize: this.config.maxBatchSize,
          maxBatchWaitMs: this.config.maxBatchWaitMs,
          shouldDeferFlush: () =>
            this.isInAuthCriticalSection() || this.isInPostLoginGrace(),
        }
      );
    }
    
    // Initialize protein cache (optional, enabled by default)
    if ((this.config as any).enableProteinCache !== false) {
      this.proteinCache = new ProteinCache({
        defaultTTL: (this.config as any).proteinCacheTTL || 300000 // 5 минут по умолчанию
      });
    }
    
    // ✅ MEMORY LEAK FIX: Инициализация периодической очистки Maps
    this.startCleanupInterval();
    
    // ✅ CRITICAL FIX: Автоматически загружаем токены из localStorage при инициализации
    // Это критично для восстановления сессии после перезагрузки страницы
    if (typeof window !== 'undefined') {
      this.refreshTokensFromStorage();
      this.syncProjectIdFromConfigOrStorage();
    } else {
      const pid = normalizeProjectId(this.config.projectId);
      if (pid) this.applyProjectId(pid, false);
    }
  }

  /** Align `config.projectId` with constructor value or persisted session. */
  private syncProjectIdFromConfigOrStorage(): void {
    const effective = resolveEffectiveProjectId(this.config.projectId);
    if (effective) {
      this.applyProjectId(effective);
    }
  }

  /** Apply every runtime project change through the same request/cache fence. */
  private applyProjectId(projectId: unknown, fence = true): void {
    const pid = normalizeProjectId(projectId);
    if (!pid) return;
    const previous = normalizeProjectId(this.config.projectId);
    this.config.projectId = pid;
    if (fence && previous !== pid) this.bumpActiveSwitchGeneration();
  }
  
  // ✅ MEMORY LEAK FIX: Запуск периодической очистки
  private startCleanupInterval(): void {
    // Очистка каждые 5 минут
    if (typeof window !== 'undefined') {
      this.cleanupInterval = setInterval(() => {
        this.cleanupStaleRetryEntries();
      }, 5 * 60 * 1000); // 5 минут
    }
  }
  
  // ✅ MEMORY LEAK FIX: Остановка периодической очистки
  public stopCleanupInterval(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
      logger.debug('HTTPClient cleanup interval stopped');
    }
  }

  // ============================================================================
  // Public API Methods
  // ============================================================================

  /**
   * GET with optional query string.
   * @param query Query parameters: either a **flat** object (`{ project_id: 1 }`) or
   *   Axios-style `{ params: { project_id: 1 } }` (normalized automatically).
   *   Request flags (`skipBatching`, `skipCache`, `signal`, …) may appear on this object;
   *   they are hoisted into the request config and never sent as query params.
   * @param options Extra request options (e.g. `skipCache`, `signal`). If `options.params`
   *   is set, it overrides `query` after normalization (legacy merge order).
   */
  async get<T = any>(
    url: string,
    query?: Record<string, any>,
    options?: Partial<RequestConfig>,
  ): Promise<APIResponse<T>> {
    const q: Record<string, any> =
      query != null && typeof query === 'object' && !Array.isArray(query) ? { ...query } : {};
    const hoisted: Partial<RequestConfig> = {};
    for (const k of HTTP_GET_OPTION_KEYS) {
      if (k in q) {
        (hoisted as any)[k] = (q as any)[k];
        delete (q as any)[k];
      }
    }
    const normalized = normalizeGetQueryArg(Object.keys(q).length ? q : undefined);
    return this.request<T>({
      url,
      method: HTTPMethod.GET,
      params: normalized,
      ...hoisted,
      ...options,
    });
  }

  async post<T = any>(url: string, data?: any, options?: Partial<RequestConfig>): Promise<APIResponse<T>> {
    return this.request<T>({
      url,
      method: HTTPMethod.POST,
      body: data,
      ...options
    });
  }

  async put<T = any>(url: string, data?: any, options?: Partial<RequestConfig>): Promise<APIResponse<T>> {
    return this.request<T>({
      url,
      method: HTTPMethod.PUT,
      body: data,
      ...options
    });
  }

  async patch<T = any>(url: string, data?: any, options?: Partial<RequestConfig>): Promise<APIResponse<T>> {
    return this.request<T>({
      url,
      method: HTTPMethod.PATCH,
      body: data,
      ...options
    });
  }

  async delete<T = any>(url: string, options?: Partial<RequestConfig>): Promise<APIResponse<T>> {
    return this.request<T>({
      url,
      method: HTTPMethod.DELETE,
      ...options
    });
  }

  /** API origin without the `/api` suffix (WebSocket ticket URLs). */
  getApiOrigin(): string {
    const base = (this.config.apiBase || this.config.baseUrl || '').trim().replace(/\/$/, '');
    return base.replace(/\/api\/?$/, '');
  }

  // ============================================================================
  // Core Request Method
  // ============================================================================

  async request<T = any>(config: Partial<RequestConfig>): Promise<APIResponse<T>> {
    const startTime = Date.now();
    const requestConfig = this.buildRequestConfig(config) as ScopedRequestConfig;
    const entryIdentity = {
      authGeneration: this.authGeneration,
      hasBearer: Boolean(this.authToken?.trim()),
      userId: this.userIdFromToken(this.authToken),
      requestProjectHeader: readProjectIdHeader(requestConfig.headers),
      switchGeneration: this.activeSwitchGeneration,
      configuredProjectScope: this.configuredProjectScope(),
    };

    const url = requestConfig.url || '';
    const pathOnly = url.split('?')[0] || '';
    assertIntegratorMayCallAdminApi(this.config, pathOnly);

    // Identity PAT and /users/me — never batch/cache; a 401 must not deadlock the shell.
    if (isNonSession401Path(url) || isNonSession401Path(pathOnly)) {
      requestConfig.skipCache = true;
      requestConfig.skipBatching = true;
      if (this.authToken || this.apiKey) {
        requestConfig.skipAuthStateCheck = true;
        requestConfig.skipAuthCriticalDefer = true;
      }
    }

    // ✅ Philosophy: No-cache for admin/builder settings and highly user-specific GETs
    const isSessionsPath =
      pathOnly === '/sessions' || pathOnly.startsWith('/sessions/');
    const isUserStorageGet =
      requestConfig.method === HTTPMethod.GET &&
      // Covers /storage/files, /storage/temp, /storage/quota, /admin/storage/*, etc.
      (pathOnly.includes('/storage/') || pathOnly.includes('/admin/storage/'));
    if (isUserStorageGet) {
      requestConfig.skipCache = true;
      requestConfig.skipBatching = true;
    }
    if (
      url.includes('/auth/settings') ||
      url.includes('/ai-builder/') ||
      url.includes('/projects/1') ||
      url.includes('/diagnostics/') ||
      // User-specific profile & profile-data (avatar, bio, etc.) must not be served stale
      // from in-memory ETag cache or ProteinCache after mutations (e.g. POST /profile/avatar).
      url.includes('/profile') ||
      // Project-scoped hubs: DNA/config writes must not read stale GET cache on refetch.
      pathOnly.includes('/hosting') ||
      url.includes('/hosting') ||
      pathOnly.includes('/knowledge') ||
      url.includes('/knowledge') ||
      pathOnly.includes('/integrations') ||
      url.includes('/integrations') ||
      pathOnly.includes('/support') ||
      url.includes('/support/inbox') ||
      pathOnly.includes('/data-access/') ||
      pathOnly.includes('/generations') ||
      url.includes('/generations') ||
      pathOnly.includes('/webhooks') ||
      url.includes('/webhooks') ||
      (pathOnly.includes('/agents') && requestConfig.method === HTTPMethod.GET) ||
      (url.includes('/agents') && requestConfig.method === HTTPMethod.GET) ||
      url.includes('/auth/profile-data') ||
      url.includes('/auth/me') ||
      url.includes('/auth/2fa-status') ||
      isSessionsPath ||
      // Web Push readiness / VAPID key must never be stale (ops add keys; old null breaks subscribe).
      url.includes('/api/push/') ||
      pathOnly.includes('/dna/data_projects_8dna') ||
      pathOnly.includes('/dna/entities/stats') ||
      pathOnly.includes('/admin/data/')
    ) {
      requestConfig.skipCache = true;
    }
    if (
      pathOnly.includes('/dna/data_projects_8dna') ||
      pathOnly.includes('/dna/entities/stats') ||
      pathOnly.includes('/admin/data/')
    ) {
      requestConfig.skipBatching = true;
    }
    if (
      url.includes('/auth/me') ||
      url.includes('/auth/settings/get') ||
      url.includes('/diagnostics/')
    ) {
      requestConfig.skipBatching = true;
    }
    if (
      requestConfig.method === HTTPMethod.GET &&
      !requestConfig.skipBatching &&
      this.config.shouldDeferBatchUrl?.(pathOnly)
    ) {
      requestConfig.skipBatching = true;
    }

    // Z7 / Pass 11 AuthCriticalSection: defer non-auth noise (pool relief; $0 server).
    const oauthAuthorizePath = /\/oauth2\/providers\/[^/]+\/authorize(?:\?|$)/i.test(pathOnly);
    const oauthCallbackPath = /\/auth\/oauth\/callback\//i.test(pathOnly);
    const loginSurfaceOAuth =
      oauthAuthorizePath ||
      oauthCallbackPath ||
      pathOnly.includes('/api/oauth2/providers') ||
      isAuthMintCredentialPath(pathOnly);
    if (
      this.isInAuthCriticalSection() &&
      !requestConfig.skipAuthCriticalDefer &&
      !loginSurfaceOAuth &&
      (pathOnly.includes('/telemetry/') ||
        pathOnly.includes('/api/telemetry/') ||
        pathOnly.includes('/oauth2/connected') ||
        pathOnly.includes('/auth/oauth/providers/connected') ||
        pathOnly.includes('/seo') ||
        pathOnly.includes('/social/') ||
        pathOnly.includes('/api/projects'))
    ) {
      const err = new Error('Request deferred: auth critical section');
      (err as Error & { name: string; code?: string }).name = 'AbortError';
      (err as Error & { code?: string }).code = 'auth_critical_defer';
      throw err;
    }

    // ✅ MEMORY LEAK FIX: Проверяем, не заблокирован ли refresh - если да, блокируем новые запросы
    const now = Date.now();
    if (this.refreshBlockedUntil > now && !requestConfig.skipAuthStateCheck) {
      const remainingMs = this.refreshBlockedUntil - now;
      logger.warn(`🚫 Request blocked: token refresh is blocked for ${remainingMs}ms more: ${requestConfig.url || 'unknown'}`);
      const error = new UnauthorizedError(`Token refresh blocked - too many failed attempts. Please try again in ${Math.ceil(remainingMs / 1000)} seconds`);
      this.emit('auth:blocked-request', {
        reason: 'refresh_blocked',
        config: this.sanitizeRequestConfig(requestConfig),
      });
      throw error;
    }

    // Auth state guard: block requests when not authenticated (unless skipAuthStateCheck)
    const authState = this.authStateStore.getState();
    const hasToken = !!this.authToken;
    const hasApiKey = !!this.apiKey;
    
    logger.debug('🔍 HTTPClient.request - Auth check', {
      url: requestConfig.url,
      method: requestConfig.method,
      authState: authState,
      hasToken: hasToken,
      tokenLength: this.authToken?.length || 0,
      hasApiKey: hasApiKey,
      apiKeyLength: this.apiKey?.length || 0,
      skipAuthStateCheck: requestConfig.skipAuthStateCheck,
      refreshBlockedUntil: this.refreshBlockedUntil > now ? this.refreshBlockedUntil - now : 0
    });
    
    if (!requestConfig.skipAuthStateCheck) {
      if (authState !== 'authenticated') {
        logger.warn('❌ HTTPClient.request - Request blocked by auth state', {
          url: requestConfig.url,
          method: requestConfig.method,
          authState: authState,
          hasToken: hasToken,
          hasApiKey: hasApiKey
        });
        const error = new UnauthorizedError(`Request blocked: auth state = ${authState}`);
        this.emit('auth:blocked-request', {
          state: authState,
          config: this.sanitizeRequestConfig(requestConfig),
        });
        throw error;
      }
    }

    // ✅ CRITICAL FIX: Check protein cache first (8DNA format) for GET requests
    let activeConfig: ScopedRequestConfig = requestConfig;
    if (this.config.requestInterceptor) {
      const interceptedConfig = await this.config.requestInterceptor(requestConfig);
      activeConfig = {
        ...interceptedConfig,
        params: snapshotQueryParams(interceptedConfig.params),
      } as ScopedRequestConfig;
    }
    if (
      entryIdentity.switchGeneration !== this.activeSwitchGeneration ||
      entryIdentity.configuredProjectScope !== this.configuredProjectScope()
    ) {
      throw this.createStaleRequestIdentityError(entryIdentity);
    }
    const resolvedProjectHeader = readProjectIdHeader(activeConfig.headers);
    const normalizeHeaderScope = (value: string | null | undefined) =>
      value == null ? undefined : normalizeProjectId(value)?.toString() ?? `invalid:${value}`;
    if (
      entryIdentity.requestProjectHeader != null &&
      normalizeHeaderScope(entryIdentity.requestProjectHeader) !==
      normalizeHeaderScope(resolvedProjectHeader)
    ) {
      throw this.createStaleProjectScopeError();
    }
    const identity = this.captureRequestIdentity(activeConfig);
    this.assertRequestIdentityCurrent(identity);
    if (
      (entryIdentity.userId !== undefined && identity.userId !== entryIdentity.userId) ||
      (entryIdentity.hasBearer &&
        entryIdentity.userId === undefined &&
        entryIdentity.authGeneration !== identity.authGeneration)
    ) {
      throw this.createStaleRequestIdentityError(entryIdentity);
    }
    activeConfig._requestIdentity = identity;
    activeConfig._requestContextPrepared = true;
    const cacheKey = this.getCacheKey(activeConfig, identity);

    if (activeConfig.method === HTTPMethod.GET &&
        this.config.enableCaching && 
        !activeConfig.skipCache &&
        identity.userId !== undefined &&
        this.proteinCache) {
      try {
        // Создать queryKey из URL и параметров
        const queryKey = this.buildQueryKey(activeConfig, identity);
        const cached = await this.proteinCache.get<T>(queryKey);
        this.assertRequestIdentityCurrent(identity);
        
        if (cached !== null) {
          // Преобразовать в APIResponse формат
          const response: APIResponse<T> = {
            data: cached,
            status: 200,
            headers: {},
            duration: Date.now() - startTime,
            timestamp: Date.now()
          };
          
          this.updateMetrics('cached', Date.now() - startTime);
          this.emit('request:cached', { config: this.sanitizeRequestConfig(activeConfig), data: response });
        this.assertRequestIdentityCurrent(identity);
          return response;
        }
      } catch (error) {
        this.assertRequestIdentityCurrent(identity);
        logger.warn('Error checking protein cache:', error);
        // Продолжить с обычным кешем
      }
    }

    // Check in-memory cache for GET requests (fallback)
    if (activeConfig.method === HTTPMethod.GET && this.config.enableCaching && !activeConfig.skipCache) {
      const cached = this.getFromCache<T>(cacheKey);
      if (cached) {
        this.assertRequestIdentityCurrent(identity);
        this.updateMetrics('cached', Date.now() - startTime);
        this.emit('request:cached', { config: this.sanitizeRequestConfig(activeConfig), data: cached });
        this.assertRequestIdentityCurrent(identity);
        return cached;
      }
    }

    // Check for duplicate requests
    if (this.requestQueue.has(cacheKey)) {
      const sharedResponse = await this.requestQueue.get(cacheKey)!;
      this.assertRequestIdentityCurrent(identity);
      return sharedResponse;
    }

    const shouldCacheGet =
      activeConfig.method === HTTPMethod.GET &&
      this.config.enableCaching &&
      !activeConfig.skipCache;

    // ✅ CRITICAL FIX: Use request batcher if enabled and request is batchable
    // Never batch skipCache GETs (profile, /auth/me, sessions, etc.) — batch path must not
    // substitute or reorder user-specific responses.
    const hasBearer = identity.hasBearer;
    const isBatchable = activeConfig.method === HTTPMethod.GET &&
                       hasBearer &&
                       !this.isInAuthCriticalSection() &&
                       !this.isInPostLoginGrace() &&
                       !activeConfig.skipCache &&
                       !activeConfig.skipBatching &&
                       this.requestBatcher &&
                       !activeConfig.headers?.['X-No-Batch'];

    const cacheWriteFence = shouldCacheGet
      ? this.beginCacheWriteFence(cacheKey)
      : undefined;
    
    if (isBatchable) {
      // Use batcher for GET requests
      const requestPromise = (async () => {
        try {
          const uniqueId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
          const batcherConfig = {
            id: uniqueId,
            method: activeConfig.method,
            url: activeConfig.url,
            headers: activeConfig.headers,
            params: activeConfig.params,
            // RequestBatcher only sees sub-request headers. Preserve the SDK's
            // effective default project scope without changing the wire headers.
            dedupeProjectScope: identity.projectScope,
            dedupeSwitchGeneration: identity.switchGeneration,
            signal: activeConfig.signal,
          };
          setRequestBatchSecurityContext(batcherConfig, {
            dedupeAuthScope: `user:${identity.userId ?? 'unknown'}:auth:${identity.authGeneration}`,
            authHeaders: this.buildBatchHeaders(identity),
          });
          
          const batchedData = await this.requestBatcher!.add(batcherConfig);
          
          // Transform batched response to APIResponse format
          return {
            data: batchedData,
            status: 200,
            headers: {},
            duration: Date.now() - startTime,
            timestamp: Date.now()
          } as APIResponse<T>;
        } catch (error) {
          if (
            !this.isRequestIdentityCurrent(identity) ||
            (error as { code?: string })?.code === 'request_batch_cleared'
          ) {
            throw this.isRequestIdentityCurrent(identity)
              ? error
              : this.createStaleRequestIdentityError(identity);
          }
          // Fallback to normal request if batching fails (404 on /api/batch, rate limits, etc.)
          logger.debug('Batch request failed, falling back to normal request', error);
          return this.executeRequest<T>(activeConfig, startTime);
        }
      })();
      
      // ✅ MEMORY LEAK FIX: Сохраняем время создания запроса
      this.requestQueue.set(cacheKey, requestPromise);
      this.requestQueueTimestamps.set(cacheKey, Date.now());
      
      try {
        const response = await requestPromise;
        this.assertRequestIdentityCurrent(identity);
        
      // Cache successful GET responses
      if (shouldCacheGet) {
        await this.publishCachedGet(cacheKey, activeConfig, response, cacheWriteFence!, identity);
          this.assertRequestIdentityCurrent(identity);
        // ✅ CRITICAL FIX: Also save to protein cache
      }
        
      return response;
    } finally {
      // ✅ MEMORY LEAK FIX: Удаляем запрос и его timestamp
      if (this.requestQueue.get(cacheKey) === requestPromise) {
        this.requestQueue.delete(cacheKey);
        this.requestQueueTimestamps.delete(cacheKey);
      }
      this.releaseCacheWriteFence(cacheKey, cacheWriteFence);
    }
  }

  // Create request promise (normal flow)
    const requestPromise = this.executeRequest<T>(activeConfig, startTime);
    // ✅ MEMORY LEAK FIX: Сохраняем время создания запроса
    this.requestQueue.set(cacheKey, requestPromise);
    this.requestQueueTimestamps.set(cacheKey, Date.now());

    try {
      const response = await requestPromise;
      this.assertRequestIdentityCurrent(identity);
      
      // Cache successful GET responses
      if (shouldCacheGet) {
        await this.publishCachedGet(cacheKey, activeConfig, response, cacheWriteFence!, identity);
          this.assertRequestIdentityCurrent(identity);
      // ✅ CRITICAL FIX: Also save to protein cache
      }

      return response;
    } finally {
      // ✅ MEMORY LEAK FIX: Удаляем запрос и его timestamp
      if (this.requestQueue.get(cacheKey) === requestPromise) {
        this.requestQueue.delete(cacheKey);
        this.requestQueueTimestamps.delete(cacheKey);
      }
      this.releaseCacheWriteFence(cacheKey, cacheWriteFence);
    }
  }

  // ============================================================================
  // Request Execution
  // ============================================================================

  private async executeRequest<T>(config: RequestConfig, startTime: number): Promise<APIResponse<T>> {
    const retryConfig = this.buildRetryConfig(config.retry);
    let lastError: Error = new Error('Unknown error');
    /** Deploy warm-up can exceed default 3 attempts (Retry-After ≈ 5s × N). */
    let maxAttempts = retryConfig.maxAttempts;
    let sawWarming = false;

    for (let attempt = 0; attempt <= maxAttempts; attempt++) {
      try {
        const response = await this.makeHTTPRequest<T>(config);
        const duration = Date.now() - startTime;

        this.updateMetrics('successful', duration);
        this.emit('request:success', {
          config: this.sanitizeRequestConfig(config),
          response,
          duration,
        });

        return {
          ...response,
          duration,
          timestamp: Date.now()
        };
      } catch (error) {
        lastError = error as Error;

        if (isApiWarmingUpError(error) && !sawWarming) {
          sawWarming = true;
          // Respect explicit maxAttempts: 0 (React Query transport); otherwise allow warm-up soak.
          if (retryConfig.maxAttempts > 0) {
            maxAttempts = Math.max(maxAttempts, 8);
          }
        }

        // Don't retry certain errors
        if (
          this.shouldNotRetry(error as AgentStackError, config) ||
          attempt === maxAttempts
        ) {
          break;
        }

        const delay = isApiWarmingUpError(error)
          ? warmingRetryDelayMs(error, this.calculateRetryDelay(attempt, retryConfig))
          : this.calculateRetryDelay(attempt, retryConfig);
        await this.delay(delay);

        this.emit('request:retry', {
          config: this.sanitizeRequestConfig(config),
          attempt: attempt + 1,
          delay,
          error,
        });
      }
    }

    const duration = Date.now() - startTime;
    this.updateMetrics('failed', duration);
    this.emit('request:error', {
      config: this.sanitizeRequestConfig(config),
      error: lastError || new Error('Unknown error'),
      duration,
    });

    throw lastError || new Error('Unknown error');
  }

  private async makeHTTPRequest<T>(config: RequestConfig): Promise<APIResponse<T>> {
    /**
     * Philosophy v0.1.40: Horizontal Gene Transfer!
     * Philosophy v0.1.39: Circuit Breaker protection!
     * 
     * Gene Source: Industry best practices
     * Adaptation: Integrated seamlessly!
     */
    
    // Apply request interceptor (skip when session bridge already ran in request()).
    const scopedConfig = config as ScopedRequestConfig;
    const identity = scopedConfig._requestIdentity;
    if (identity) this.assertRequestIdentityCurrent(identity);
    const interceptedConfig = scopedConfig._requestContextPrepared || config._sessionOsBridged
      ? config
      : this.config.requestInterceptor
        ? await this.config.requestInterceptor(config)
        : config;
    if (identity) this.assertRequestIdentityCurrent(identity);

    // Build URL with query parameters
    const url = this.buildURL(interceptedConfig.url, interceptedConfig.params);
    
    // Build headers
    const capturedHeaders = identity ? this.requestHeaders.get(identity) : undefined;
    const headers = capturedHeaders
      ? { ...capturedHeaders }
      : this.buildHeaders(interceptedConfig.headers, url, interceptedConfig);

    const effectiveTimeout =
      interceptedConfig.timeout ??
      (interceptedConfig.useAiTimeout
        ? this.config.aiTimeout ?? 180_000
        : this.config.timeout);
    if (effectiveTimeout != null && effectiveTimeout > 0) {
      headers['X-Request-Timeout-Ms'] = String(effectiveTimeout);
    }
    if (
      interceptedConfig.idempotencyKey &&
      MUTATING_METHODS.has(interceptedConfig.method)
    ) {
      headers['Idempotency-Key'] = interceptedConfig.idempotencyKey;
    }

    if (
      interceptedConfig.method === HTTPMethod.GET &&
      this.config.enableCaching &&
      !interceptedConfig.skipCache
    ) {
      const cacheKey = this.getCacheKey(interceptedConfig);
      const entry = this.cache.get(cacheKey);
      if (entry?.etag) {
        headers['If-None-Match'] = entry.etag;
      }
    }
    
    // Circuit breaker key (v0.1.39: Per-endpoint isolation!)
    const circuitKey = `${interceptedConfig.method}:${url}`;
    const run = (): Promise<APIResponse<T>> => {
      if (identity) this.assertRequestIdentityCurrent(identity);
      return this._executeRequest<T>(url, headers, interceptedConfig);
    };
    // Identity PAT and /users/me: never fail-closed behind CB. Edge 444 / SW abort
    // was wrapping as Network error and locking Profile → API keys (G-A159).
    // A resource 401 must not open the shell refresh lock.
    if (
      isNonSession401Path(url) ||
      isNonSession401Path(interceptedConfig.url || '')
    ) {
      return run();
    }

    // Execute through circuit breaker! (v0.1.40: Gene acquired!)
    return this.circuitBreakers.execute(circuitKey, run);
  }
  
  public setAuthToken(token: string | null): void {
    // Validate and clean token
    let cleanToken: string | null = null;
    if (token && typeof token === 'string') {
      cleanToken = token.trim()
        .replace(/^[,\s\n\r]+/g, '') // Remove leading commas, spaces, newlines
        .replace(/[,\s\n\r]+$/g, '')  // Remove trailing commas, spaces, newlines
        .replace(/\s+/g, '');         // Remove all internal whitespace
      
      // ✅ CRITICAL: Remove prefix pattern "number:number:" if present (e.g., "4:1:eyJ...")
      // Tokens should be pure JWT format without prefixes
      cleanToken = cleanToken.replace(/^\d+:\d+:/, '');
    }
    
    const isValidToken = cleanToken && cleanToken.length > 0;

    if (isValidToken && this.mintFloorIat > 0) {
      const candIat = Number(HTTPClient.jwtClaim(cleanToken || '', 'iat')) || 0;
      if (candIat > 0 && candIat < this.mintFloorIat) {
        logger.debug('setAuthToken skipped: JWT iat below mint floor', {
          candIat,
          mintFloorIat: this.mintFloorIat,
        });
        return;
      }
    }

    // ✅ CRITICAL: Check if token changed - if so, clear cache to prevent loading wrong user's data
    const tokenChanged = this.authToken !== (isValidToken ? cleanToken : null);
    
    if (tokenChanged) {
      this.authGeneration += 1;
      logger.debug('🔄 Auth token changed, clearing HTTPClient cache to prevent loading wrong user data');
      this.clearCache();
    }

    logger.debug('🔑 SDK setAuthToken called:', {
      hasToken: !!token,
      tokenLength: token?.length || 0,
      cleanTokenLength: cleanToken?.length || 0,
      isValidToken: isValidToken,
      tokenChanged: tokenChanged,
      tokenPreview: token ? maskSecretForLog(token) : 'null',
      cleanTokenPreview: cleanToken ? maskSecretForLog(cleanToken) : 'null'
    });

    this.authToken = isValidToken ? cleanToken : null;

    if (!isValidToken) {
      this.postLoginGraceUntil = 0;
      this.mintFloorIat = 0;
    }

    // If we acquired a token, align SDK auth state so skipAuthStateCheck:false requests
    // (non-social paths) are not stuck after session_expired until the SPA calls login().
    if (isValidToken) {
      const state = this.authStateStore.getState();
      if (
        state === 'unauthenticated' ||
        state === 'authenticating' ||
        state === 'session_expired'
      ) {
        this.authStateStore.setState({
          state: 'authenticated',
          reason: 'refresh_success', // token present at bootstrap / recovery
          tokens: {
            accessToken: this.authToken,
            apiKey: this.apiKey,
            projectId: this.config.projectId
          }
        });
      }
    }
  }


  public getAuthToken(): string | null {
    return this.authToken;
  }

  /** Active X-Project-ID header source (mint pid after login). */
  public getProjectId(): number | string | undefined {
    return this.config.projectId;
  }

  /** Notify shell diagnostics bridge (429 / admission shed) without importing frontend. */
  private notifyShellHttpResilience(
    status: number,
    url: string | undefined,
    err: AgentStackError,
  ): void {
    if (typeof window === 'undefined') return;
    const apiCode =
      (err as { apiCode?: string }).apiCode ||
      (err as { code?: string }).code ||
      '';
    const retryAfterSec = (err as { retryAfterSec?: number }).retryAfterSec;
    const requestId = (err as { requestId?: string }).requestId;
    const shedCodes = new Set(['server_busy', 'dna_overloaded', 'admission_shed']);
    const isRateLimit = status === 429;
    const isShed = status === 503 && shedCodes.has(apiCode);
    if (!isRateLimit && !isShed) return;
    try {
      window.dispatchEvent(
        new CustomEvent('agentstack.http.resilience', {
          detail: {
            status,
            route: url || '',
            code: apiCode || (isRateLimit ? 'rate_limit_exceeded' : 'server_busy'),
            retryAfterSec,
            requestId,
          },
        }),
      );
    } catch {
      /* ignore */
    }
  }

  public setProjectId(projectId: number | string | null | undefined): void {
    const pid = normalizeProjectId(projectId);
    if (pid) this.applyProjectId(pid);
  }

  /** Clear tenant scope and fence responses started under the previous project. */
  public clearProjectId(): void {
    const hadProject = Boolean(normalizeProjectId(this.config.projectId));
    this.config.projectId = 0;
    if (hadProject) this.bumpActiveSwitchGeneration();
  }

  /** Frontend switch intent. Responses stamped with an older generation are not a dead session. */
  public setActiveSwitchGeneration(generation: number): void {
    if (!Number.isFinite(generation)) return;
    if (generation > this.activeSwitchGeneration) {
      this.activeSwitchGeneration = generation;
      this.clearCache();
    }
  }

  /** Integrator workspace hop without React switchIntent — bumps the in-flight HTTP fence. */
  public bumpActiveSwitchGeneration(): number {
    this.activeSwitchGeneration += 1;
    this.clearCache();
    return this.activeSwitchGeneration;
  }

  /** Current switch epoch — stale mint/switch responses must not persist after a bump. */
  public getActiveSwitchGeneration(): number {
    return this.activeSwitchGeneration;
  }

  /** True when `stamped` is still the active workspace switch generation. */
  public isSwitchGenerationCurrent(stamped: number): boolean {
    if (!Number.isFinite(stamped)) return false;
    return stamped >= this.activeSwitchGeneration;
  }

  private isStaleSwitchGeneration(config?: RequestConfig): boolean {
    const stamped = config?.switchGeneration;
    if (stamped == null || !Number.isFinite(stamped)) return false;
    return stamped < this.activeSwitchGeneration;
  }

  public getApiKey(): string | null {
    return this.apiKey;
  }

  public setApiKey(apiKey: string | null): void {
    // Validate and clean API key
    const cleanApiKey = apiKey ? apiKey.trim() : null;
    const isValidApiKey = cleanApiKey && cleanApiKey.length > 0;
    
    // ✅ CRITICAL: Check if API key changed - if so, clear cache to prevent loading wrong user's data
    const apiKeyChanged = this.apiKey !== (isValidApiKey ? cleanApiKey : null);
    
    if (apiKeyChanged) {
      this.authGeneration += 1;
      logger.debug('🔄 API key changed, clearing HTTPClient cache to prevent loading wrong user data');
      this.clearCache();
    }
    
    logger.debug('🔑 SDK setApiKey called:', {
      hasApiKey: !!apiKey,
      apiKeyLength: apiKey?.length || 0,
      cleanApiKeyLength: cleanApiKey?.length || 0,
      isValidApiKey: isValidApiKey,
      apiKeyChanged: apiKeyChanged,
      apiKeyPreview: apiKey ? maskSecretForLog(apiKey) : 'null'
    });
    
    this.apiKey = isValidApiKey ? cleanApiKey : null;

    if (isValidApiKey && cleanApiKey) {
      const pidFromKey = HTTPClient.jwtClaim(cleanApiKey, 'project_id');
      const parsedPid = pidFromKey ? Number(pidFromKey) : 0;
      if (parsedPid > 0 && !this.config.projectId) {
        this.applyProjectId(parsedPid);
        logger.debug('🔑 SDK setApiKey inferred projectId from key', { projectId: parsedPid });
      }
    }

    if (isValidApiKey) {
      const state = this.authStateStore.getState();
      if (
        state === 'unauthenticated' ||
        state === 'authenticating' ||
        state === 'session_expired'
      ) {
        this.authStateStore.setState({
          state: 'authenticated',
          reason: 'refresh_success',
          tokens: {
            accessToken: this.authToken,
            apiKey: this.apiKey,
            projectId: this.config.projectId,
          },
        });
      }
    }
  }

  /**
   * After successful login, ignore transient 401s that would mark session_expired.
   * Mirrors the SPA grace window in auth.tsx refreshUser.
   */
  public markRecentLoginSuccess(): void {
    this.postLoginGraceUntil = Date.now() + HTTPClient.POST_LOGIN_GRACE_MS;
    // Login invalidates prior sessions → auth:session epoch bumps. Drop the stale
    // client epoch so bootstrap does not fail_closed (AUTH-EPOCH-01 / log 2026-07-18).
    this.clearCacheEpoch();
    // Deploy warm-up may have opened breakers on 503s; clear so post-login bootstrap can proceed.
    this.resetCircuitBreakers();
    const mem = this.getAuthToken?.() || this.authToken || '';
    if (mem) {
      this.noteMintFloorFromToken(mem);
    }
    logger.debug('Post-login grace window started', {
      graceMs: HTTPClient.POST_LOGIN_GRACE_MS,
      mintFloorIat: this.mintFloorIat || undefined,
    });
  }

  /** Mint floor used to drop late switch responses with an older `iat`. */
  public getMintFloorIat(): number {
    return this.mintFloorIat;
  }

  /** Record mint JWT iat so refreshTokensFromStorage cannot resurrect older/dead JTIs. */
  public noteMintFloorFromToken(token: string): void {
    const iat = Number(HTTPClient.jwtClaim(token, 'iat')) || 0;
    if (iat > this.mintFloorIat) {
      this.mintFloorIat = iat;
    }
  }

  /** Reset all per-endpoint circuit breakers (e.g. after login during API warm-up). */
  public resetCircuitBreakers(): void {
    this.circuitBreakers.resetAll();
  }

  /**
   * Reset only auth / bootstrap / login breakers (G-16 — avoid telemetry thundering herd).
   */
  public resetAuthCircuitBreakers(): void {
    this.circuitBreakers.resetMatching([
      'auth/login',
      'auth/me',
      'auth/register',
      '/login',
      'oauth2',
      'user/api-keys',
      'profile/api-keys',
    ]);
  }

  private authCriticalUntil = 0;

  /** Z7 AuthCriticalSection — client gate; $0 server. */
  public beginAuthCriticalSection(ms = 45_000): void {
    this.authCriticalUntil = Date.now() + ms;
  }

  public endAuthCriticalSection(): void {
    this.authCriticalUntil = 0;
  }

  public isInAuthCriticalSection(): boolean {
    return Date.now() < this.authCriticalUntil;
  }

  public isInPostLoginGrace(): boolean {
    return Date.now() < this.postLoginGraceUntil;
  }

  /**
   * Force refresh tokens from browser storage.
   * Prefer fresher of sessionStorage vs localStorage (FLOW-06 / Session OS V3.3).
   * Never overwrite a newer in-memory mint with a stale storage JWT.
   */
  public refreshTokensFromStorage(): void {
    if (typeof window === 'undefined') return;
    try {
      const storedAccess = readBrowserAccessToken();
      const apiKey =
        (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('api_key')) ||
        (typeof localStorage !== 'undefined' && localStorage.getItem('api_key')) ||
        getStorageItem('api_key') ||
        '';

      const mem = this.getAuthToken?.() || this.authToken || '';
      let accessToken = storedAccess;
      if (mem && storedAccess) {
        // Keep mem if it is fresher (post-mint before storage catch-up).
        const memIat = HTTPClient.jwtClaim(mem, 'iat');
        const storedIat = HTTPClient.jwtClaim(storedAccess, 'iat');
        const memN = Number(memIat) || 0;
        const storedN = Number(storedIat) || 0;
        if (memN > storedN) {
          accessToken = mem;
          writeBrowserAccessToken(mem);
        }
      } else if (mem && !storedAccess) {
        accessToken = mem;
        writeBrowserAccessToken(mem);
      }

      // E1b-03: during post-mint grace, never apply JWT older than mint floor (dead JTI resurrect).
      if (this.isInPostLoginGrace() && this.mintFloorIat > 0 && accessToken) {
        const candIat = Number(HTTPClient.jwtClaim(accessToken, 'iat')) || 0;
        if (candIat < this.mintFloorIat) {
          if (mem) {
            accessToken = mem;
          } else {
            logger.debug(
              'refreshTokensFromStorage: skipped older JWT during post-login grace',
              { candIat, mintFloorIat: this.mintFloorIat },
            );
            accessToken = '';
          }
        }
      }
      // Prefer in-memory mint during grace even if storage claims a higher iat (cross-tab race).
      if (this.isInPostLoginGrace() && mem) {
        accessToken = mem;
      }

      if (accessToken || apiKey) {
        logger.debug('🔄 HTTPClient.refreshTokensFromStorage: Tokens found', {
          hasAccessToken: !!accessToken,
          hasApiKey: !!apiKey,
          accessTokenLength: accessToken?.length || 0,
          apiKeyLength: apiKey?.length || 0,
        });
      }

      if (accessToken) {
        this.setAuthToken(accessToken);
      }
      if (apiKey) {
        this.setApiKey(apiKey);
      }
      const storedPid = readProjectIdFromBrowserStorage();
      if (storedPid) {
        if (this.isInPostLoginGrace() && accessToken) {
          const mintPid = jwtProjectIdFromToken(accessToken);
          if (mintPid) {
            this.applyProjectId(mintPid);
          } else {
            this.applyProjectId(storedPid);
          }
        } else {
          this.applyProjectId(storedPid);
        }
      }
    } catch {
      /* ignore storage access errors */
    }
  }

  private async _executeRequest<T>(url: string, headers: Record<string, string>, config: RequestConfig): Promise<APIResponse<T>> {
    /**
     * Actual HTTP request execution
     * Wrapped by circuit breaker for safety! (v0.1.39!)
     */
    
    this.assertConfigRequestIdentityCurrent(config);

    // Log request
    logger.debug(`HTTP ${config.method} ${url}`, {
      headers: Object.keys(headers),
      hasBody: !!config.body
    });

    const headerSnapshot = Object.entries(headers).reduce(
      (acc, [key, value]) => {
        acc[key] = maskHeaderValueForLog(key, value);
        return acc;
      },
      {} as Record<string, string>
    );
    logger.debug('🔍 SDK _executeRequest', {
      url: url,
      method: config.method,
      hasAuthorization: !!headers['Authorization'],
      Authorization: headers['Authorization']
        ? maskBearerAuthorizationForLog(headers['Authorization'])
        : 'null',
      hasXApiKey: !!headers['X-API-Key'],
      'X-API-Key': headers['X-API-Key'] ? maskSecretForLog(headers['X-API-Key']) : 'null',
      allHeaders: Object.keys(headers),
      headerSnapshot
    });

    // Create AbortController for timeout; link external signal (e.g. React Query) so both abort fetch.
    const controller = new AbortController();
    // Track whether the timer fired so AbortError from React Query cancellation
    // is not logged as "HTTP Timeout" (they share the same AbortError name).
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, config.timeout || this.config.timeout);
    const external = config.signal;
    if (external) {
      if (external.aborted) {
        clearTimeout(timeoutId);
        controller.abort();
      } else {
        external.addEventListener(
          'abort',
          () => {
            clearTimeout(timeoutId);
            controller.abort();
          },
          { once: true }
        );
      }
    }

    try {
      if (config.cookieSessionMcp) {
        delete headers.Authorization;
        delete headers.authorization;
        delete headers['X-API-Key'];
        delete headers['x-api-key'];
        delete headers['X-User-Token'];
        delete headers['x-user-token'];
        delete headers['X-User-ID'];
        delete headers['x-user-id'];
      }
      const fetchInit: RequestInit = {
        method: config.method,
        headers,
        body: config.body instanceof FormData ? config.body : (config.body ? JSON.stringify(config.body) : undefined),
        signal: controller.signal,
      };
      if (config.cookieSessionMcp || shouldIncludeCredentials(config.method, headers)) {
        fetchInit.credentials = 'include';
      }
      if (config.fetchPriority != null) {
        Object.assign(fetchInit, { priority: config.fetchPriority });
      }
      const response = await fetch(url, fetchInit);
      this.assertConfigRequestIdentityCurrent(config);

      clearTimeout(timeoutId);
      
      // Log response
      logger.debug(`HTTP ${response.status} ${config.method} ${url}`, {
        status: response.status,
        statusText: response.statusText
      });

      // Handle 304 Not Modified (before body parse; skipCache callers rely on status + headers).
      if (response.status === 304) {
        const cacheKey = this.getCacheKey(config);
        const entry = this.cache.get(cacheKey);
        if (entry?.data) {
          entry.timestamp = Date.now();
          return entry.data as APIResponse<T>;
        }
        const cached = this.getFromCache<T>(cacheKey);
        if (cached) {
          return cached;
        }
        const flagged = config as RequestConfig & { __etag304Retry?: boolean };
        if (!flagged.__etag304Retry) {
          const nextHeaders = { ...headers };
          delete nextHeaders['If-None-Match'];
          delete nextHeaders['if-none-match'];
          return this._executeRequest<T>(url, nextHeaders, {
            ...config,
            skipCache: true,
            __etag304Retry: true,
          } as RequestConfig);
        }
        this.assertConfigRequestIdentityCurrent(config);
        this.captureCacheEpochFromResponse(response);
        const api304: APIResponse<T> = {
          data: null as T,
          status: 304,
          statusText: response.statusText,
          headers: this.parseHeaders(response.headers),
          config: this.sanitizeRequestConfig(config),
          duration: 0,
          timestamp: Date.now(),
          traceId: response.headers.get('X-Trace-Id') || undefined
        };
        const response304 = this.config.responseInterceptor
          ? await this.config.responseInterceptor(api304)
          : api304;
        this.assertConfigRequestIdentityCurrent(config);
        return response304;
      }

      // Clone before read — Content-Length mismatch recovery only (not brotli decode).
      const clonedResponse = response.clone();
      
      let responseData: T;
      try {
        responseData = await this.parseResponse<T>(response);
        this.assertConfigRequestIdentityCurrent(config);
      } catch (error: any) {
        const msg = String(error?.message ?? '');
        const isDecodeFailure =
          error?.name === 'TypeError' &&
          (/Decoding failed/i.test(msg) || /Body has already been consumed/i.test(msg));
        const isContentLengthMismatch =
          msg.includes('Content-Length') ||
          (error?.name === 'TypeError' && msg.includes('exceeds'));

        if (isDecodeFailure && !(config as RequestConfig & { __bodyDecodeRetry?: boolean }).__bodyDecodeRetry) {
          this.assertConfigRequestIdentityCurrent(config);
          const retryCfg = this.buildRetryConfig(config.retry);
          const method = String(config.method || 'GET').toUpperCase();
          const transportRetryOff = retryCfg.maxAttempts === 0;
          const mutationNoReplay =
            transportRetryOff || (method !== 'GET' && method !== 'HEAD');
          if (mutationNoReplay) {
            throw error;
          }
          logger.warn('parseResponse decode failed, retrying full HTTP request once', {
            url,
            error: msg,
          });
          return this._executeRequest<T>(url, headers, {
            ...config,
            __bodyDecodeRetry: true,
          } as RequestConfig);
        }

        if (isContentLengthMismatch || isDecodeFailure) {
          logger.warn('Content-Length error in parseResponse, attempting recovery with cloned response', {
            url,
            error: msg,
          });
          try {
            responseData = await this.parseResponse<T>(clonedResponse);
            this.assertConfigRequestIdentityCurrent(config);
          } catch (cloneError: any) {
            logger.error('Cloned response parse also failed', {
              originalError: msg,
              cloneError: cloneError?.message,
            });
            throw error;
          }
        } else {
          throw error;
        }
      }

      this.assertConfigRequestIdentityCurrent(config);
      
      if (!response.ok) {
        // 412 on chat index: optimistic concurrency — detail logged at throw site in catch.
        const isAuthMeSessionProbe =
          response.status === 401 &&
          (url.includes('/auth/me') || url.endsWith('/auth/me'));
        if (!(response.status === 412 && url.includes('/social/chat/index'))) {
          const isExpectedAgentnet404 =
            response.status === 404 &&
            (url.includes('/agentnet/') || url.includes('/agentcoin/')) &&
            (() => {
              const raw = (responseData as { detail?: unknown })?.detail;
              let detail = '';
              if (typeof raw === 'object' && raw != null) {
                const o = raw as { message?: string; code?: string };
                detail = String(o.message ?? o.code ?? '');
              } else {
                detail = String(
                  raw ??
                    (responseData as { message?: string })?.message ??
                    '',
                );
              }
              const d = detail.toLowerCase();
              return (
                d.includes('batch not found') ||
                d.includes('no checkpoint covers') ||
                d.includes('not_found') ||
                d.includes('batch_not_found') ||
                d.includes('checkpoint_no_cover')
              );
            })();
          const isExpectedDna404 =
            response.status === 404 &&
            (url.includes('/dna/') || url.includes('/api/dna/')) &&
            (() => {
              const raw = (responseData as { detail?: unknown })?.detail;
              const detail =
                typeof raw === 'string'
                  ? raw
                  : String(
                      (raw as { message?: string })?.message ??
                        (responseData as { message?: string })?.message ??
                        '',
                    );
              const d = detail.toLowerCase();
              return (
                d.includes('entity') &&
                d.includes('not found') &&
                !d.includes('router')
              );
            })();
          if (isAuthMeSessionProbe || isExpectedAgentnet404 || isExpectedDna404) {
            logger.debug(
              `HTTP ${response.status} ${config.method} ${url}${
                isAuthMeSessionProbe
                  ? ' (session probe — stale token)'
                  : isExpectedAgentnet404
                    ? ' (expected agentnet 404)'
                    : ' (expected DNA entity 404)'
              }`,
            );
          } else if (
            response.status === 503 &&
            isTransportShed503Code(
              (() => {
                const root = responseData as { code?: string; detail?: { code?: string } };
                return root?.code ?? root?.detail?.code;
              })(),
            )
          ) {
            const code =
              (responseData as { code?: string; detail?: { code?: string } })?.code ??
              (responseData as { detail?: { code?: string } })?.detail?.code;
            logger.debug(
              `HTTP 503 (${code}) ${config.method} ${url} — typed DNA/admission shed`,
            );
            if (typeof window !== 'undefined' && code) {
              try {
                window.dispatchEvent(
                  new CustomEvent('agentstack.dna.degraded', {
                    detail: { code, source: 'http-client' },
                  }),
                );
              } catch {
                /* ignore */
              }
            }
          } else if (isExpectedAuthMintPollResponse(url, response.status, responseData)) {
            const code =
              (responseData as { code?: string; detail?: { code?: string } })?.code ??
              (responseData as { detail?: { code?: string } })?.detail?.code;
            logger.debug(
              `HTTP ${response.status} (${code}) ${config.method} ${url} — auth mint poll (retry shortly)`,
            );
          } else {
            logger.warn(`HTTP Error ${response.status} ${config.method} ${url}`, responseData);
          }
        }
        // ✅ CRITICAL: For 401 on public pages — throw typed UnauthorizedError, no redirect.
        // Soft-success {data:null} caused AgentAuth "Session bootstrap failed" unhandledrejection.
        // AUTH-RACE-02: still purge dead JTI / stale epoch so login probes stop storming.
        if (response.status === 401 && typeof window !== 'undefined' && config.method === HTTPMethod.GET) {
          const currentPath = window.location.pathname;
          if (isSdkPublicRoute(currentPath)) {
            if (isAuthMeSessionProbe) {
              logger.debug(
                `Session probe 401 on public page ${currentPath} for ${url} — no redirect`,
              );
            } else {
              logger.warn(
                `🚫 BLOCKED: 401 on public page ${currentPath} for ${url} - NO REDIRECT`,
              );
            }
            const rawDetail =
              (responseData as any)?.error?.detail ?? (responseData as any)?.detail;
            const { authCode } = this.purgeDeadSessionFromClient(rawDetail);
            const detailStr =
              typeof rawDetail === 'string'
                ? rawDetail
                : rawDetail && typeof rawDetail === 'object'
                  ? String(
                      (rawDetail as { message?: string }).message ||
                        JSON.stringify(rawDetail),
                    )
                  : 'Unauthorized';
            throw new UnauthorizedError(detailStr, {
              status: 401,
              code: authCode,
              traceId: response.headers.get('X-Trace-Id') || undefined,
            });
          }
        }
        const rawDetailForEpoch =
          (responseData as { error?: { detail?: unknown }; detail?: unknown })?.error?.detail ??
          (responseData as { detail?: unknown })?.detail;
        if (
          response.status === 401 &&
          config &&
          !config._epochRetry &&
          HTTPClient.isCacheEpochStaleDetail(rawDetailForEpoch) &&
          !isSessionAuthEndpoint(config.url || url)
        ) {
          this.clearCacheEpoch();
          const retryHeaders = { ...headers };
          delete retryHeaders[HTTPClient.CACHE_EPOCH_HEADER];
          delete retryHeaders[HTTPClient.CACHE_EPOCH_HEADER.toLowerCase()];
          delete retryHeaders[HTTPClient.API_KEY_CACHE_EPOCH_HEADER];
          delete retryHeaders[HTTPClient.API_KEY_CACHE_EPOCH_HEADER.toLowerCase()];
          return this._executeRequest<T>(url, retryHeaders, {
            ...config,
            _epochRetry: true,
            skipCache: true,
          });
        }
        return await this.handleErrorResponse(
          response,
          responseData,
          config,
          (config as ScopedRequestConfig)._requestIdentity,
        );
      }

      const apiResponse: APIResponse<T> = {
        data: responseData,
        status: response.status,
        statusText: response.statusText,
        headers: this.parseHeaders(response.headers),
        config: this.sanitizeRequestConfig(config),
        duration: 0, // Will be set by caller
        timestamp: 0, // Will be set by caller
        traceId: response.headers.get('X-Trace-Id') || undefined
      };
      this.assertConfigRequestIdentityCurrent(config);
      this.captureCacheEpochFromResponse(response);

      // Сбрасываем счетчики retry для успешного URL
      if (response.ok) {
        this.urlRetryCounts.delete(url);
        this.urlRetryDelays.delete(url);
        this.lastRetryTime.delete(url);
        this.refreshRetryDepth.delete(url); // ✅ CRITICAL FIX: Очищаем счетчик глубины рекурсии
        
        // ✅ MEMORY LEAK FIX: Периодическая очистка устаревших записей после успешных запросов
        if (this.urlRetryCounts.size > 50 || this.lastRetryTime.size > 50) {
          this.cleanupStaleRetryEntries();
        }
      }

      // Apply response interceptor
      const interceptedResponse = this.config.responseInterceptor
        ? await this.config.responseInterceptor(apiResponse)
        : apiResponse;
      this.assertConfigRequestIdentityCurrent(config);
      return interceptedResponse;

    } catch (error) {
      clearTimeout(timeoutId);

      if ((error as any)?.name === 'AbortError') {
        this.assertConfigRequestIdentityCurrent(config);
        if (timedOut) {
          // Timer fired — genuine request timeout
          logger.error(`HTTP Timeout ${config.method} ${url}`, { timeout: config.timeout || this.config.timeout });
          throw new TimeoutError('Request timeout');
        } else {
          // External signal abort (React Query component unmount / query key change).
          // Suppress error noise — React Query handles this silently by design.
          logger.debug(`HTTP Request cancelled ${config.method} ${url}`);
          throw error; // rethrow original AbortError so React Query recognises the cancellation
        }
      }

      // Typed HTTP errors from handleErrorResponse must propagate (412 ConflictError, 404, …).
      // Wrapping them in ServerError broke callers (e.g. chat-index 412 retry) and logged false "Network error".
      if (
        error instanceof BadRequestError ||
        error instanceof UnauthorizedError ||
        error instanceof ForbiddenError ||
        error instanceof NotFoundError ||
        error instanceof ConflictError ||
        error instanceof RateLimitError ||
        error instanceof TimeoutError ||
        error instanceof DemoReadOnlyError ||
        error instanceof BudgetExceededError ||
        error instanceof ServerError
      ) {
        if (
          error instanceof ConflictError &&
          error.response?.status === 412 &&
          typeof url === 'string' &&
          url.includes('/social/chat/index')
        ) {
          const det = (error.response?.data as any)?.detail;
          const code =
            det && typeof det === 'object' && typeof det.code === 'string' ? det.code : undefined;
          if (code === 'chat_index_precondition_failed') {
            logger.debug(`HTTP 412 chat_index_precondition_failed ${config.method} ${url}`);
          } else {
            logger.warn(`HTTP 412 ${config.method} ${url}`, error.message);
          }
        }
        throw error;
      }

      // Auth errors may invalidate their own token. Preserve the server error after the
      // request identity was checked before response handling; still reject stale transport
      // errors below if the project changes while the request is in flight.
      this.assertConfigRequestIdentityCurrent(config);

      if (isTransientBrowserNetworkError(error)) {
        noteTransientNetworkError();
        logger.debug(`HTTP transient network ${config.method} ${url}`, {
          message: (error as Error)?.message,
        });
        throw new ServerError('Network error');
      }

      logger.error(`HTTP Network Error ${config.method} ${url}`, error);
      throw new ServerError('Network error');
    }
  }

  // ============================================================================
  // Token Refresh
  // ============================================================================

  // ✅ MEMORY LEAK FIX: Глобальная защита от конкурентных refresh
  private async attemptTokenRefresh(identity?: RequestIdentityContext): Promise<boolean> {
    if (identity) this.assertRequestIdentityCurrent(identity);
    // Проверяем, не заблокирован ли refresh
    const now = Date.now();
    if (this.refreshBlockedUntil > now) {
      const remainingMs = this.refreshBlockedUntil - now;
      logger.warn(`Token refresh blocked for ${remainingMs}ms more`);
      return false;
    }

    // ✅ MEMORY LEAK FIX: Проверяем глобальную глубину рекурсии (максимум 3 уровня)
    const MAX_GLOBAL_REFRESH_DEPTH = 3;
    if (this.globalRefreshDepth >= MAX_GLOBAL_REFRESH_DEPTH) {
      logger.warn(`Global refresh depth (${this.globalRefreshDepth}) exceeded limit (${MAX_GLOBAL_REFRESH_DEPTH}), blocking refresh`);
      // Блокируем refresh на 30 секунд
      this.refreshBlockedUntil = now + 30000;
      return false;
    }

    // Проверяем глобальный лимит refresh-попыток (5 попыток за 5 минут)
    const GLOBAL_REFRESH_LIMIT = 5;
    const GLOBAL_REFRESH_WINDOW = 5 * 60 * 1000; // 5 минут
    
    if (now - this.globalRefreshAttemptsResetTime > GLOBAL_REFRESH_WINDOW) {
      // Сбрасываем счетчик если прошло больше 5 минут
      this.globalRefreshAttempts = 0;
      this.globalRefreshAttemptsResetTime = now;
    }
    
    if (this.globalRefreshAttempts >= GLOBAL_REFRESH_LIMIT) {
      logger.warn(`Global refresh limit (${GLOBAL_REFRESH_LIMIT} attempts per ${GLOBAL_REFRESH_WINDOW}ms) reached, blocking refresh`);
      // Блокируем refresh на 30 секунд
      this.refreshBlockedUntil = now + 30000;
      return false;
    }

    // Проверяем, не слишком ли часто пытаемся обновить (минимум 1 секунда между попытками)
    const MIN_REFRESH_INTERVAL = 1000; // 1 секунда
    if (this.lastRefreshTime > 0 && now - this.lastRefreshTime < MIN_REFRESH_INTERVAL) {
      logger.warn(`Token refresh too frequent, waiting ${MIN_REFRESH_INTERVAL - (now - this.lastRefreshTime)}ms`);
      return false;
    }

    // Если уже идет refresh, возвращаем существующий промис
    if (this.refreshLock !== null) {
      logger.debug('Token refresh already in progress, waiting for completion');
      const result = await this.refreshLock;
      if (identity) this.assertRequestIdentityCurrent(identity);
      return result;
    }

    // Ограничиваем количество попыток refresh (максимум 3 попытки)
    if (this.refreshAttempts >= 3) {
      logger.warn('Maximum refresh attempts reached, giving up');
      // Блокируем refresh на 30 секунд после 3 неудачных попыток
      this.refreshBlockedUntil = now + 30000;
      return false;
    }

    // Создаем новый lock для refresh
    let refreshApplied = false;
    let staleRefreshContext = false;
    this.refreshLock = (async () => {
      let terminalRefreshFailure = false;
      try {
        this.refreshAttempts++;
        this.globalRefreshAttempts++;
        this.globalRefreshDepth++; // ✅ MEMORY LEAK FIX: Увеличиваем глобальную глубину
        this.lastRefreshTime = now;
        logger.debug(`Token refresh attempt ${this.refreshAttempts}/3 (global: ${this.globalRefreshAttempts}/${GLOBAL_REFRESH_LIMIT}, depth: ${this.globalRefreshDepth})`);

        // ✅ Fix: Check if we're on login page - don't attempt auto-login
        if (typeof window !== 'undefined') {
          const currentPath = window.location.pathname;
          if (currentPath === '/login' || currentPath.includes('/login')) {
            logger.debug('🚫 Skipping token refresh on login page');
            return false;
          }
        }

        // Сбрасываем URL-специфичные счетчики при попытке refresh
        this.urlRetryCounts.clear();
        this.urlRetryDelays.clear();
        this.lastRetryTime.clear();
        this.refreshRetryDepth.clear(); // ✅ CRITICAL FIX: Очищаем счетчик глубины рекурсии
        
        const refreshToken = getStorageItem('refresh_token') || sessionStorage.getItem('refresh_token');
        if (!refreshToken) {
          return false;
        }

        const apiKeyHdr = this.getApiKey?.() || getStorageItem('api_key') || '';
        const mintId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `mint-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        const response = await fetch(`${this.config.baseUrl}/auth/refresh`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': mintId,
            'X-Mint-Id': mintId,
            ...(apiKeyHdr ? { 'X-API-Key': apiKeyHdr } : {}),
          },
          body: JSON.stringify({ refresh_token: refreshToken, mint_id: mintId }),
        });
        if (identity) this.assertRequestIdentityCurrent(identity);

        if (response.ok) {
          const data = await response.json();
          if (identity) this.assertRequestIdentityCurrent(identity);

          // Обновляем токены в storage
          if (getStorageItem('access_token')) {
            setStorageItem('access_token', data.access_token);
            setStorageItem('refresh_token', data.refresh_token);
            if (data.api_key) setStorageItem('api_key', data.api_key);
          } else {
            sessionStorage.setItem('access_token', data.access_token);
            sessionStorage.setItem('refresh_token', data.refresh_token);
            if (data.api_key) sessionStorage.setItem('api_key', data.api_key);
          }

          // Обновляем токены в SDK
          refreshApplied = true;
          this.setAuthToken(data.access_token);
          if (data.api_key) this.setApiKey(data.api_key);

          // ✅ CRITICAL FIX: Сбрасываем счетчик попыток refresh при успехе
          this.refreshAttempts = 0;
          this.globalRefreshAttempts = 0; // ✅ MEMORY LEAK FIX: Сбрасываем глобальный счетчик при успехе
          this.globalRefreshAttemptsResetTime = Date.now();
          this.globalRefreshDepth = 0; // ✅ MEMORY LEAK FIX: Сбрасываем глобальную глубину при успехе
          this.retryRecursionDepth = 0; // ✅ MEMORY LEAK FIX: Сбрасываем счетчик глубины retry при успехе
          // ✅ CRITICAL FIX: Очищаем все счетчики retry
          this.urlRetryCounts.clear();
          this.urlRetryDelays.clear();
          this.lastRetryTime.clear();
          this.refreshRetryDepth.clear();

          // ✅ MEMORY LEAK FIX: Повторяем все ожидающие запросы после успешного refresh
          this.retryPendingRequests(true);

          return true;
        }

        if (response.status === 401) {
          terminalRefreshFailure = true;
        } else if (response.status === 400) {
          let bodyText = '';
          try {
            bodyText = (await response.text()).toLowerCase();
            if (identity) this.assertRequestIdentityCurrent(identity);
          } catch {
            bodyText = '';
          }
          const missingApiKey =
            bodyText.includes('x-api-key') ||
            bodyText.includes('api_key') ||
            bodyText.includes('api key');
          if (missingApiKey && !apiKeyHdr) {
            this.refreshAttempts = Math.max(0, this.refreshAttempts - 1);
            return false;
          }
        } else if (isBackendReconnectingError({ status: response.status })) {
          this.refreshAttempts = Math.max(0, this.refreshAttempts - 1);
          dispatchBackendReconnectingEvent();
          return false;
        }
      } catch (error) {
        if (identity && !this.isRequestIdentityCurrent(identity)) {
          staleRefreshContext = true;
        } else {
          logger.error('Token refresh failed:', error);
          if (isBackendReconnectingError(error)) {
            this.refreshAttempts = Math.max(0, this.refreshAttempts - 1);
            dispatchBackendReconnectingEvent();
            return false;
          }
          terminalRefreshFailure = true;
        }
      } finally {
        // ✅ MEMORY LEAK FIX: Сбрасываем глобальную глубину и освобождаем lock
        // Сбрасываем только если это был последний уровень (глубина вернется к 0)
        // Если это вложенный вызов, глубина уменьшится при возврате
        if (this.globalRefreshDepth > 0) {
          this.globalRefreshDepth--;
        }
        this.refreshLock = null;
      }

      if (staleRefreshContext || (identity && !refreshApplied && !this.isRequestIdentityCurrent(identity))) {
        this.retryPendingRequests(false, this.createStaleRequestIdentityError(identity));
        return false;
      }

      // Terminal auth failure only — never logout on deploy recycle / edge warm-up (G-A24).
      if (this.refreshAttempts >= 3 && terminalRefreshFailure) {
        removeStorageItem('access_token');
        removeStorageItem('refresh_token');
        removeStorageItem('api_key');
        sessionStorage.removeItem('access_token');
        sessionStorage.removeItem('refresh_token');
        sessionStorage.removeItem('api_key');

        // ✅ MEMORY LEAK FIX: Очищаем кэш и proteinCache при критической ошибке
        this.clearCache();
        if (this.proteinCache) {
          try {
            (this.proteinCache as any).clear?.();
            logger.debug('Cleared proteinCache after critical refresh failure');
          } catch (e) {
            // Игнорируем ошибки
          }
        }

        // Блокируем refresh на 30 секунд
        this.refreshBlockedUntil = Date.now() + 30000;

        // Отправляем событие об истечении токена
        if (typeof window !== 'undefined') {
          const currentPath = window.location.pathname;
          const isPublicRoute = isSdkPublicRoute(currentPath);
          
          // Отправляем событие только если не на публичной странице
          if (!isPublicRoute) {
            window.dispatchEvent(new Event('auth:expired'));
            
            // Перенаправляем на страницу логина только если мы не на публичной странице
            logger.warn('Token refresh failed after 3 attempts, redirecting to login page');
            window.location.href = '/login';
          } else {
            logger.debug(`Token refresh failed but on public route ${currentPath}, skipping redirect and event`);
          }
        }

        logger.warn('Token refresh failed after 3 attempts, user needs to re-login manually');
      } else if (this.refreshAttempts >= 3) {
        this.refreshAttempts = 0;
        dispatchBackendReconnectingEvent();
      }

      // ✅ MEMORY LEAK FIX: Отклоняем все ожидающие запросы при неудачном refresh
      this.retryPendingRequests(false);

      return false;
    })();

    return this.refreshLock;
  }

  // ✅ MEMORY LEAK FIX: Повторение или отклонение ожидающих запросов
  private retryPendingRequests(success: boolean, failure?: Error): void {
    // ✅ MEMORY LEAK FIX: Проверяем глубину рекурсии для предотвращения бесконечных циклов
    if (this.retryRecursionDepth >= HTTPClient.MAX_RETRY_RECURSION_DEPTH) {
      logger.error(`🚫 Max retry recursion depth (${this.retryRecursionDepth}) reached, rejecting all pending requests to prevent infinite loop`);
      const pending = [...this.pendingRequestsDuringRefresh];
      this.pendingRequestsDuringRefresh = [];
      const error = new UnauthorizedError('Max retry recursion depth exceeded - possible infinite loop detected');
      pending.forEach(({ reject }) => {
        reject(error);
      });
      // Сбрасываем счетчик после отклонения всех запросов
      this.retryRecursionDepth = 0;
      return;
    }
    
    this.retryRecursionDepth++;
    
    try {
      const now = Date.now();
      
      // ✅ MEMORY LEAK FIX: Фильтруем устаревшие запросы перед обработкой
      const validPending = this.pendingRequestsDuringRefresh.filter(({ startTime }) => {
        return now - startTime < HTTPClient.PENDING_REQUEST_TIMEOUT;
      });
      
      // Отклоняем устаревшие запросы
      const expiredCount = this.pendingRequestsDuringRefresh.length - validPending.length;
      if (expiredCount > 0) {
        logger.warn(`Rejecting ${expiredCount} expired pending requests (older than ${HTTPClient.PENDING_REQUEST_TIMEOUT}ms)`);
        const expired = this.pendingRequestsDuringRefresh.filter(({ startTime }) => {
          return now - startTime >= HTTPClient.PENDING_REQUEST_TIMEOUT;
        });
        const timeoutError = new TimeoutError('Request timeout while waiting for token refresh');
        expired.forEach(({ reject }) => {
          reject(timeoutError);
        });
      }
      
      const pending = [...validPending];
      this.pendingRequestsDuringRefresh = [];

      if (success) {
        // Повторяем все валидные ожидающие запросы
        logger.debug(`Retrying ${pending.length} pending requests after successful token refresh (recursion depth: ${this.retryRecursionDepth})`);
        pending.forEach(({ config, resolve, reject, startTime }) => {
          // Повторяем запрос через makeHTTPRequest
          // ✅ MEMORY LEAK FIX: Обрабатываем ошибки чтобы предотвратить накопление промисов
          this.request(config)
            .then((response) => {
              this.retryRecursionDepth = 0; // Сбрасываем при успехе
              resolve(response);
            })
            .catch((error) => {
              // ✅ MEMORY LEAK FIX: Если снова получили 401, не увеличиваем глубину рекурсии
              // Просто отклоняем запрос чтобы избежать бесконечного цикла
              if (error instanceof UnauthorizedError && this.retryRecursionDepth >= HTTPClient.MAX_RETRY_RECURSION_DEPTH - 1) {
                logger.warn(`🚫 Rejecting request after 401 to prevent recursion: ${config.url || 'unknown'}`);
                reject(new UnauthorizedError('Token refresh failed - max retry depth reached'));
              } else {
                reject(error);
              }
            });
        });
      } else {
        // Отклоняем все ожидающие запросы
        logger.debug(`Rejecting ${pending.length} pending requests after failed token refresh (recursion depth: ${this.retryRecursionDepth})`);
        const error = failure ?? new UnauthorizedError('Token refresh failed');
        pending.forEach(({ reject }) => {
          reject(error);
        });
        // Сбрасываем счетчик после отклонения
        this.retryRecursionDepth = 0;
      }
    } finally {
      // ✅ MEMORY LEAK FIX: Уменьшаем счетчик глубины только если это был последний уровень
      // Если запросы успешно обработаны, счетчик уже сброшен в обработчиках
      if (this.retryRecursionDepth > 0 && !success) {
        this.retryRecursionDepth = 0;
      }
    }
  }
  
  // ✅ MEMORY LEAK FIX: Добавление запроса в очередь с проверкой размера и очисткой старых
  private addPendingRequest(request: {
    config: RequestConfig;
    resolve: (value: APIResponse<any>) => void;
    reject: (error: any) => void;
    startTime: number;
  }): void {
    const now = Date.now();
    
    // ✅ MEMORY LEAK FIX: Очищаем устаревшие запросы перед добавлением нового
    this.pendingRequestsDuringRefresh = this.pendingRequestsDuringRefresh.filter(({ startTime }) => {
      return now - startTime < HTTPClient.PENDING_REQUEST_TIMEOUT;
    });
    
    // ✅ MEMORY LEAK FIX: Проверяем максимальный размер очереди
    if (this.pendingRequestsDuringRefresh.length >= HTTPClient.MAX_PENDING_REQUESTS) {
      // Удаляем самый старый запрос
      const oldest = this.pendingRequestsDuringRefresh.shift();
      if (oldest) {
        logger.warn(`Pending requests queue is full (${HTTPClient.MAX_PENDING_REQUESTS}), rejecting oldest request: ${oldest.config.url || 'unknown'}`);
        const error = new UnauthorizedError('Too many pending requests, request rejected');
        oldest.reject(error);
      }
    }
    
    this.pendingRequestsDuringRefresh.push(request);
  }

  // ============================================================================
  // Error Handling
  // ============================================================================

  /** FastAPI may return detail as a string or as { message, code, details }. */
  private static normalizeApiErrorMessage(errorData: any, data: any): string {
    const rawDetail = errorData?.detail ?? data?.detail;
    if (typeof rawDetail === 'string') {
      return rawDetail;
    }
    if (rawDetail && typeof rawDetail === 'object' && typeof rawDetail.message === 'string') {
      return rawDetail.message;
    }
    if (typeof errorData?.message === 'string') {
      return errorData.message;
    }
    if (typeof data?.message === 'string') {
      return data.message;
    }
    return '';
  }

  /** FastAPI session probe: ``detail: { code: 'token_expired', ... }``. */
  private static isTokenExpiredDetail(rawDetail: unknown): boolean {
    if (rawDetail && typeof rawDetail === 'object' && !Array.isArray(rawDetail)) {
      return (rawDetail as { code?: string }).code === 'token_expired';
    }
    if (typeof rawDetail === 'string') {
      const lowered = rawDetail.toLowerCase();
      return lowered.includes('token_expired') || lowered.includes('session expired');
    }
    return false;
  }

  /** Structured auth miss from Bearer contour (log 2026-07-17). */
  private static isSessionNotFoundDetail(rawDetail: unknown): boolean {
    if (rawDetail && typeof rawDetail === 'object' && !Array.isArray(rawDetail)) {
      return (rawDetail as { code?: string }).code === 'session_not_found';
    }
    return false;
  }

  /** Fail-closed epoch miss after deploy bump (log 2026-07-18). */
  private static isCacheEpochStaleDetail(rawDetail: unknown): boolean {
    if (rawDetail && typeof rawDetail === 'object' && !Array.isArray(rawDetail)) {
      return (rawDetail as { code?: string }).code === 'cache_epoch_stale';
    }
    return false;
  }

  private static jwtClaim(token: string, claim: string): string {
    try {
      const mid = token.split('.')[1];
      if (!mid) return '';
      const b64 = mid.replace(/-/g, '+').replace(/_/g, '/');
      const json = JSON.parse(
        typeof atob === 'function'
          ? atob(b64)
          : Buffer.from(b64, 'base64').toString('utf8'),
      );
      return String(json?.[claim] || '').replace(/-/g, '');
    } catch {
      return '';
    }
  }

  /**
   * Drop terminated/absent JTIs from memory + localStorage and notify Session OS.
   * Must run on public routes too — login-page probes previously skipped this and
   * kept hammering /auth/me/bootstrap with a dead Bearer (AUTH-RACE-02).
   */
  private purgeDeadSessionFromClient(rawDetail: unknown): {
    sessionMiss: boolean;
    epochStale: boolean;
    authCode: 'session_not_found' | 'cache_epoch_stale' | 'session_expired' | 'unauthorized';
  } {
    if (this.purgeSessionInFlight) {
      return {
        sessionMiss: HTTPClient.isSessionNotFoundDetail(rawDetail),
        epochStale: HTTPClient.isCacheEpochStaleDetail(rawDetail),
        authCode: HTTPClient.isSessionNotFoundDetail(rawDetail)
          ? 'session_not_found'
          : 'unauthorized',
      };
    }
    this.purgeSessionInFlight = true;
    try {
      return this._purgeDeadSessionFromClientImpl(rawDetail);
    } finally {
      this.purgeSessionInFlight = false;
    }
  }

  private _purgeDeadSessionFromClientImpl(rawDetail: unknown): {
    sessionMiss: boolean;
    epochStale: boolean;
    authCode: 'session_not_found' | 'cache_epoch_stale' | 'session_expired' | 'unauthorized';
  } {
    const sessionMiss = HTTPClient.isSessionNotFoundDetail(rawDetail);
    const epochStale = HTTPClient.isCacheEpochStaleDetail(rawDetail);
    if (epochStale) {
      this.clearCacheEpoch();
    }
    const detailObj =
      rawDetail && typeof rawDetail === 'object' && !Array.isArray(rawDetail)
        ? (rawDetail as { jti_prefix?: string; reason?: string; project_id?: number; code?: string })
        : null;
    const missReason = String(detailObj?.reason || '').toLowerCase();
    const purgeMiss =
      sessionMiss &&
      shouldPurgeClientSessionOnMiss({
        reason: missReason || detailObj?.code,
        inPostLoginGrace: this.isInPostLoginGrace(),
      });
    if (purgeMiss && detailObj?.jti_prefix) {
      const prefix = String(detailObj.jti_prefix).replace(/-/g, '');
      const memTok = this.getAuthToken() || '';
      const memJti = HTTPClient.jwtClaim(memTok, 'jti');
      if (memJti && memJti.startsWith(prefix)) {
        this.setAuthToken('');
      }
      try {
        if (typeof window !== 'undefined' && detailObj?.jti_prefix) {
          const prefix = String(detailObj.jti_prefix).replace(/-/g, '');
          if (clearBrowserAccessTokenIfJtiPrefix(prefix)) {
            logger.debug(
              `Cleared dead access_token jti_prefix=${prefix} reason=${detailObj.reason}`,
            );
          }
        }
      } catch {
        /* ignore */
      }
    }
    if ((sessionMiss || epochStale) && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(
          new CustomEvent('agentstack.auth.session_not_found', {
            detail: {
              project_id: detailObj?.project_id,
              jti_prefix: detailObj?.jti_prefix
                ? String(detailObj.jti_prefix).replace(/-/g, '')
                : undefined,
              reason: detailObj?.reason || (epochStale ? 'cache_epoch_stale' : undefined),
            },
          }),
        );
      } catch {
        /* ignore */
      }
    }
    let authCode: 'session_not_found' | 'cache_epoch_stale' | 'session_expired' | 'unauthorized' =
      'unauthorized';
    if (sessionMiss) authCode = 'session_not_found';
    else if (epochStale) authCode = 'cache_epoch_stale';
    else if (HTTPClient.isTokenExpiredDetail(rawDetail)) authCode = 'session_expired';
    return { sessionMiss, epochStale, authCode };
  }

  private static dispatchAuthExpiredOnProtectedPage(): void {
    if (typeof window === 'undefined') {
      return;
    }
    const currentPath = window.location.pathname;
    if (!isSdkPublicRoute(currentPath)) {
      window.dispatchEvent(new Event('auth:expired'));
    }
  }

  private async handleErrorResponse(
    response: Response,
    data: any,
    config?: RequestConfig,
    identity?: RequestIdentityContext,
  ): Promise<APIResponse<any> | never> {
    if (identity) this.assertRequestIdentityCurrent(identity);
    // ✅ CRITICAL: FastAPI returns errors directly in data, not in data.error
    // Structure: { detail: "error message" } for HTTPException
    const errorData = data?.error || data;
    const rawDetail = errorData?.detail ?? data?.detail;
    const message = HTTPClient.normalizeApiErrorMessage(errorData, data);
    const sessionExpiredByCode = HTTPClient.isTokenExpiredDetail(rawDetail);
    const { code, details } = errorData;
    const detailObj =
      rawDetail && typeof rawDetail === 'object' && !Array.isArray(rawDetail)
        ? (rawDetail as { code?: string })
        : null;
    const effectiveCode =
      (typeof code === 'string' && code) ||
      (typeof detailObj?.code === 'string' && detailObj.code) ||
      undefined;
    const traceId = response.headers.get('X-Trace-Id') || undefined;

    // ✅ CRITICAL: Check if we're on a public page BEFORE processing any errors
    // This prevents any redirect logic from executing on public pages
    if (typeof window !== 'undefined' && response.status === 401) {
      const currentPath = window.location.pathname;
      const isPublicRoute = isSdkPublicRoute(currentPath);
      
      if (isPublicRoute && config?.method === HTTPMethod.GET) {
        const url = config?.url || 'unknown';
        const isAuthMeProbe = url.includes('/auth/me');
        if (isAuthMeProbe) {
          logger.debug(
            `Session probe 401 on public page "${currentPath}" for ${url} — no redirect`,
          );
        } else {
          logger.warn(
            `🚫 BLOCKED: Ignoring 401 error on public page "${currentPath}" for ${url} - NO REDIRECT`,
          );
        }
        const { authCode } = this.purgeDeadSessionFromClient(rawDetail);
        throw new UnauthorizedError(message || 'Unauthorized', {
          status: 401,
          code: authCode,
          traceId,
        });
      } else {
        logger.debug(`✅ Processing 401 error on protected page "${currentPath}" for ${config?.url || 'unknown'}`);
      }
    }

    let error: AgentStackError;

    switch (response.status) {
      case 400:
        error = new BadRequestError(message || 'Bad Request');
        break;
      case 401: {
        const url = config?.url || 'unknown';
        const isAuthEndpoint = isSessionAuthEndpoint(url);
        const activePid = Number(this.config.projectId);
        const staleProjectScope =
          !isAuthEndpoint &&
          (this.isStaleSwitchGeneration(config) ||
            isForeignProjectRequest(
              url,
              Number.isFinite(activePid) ? activePid : null,
              config?.params as Record<string, unknown> | undefined,
            ));
        if (staleProjectScope) {
          if (typeof window !== 'undefined') {
            const headerPid = Number(
              config?.headers?.['X-Project-ID'] ||
                config?.headers?.['x-project-id'] ||
                this.config.projectId ||
                0,
            );
            if (Number.isFinite(headerPid) && headerPid > 0) {
              window.dispatchEvent(
                new CustomEvent('agentstack.auth.project_session_required', {
                  detail: { project_id: headerPid },
                }),
              );
            }
          }
          error = new UnauthorizedError(message || 'Stale project scope', {
            status: 401,
            code: 'stale_project_scope',
            traceId,
          });
          break;
        }
        const isSettingsFieldGet = url.includes('/auth/settings/get');
        const sessionMissEarly =
          HTTPClient.isSessionNotFoundDetail(rawDetail) ||
          HTTPClient.isCacheEpochStaleDetail(rawDetail);
        const detailObj401 =
          rawDetail && typeof rawDetail === 'object' && !Array.isArray(rawDetail)
            ? (rawDetail as { jti_prefix?: string; reason?: string })
            : null;
        const hasBearer = Boolean(this.getAuthToken()?.trim());
        const inMintGuard =
          this.isInPostLoginGrace() || this.isInAuthCriticalSection();
        // Stale in-flight 401s (pre-mint JTI) must not tear down a fresh mint (log 2026-08-08 / project 1444).
        if (
          inMintGuard &&
          sessionMissEarly &&
          detailObj401?.jti_prefix &&
          hasBearer
        ) {
          const prefix = String(detailObj401.jti_prefix).replace(/-/g, '').slice(0, 12);
          const memJti = HTTPClient.jwtClaim(this.getAuthToken() || '', 'jti');
          if (memJti && !memJti.startsWith(prefix)) {
            logger.debug(
              `Mint guard: ignoring stale 401 jti_prefix=${prefix} for ${url}`,
            );
            error = new UnauthorizedError(message || 'Unauthorized', {
              status: 401,
              code: 'stale_jti_discarded',
              traceId,
            });
            break;
          }
        }
        if (sessionMissEarly) {
          this.purgeDeadSessionFromClient(rawDetail);
        }
        const guestMismatch401 =
          config?.omittedBearerForMismatch === true &&
          (isMissingAuthHeadersDetail(rawDetail) ||
            message.toLowerCase().includes('missing required authentication'));
        if (guestMismatch401) {
          if (typeof window !== 'undefined') {
            const headerPid = Number(
              config?.headers?.['X-Project-ID'] ||
                config?.headers?.['x-project-id'] ||
                this.config.projectId ||
                0,
            );
            if (Number.isFinite(headerPid) && headerPid > 0) {
              window.dispatchEvent(
                new CustomEvent('agentstack.auth.project_session_required', {
                  detail: { project_id: headerPid },
                }),
              );
              try {
                window.dispatchEvent(
                  new CustomEvent('agentstack.auth.beacon', {
                    detail: {
                      name: 'auth.sdk.missing_auth_recovery',
                      project_id: headerPid,
                    },
                  }),
                );
              } catch {
                /* ignore */
              }
            }
          }
          error = new UnauthorizedError(message || 'Project session required', {
            status: 401,
            code: 'project_session_required',
            traceId,
          });
          break;
        }
        if (isProjectScopeContentionCode(effectiveCode)) {
          const scopeCode =
            effectiveCode === 'stale_jti_discarded' ||
            effectiveCode === 'project_session_required'
              ? effectiveCode
              : 'stale_project_scope';
          error = new UnauthorizedError(message || 'Project scope contention', {
            status: 401,
            code: scopeCode,
            traceId,
          });
          break;
        }
        const isAdminPermissionMiss =
          isAdminScopedApiPath(url) && hasBearer && !sessionMissEarly;
        const nonSession401 = isNonSession401Path(url);
        const shouldMarkSessionExpired =
          hasBearer &&
          !HTTPClient.isCacheEpochStaleDetail(rawDetail) &&
          !isProjectScopeContentionCode(effectiveCode) &&
          !config?.skipAuthStateCheck &&
          !isAuthEndpoint &&
          !isSettingsFieldGet &&
          !inMintGuard &&
          !config?.omittedBearerForMismatch &&
          !isAdminPermissionMiss &&
          !nonSession401;

        if (shouldMarkSessionExpired) {
          this.authStateStore.setState({
            state: 'session_expired',
            reason: 'session_expired',
            tokens: {
              accessToken: this.getAuthToken(),
              apiKey: this.getApiKey()
            }
          });
        }

        // ✅ Fix: Don't attempt token refresh for login/auth endpoints to prevent infinite loops
        // Check this FIRST before any retry logic — except post-login grace for /auth/me*
        // where another tab may still hold a terminated JTI while storage has the new mint.
        if (isAuthEndpoint) {
          const isMeProbe = url.includes('/auth/me');
          const sessionMiss = HTTPClient.isSessionNotFoundDetail(rawDetail);
          const detailObj =
            rawDetail && typeof rawDetail === 'object' && !Array.isArray(rawDetail)
              ? (rawDetail as { jti_prefix?: string })
              : null;
          if (
            isMeProbe &&
            this.isInPostLoginGrace() &&
            sessionMiss &&
            detailObj?.jti_prefix
          ) {
            const prefix = String(detailObj.jti_prefix).replace(/-/g, '').slice(0, 12);
            const memJti = HTTPClient.jwtClaim(this.getAuthToken() || '', 'jti');
            if (memJti && !memJti.startsWith(prefix)) {
              logger.debug(
                `Post-login grace: ignoring stale bootstrap 401 jti_prefix=${prefix}`,
              );
              error = new UnauthorizedError(message || 'Unauthorized', {
                status: 401,
                code: 'stale_jti_discarded',
                traceId,
              });
              break;
            }
          }
          if (
            isMeProbe &&
            this.isInPostLoginGrace() &&
            config &&
            !(config as RequestConfig & { _postLoginMeRetry?: boolean })._postLoginMeRetry
          ) {
            const before = this.getAuthToken();
            this.refreshTokensFromStorage();
            const after = this.getAuthToken();
            if (after && after !== before) {
              logger.debug(
                `Post-login grace: retrying ${url} with newer token from storage` +
                  (sessionMiss ? ' (session_not_found)' : ''),
              );
            const retryResponse = await this.request<any>({
                ...config,
                _postLoginMeRetry: true,
              } as RequestConfig);
            if (identity) this.assertRequestIdentityCurrent(identity);
            return retryResponse;
            }
          }
          // Dead JTI / stale epoch → clear client so tabs stop hammering (AUTH-RACE-02).
          if (sessionMiss || HTTPClient.isCacheEpochStaleDetail(rawDetail)) {
            this.purgeDeadSessionFromClient(rawDetail);
          }
          logger.debug(`🚫 Skipping token refresh for auth endpoint: ${url}`);
          const missReason =
            detailObj401 && typeof detailObj401.reason === 'string'
              ? detailObj401.reason
              : undefined;
          error = new UnauthorizedError(message || 'Unauthorized', {
            status: 401,
            code: sessionMiss
              ? 'session_not_found'
              : HTTPClient.isCacheEpochStaleDetail(rawDetail)
                ? 'cache_epoch_stale'
                : 'unauthorized',
            traceId,
            sessionMissReason: missReason,
          });
          break;
        }

        if (isSettingsFieldGet) {
          logger.debug(
            `Settings field GET returned 401 for ${url} — not marking session_expired (best-effort read)`,
          );
          error = new UnauthorizedError(message || 'Unauthorized');
          break;
        }

        if (nonSession401) {
          logger.debug(
            `Resource 401 on non-session path ${url} — not refreshing shell session`,
          );
          error = new UnauthorizedError(message || 'Unauthorized', {
            status: 401,
            code: 'resource_unauthorized',
            traceId,
          });
          break;
        }

        if (this.isInPostLoginGrace() && !isAuthEndpoint) {
          this.refreshTokensFromStorage();
          logger.debug(`Post-login grace: refreshed tokens from storage after 401 on ${url}`);
        }

        if (
          sessionExpiredByCode &&
          !this.isInPostLoginGrace() &&
          !this.isInAuthCriticalSection()
        ) {
          logger.debug(`Session expired (token_expired) for ${url} — clearing auth without retry storm`);
          HTTPClient.dispatchAuthExpiredOnProtectedPage();
          error = new UnauthorizedError(message || 'Session expired');
          break;
        }
        
        // ✅ CRITICAL FIX: Проверяем глубину рекурсии после refresh (защита от бесконечных циклов)
        const refreshDepth = this.refreshRetryDepth.get(url) || 0;
        const MAX_REFRESH_RETRY_DEPTH = 2; // Максимум 2 уровня рекурсии после refresh
        
        if (refreshDepth >= MAX_REFRESH_RETRY_DEPTH) {
          logger.warn(`🚫 Max refresh retry depth (${refreshDepth}) reached for ${url}, giving up to prevent infinite loop`);
          // Очищаем счетчик глубины для этого URL
          this.refreshRetryDepth.delete(url);
          error = new UnauthorizedError(message || 'Unauthorized (max refresh retries exceeded)');
          break;
        }
        
        const retryCount = this.urlRetryCounts.get(url) || 0;
        const lastRetry = this.lastRetryTime.get(url) || 0;
        const now = Date.now();

         // Максимум 3 попытки для одного URL (уменьшаем для предотвращения спама)
         if (retryCount >= 3) {
           logger.warn(`🚫 Max retry attempts (${retryCount}) reached for ${url}, giving up`);
           
           // Identity /users/me 401s must not drop the projects ETag cache
           // (a later 304 would then arrive with an empty body).
           if (!isNonSession401Path(url)) {
             this.clearCache();
             if (this.proteinCache) {
               try {
                 (this.proteinCache as any).clear?.();
                 logger.debug('Cleared cache after multiple 401 errors');
               } catch (e) {
                 // Игнорируем ошибки
               }
             }
           }
           
           // Очищаем счетчики для предотвращения утечек памяти
           this.urlRetryCounts.delete(url);
           this.urlRetryDelays.delete(url);
           this.lastRetryTime.delete(url);
           this.refreshRetryDepth.delete(url);
           
           // Если достигнут лимит попыток и refresh не удался, перенаправляем на login
           // Но только если мы не на публичной странице
           if (this.refreshAttempts >= 3 && typeof window !== 'undefined') {
             const currentPath = window.location.pathname;
             const isPublicRoute = isSdkPublicRoute(currentPath);
             if (!isPublicRoute) {
               logger.warn('Max retry attempts reached and token refresh failed, redirecting to login page');
               window.location.href = '/login';
             } else {
               logger.debug(`Max retry attempts reached but on public route ${currentPath}, skipping redirect`);
             }
           }
           
           error = new UnauthorizedError(message || 'Unauthorized (max retries exceeded)');
           break;
         }

        // Прогрессивная задержка: уменьшаем для критических endpoints (projects, auth)
        const isCriticalEndpoint = url.includes('/projects') || url.includes('/auth/');
        const baseDelay = isCriticalEndpoint ? 200 : 1000; // 200ms для critical, 1s для others
        const delayMs = Math.min(baseDelay * Math.pow(2, retryCount), isCriticalEndpoint ? 2000 : 10000); // max 2s for critical, 10s for others
        const timeSinceLastRetry = now - lastRetry;

        if (timeSinceLastRetry < delayMs) {
          logger.warn(`⏳ Too soon for retry ${url}, waiting ${delayMs - timeSinceLastRetry}ms more`);
          error = new UnauthorizedError(message || 'Unauthorized (rate limited)');
          break;
        }

        // Обновляем счетчики
        this.urlRetryCounts.set(url, retryCount + 1);
        this.urlRetryDelays.set(url, delayMs);
        this.lastRetryTime.set(url, now);

        logger.debug(`🔄 Attempting retry ${retryCount + 1}/3 for ${url} after ${delayMs}ms delay`);

        // ✅ Fix: Check if we're on public pages before attempting refresh
        if (typeof window !== 'undefined') {
          const currentPath = window.location.pathname;
          const isPublicRoute = isSdkPublicRoute(currentPath);
          if (isPublicRoute) {
            logger.debug(`🚫 Skipping token refresh on public page ${currentPath} for ${url}`);
            // Очищаем счетчики
            this.urlRetryCounts.delete(url);
            this.urlRetryDelays.delete(url);
            this.lastRetryTime.delete(url);
            this.refreshRetryDepth.delete(url);
            error = new UnauthorizedError(message || 'Unauthorized');
            break;
          }
        }

        // ✅ MEMORY LEAK FIX: Проверяем, не заблокирован ли refresh перед добавлением в очередь
        if (this.refreshBlockedUntil > Date.now()) {
          const remainingMs = this.refreshBlockedUntil - Date.now();
          logger.warn(`🚫 Request rejected: token refresh is blocked for ${remainingMs}ms more: ${url}`);
          // Очищаем счетчики для предотвращения утечек памяти
          this.urlRetryCounts.delete(url);
          this.urlRetryDelays.delete(url);
          this.lastRetryTime.delete(url);
          this.refreshRetryDepth.delete(url);
          error = new UnauthorizedError(`Token refresh blocked - too many failed attempts. Please try again in ${Math.ceil(remainingMs / 1000)} seconds`);
          break;
        }

        // ✅ MEMORY LEAK FIX: Если refresh уже идет, добавляем запрос в очередь ожидания
        if (this.refreshLock !== null) {
          if (isNonSession401Path(url)) {
            error = new UnauthorizedError(message || 'Unauthorized', {
              status: 401,
              code: 'resource_unauthorized',
              traceId,
            });
            break;
          }
          logger.debug(`Token refresh in progress, adding request to queue: ${url}`);
          return new Promise((resolve, reject) => {
            this.addPendingRequest({
              config: config!,
              resolve,
              reject,
              startTime: Date.now()
            });
          });
        }

        // ✅ MEMORY LEAK FIX: Запускаем refresh и добавляем текущий запрос в очередь
        try {
          // Добавляем текущий запрос в очередь перед запуском refresh
          const requestPromise = new Promise<APIResponse<any>>((resolve, reject) => {
            this.addPendingRequest({
              config: config!,
              resolve,
              reject,
              startTime: Date.now()
            });
          });

          // Запускаем refresh (он обработает очередь после завершения)
          if (identity) this.assertRequestIdentityCurrent(identity);
          const refreshResult = await this.attemptTokenRefresh(identity);
          if (identity) this.assertRequestIdentityCurrent(identity);
          
          if (refreshResult) {
            logger.debug(`✅ Token refreshed for ${url}, request will be retried from queue`);
            // Запрос будет повторен из очереди в retryPendingRequests
            return requestPromise;
          } else {
            // Если refresh не удался, удаляем запрос из очереди и выбрасываем ошибку
            const index = this.pendingRequestsDuringRefresh.findIndex(
              p => p.config === config
            );
            if (index >= 0) {
              this.pendingRequestsDuringRefresh.splice(index, 1);
            }
            // Очищаем счетчики для предотвращения утечек памяти
            this.urlRetryCounts.delete(url);
            this.urlRetryDelays.delete(url);
            this.lastRetryTime.delete(url);
            this.refreshRetryDepth.delete(url);
          }
        } catch (refreshError) {
          // Если refresh выбросил ошибку, удаляем запрос из очереди
          const index = this.pendingRequestsDuringRefresh.findIndex(
            p => p.config === config
          );
          if (index >= 0) {
            this.pendingRequestsDuringRefresh.splice(index, 1);
          }
          // Очищаем счетчики
          this.urlRetryCounts.delete(url);
          this.urlRetryDelays.delete(url);
          this.lastRetryTime.delete(url);
          this.refreshRetryDepth.delete(url);
        }

        error = new UnauthorizedError(message || 'Unauthorized');
        break;
      }
      case 402: {
        const detailObj =
          rawDetail && typeof rawDetail === 'object' ? rawDetail : null;
        const budgetCode =
          typeof detailObj?.code === 'string'
            ? detailObj.code
            : typeof code === 'string'
              ? code
              : undefined;
        error = new BudgetExceededError(message || 'Budget Exceeded', {
          code: budgetCode,
          response: {
            status: response.status,
            data,
            statusText: response.statusText,
          },
        });
        break;
      }
      case 403:
        if (effectiveCode === 'demo_readonly') {
          error = new DemoReadOnlyError(message || 'Demo Read Only');
        } else {
          error = new ForbiddenError(message || 'Forbidden', {
            apiCode: effectiveCode,
            response: {
              status: response.status,
              data,
              statusText: response.statusText,
            },
          });
        }
        break;
      case 404:
        error = new NotFoundError(message || 'Not Found');
        break;
      case 408:
        error = new TimeoutError(message || 'Request Timeout');
        break;
      case 409:
        // ✅ CRITICAL: Сохраняем полную структуру данных для правильного извлечения сообщения
        // FastAPI возвращает { detail: "..." } в корне объекта
        const conflictData = errorData || data || { detail: message };
        error = new ConflictError(message || 'Conflict', {
          status: response.status,
          data: conflictData, // Сохраняем полную структуру данных
          statusText: response.statusText
        });
        break;
      case 412:
        error = new ConflictError(message || 'Precondition Failed', {
          status: response.status,
          data: errorData || data || { detail: message },
          statusText: response.statusText
        });
        break;
      case 422:
        // FastAPI validation errors — client/query/body shape; not a transport failure.
        error = new BadRequestError(message || 'Validation failed');
        break;
      case 423:
        error = new DemoReadOnlyError(message || 'Demo Read Only');
        break;
      case 429: {
        const root429 = (data && typeof data === 'object' ? data : null) as Record<string, unknown> | null;
        const detail429 =
          root429?.detail && typeof root429.detail === 'object'
            ? (root429.detail as Record<string, unknown>)
            : null;
        const apiCode429 =
          (typeof root429?.code === 'string' && root429.code) ||
          (typeof detail429?.code === 'string' && detail429.code) ||
          undefined;
        const requestId429 =
          typeof root429?.request_id === 'string'
            ? root429.request_id
            : typeof (errorData as { request_id?: string })?.request_id === 'string'
              ? (errorData as { request_id: string }).request_id
              : undefined;
        const retryAfterHdr429 = response.headers.get('Retry-After');
        const retryAfterSec429 = retryAfterHdr429
          ? Math.max(1, parseInt(retryAfterHdr429, 10) || 60)
          : undefined;
        error = new RateLimitError(message || 'Rate Limit Exceeded', {
          apiCode: apiCode429,
          requestId: requestId429,
          retryAfterSec: retryAfterSec429,
        });
        break;
      }
      case 500:
      case 502:
      case 503:
      case 504: {
        const root = (data && typeof data === 'object' ? data : null) as Record<string, unknown> | null;
        const detail =
          root?.detail && typeof root.detail === 'object'
            ? (root.detail as Record<string, unknown>)
            : null;
        const warming = parseApiWarmingFromBody(root ?? data);
        let apiCode =
          (typeof root?.code === 'string' && root.code) ||
          (typeof detail?.code === 'string' && detail.code) ||
          (typeof root?.error === 'string' && root.error) ||
          (typeof (errorData as any)?.error === 'string' && (errorData as any).error) ||
          (typeof (errorData as any)?.code === 'string' && (errorData as any).code) ||
          undefined;
        if (warming.warming && !apiCode) {
          apiCode = API_WARMING_UP_CODE;
        }
        if (warming.warming && typeof window !== 'undefined') {
          try {
            window.dispatchEvent(
              new CustomEvent('agentstack.api.warming', {
                detail: {
                  code: apiCode || warming.code || API_WARMING_UP_CODE,
                  retryAfterSec: warming.retryAfterSec,
                },
              }),
            );
          } catch {
            /* ignore */
          }
        }
        const requestId =
          typeof root?.request_id === 'string'
            ? root.request_id
            : typeof (errorData as any)?.request_id === 'string'
              ? (errorData as any).request_id
              : undefined;
        const retryAfterHdr = response.headers.get('Retry-After');
        const retryAfterFromHdr = retryAfterHdr
          ? Math.max(1, parseInt(retryAfterHdr, 10) || 0) || undefined
          : undefined;
        const retryAfterSec = retryAfterFromHdr ?? warming.retryAfterSec;
        if (response.status === 503 && apiCode === 'AgentCoinSchemaMissing') {
          logger.warn(
            `HTTP 503 (AgentCoin L0 schema missing) ${config?.method || ''} ${config?.url || ''}`.trim(),
            { requestId, message: message?.slice(0, 200) },
          );
        } else if (warming.warming) {
          logger.debug(
            `HTTP 503 (API warming up) ${config?.method || ''} ${config?.url || ''}`.trim(),
            { retryAfterSec, message: message?.slice(0, 120) },
          );
        }
        if (response.status === 503 && apiCode === 'server_busy') {
          error = new ServerBusyError(message || 'Server busy', response.status, {
            apiCode,
            requestId,
            retryAfterSec,
            retryAfterMs: retryAfterSec != null ? retryAfterSec * 1000 : 1000,
          });
        } else {
          error = new ServerError(message || 'Server Error', response.status, {
            apiCode: apiCode || undefined,
            requestId,
            retryAfterSec,
          });
        }
        break;
      }
      default:
        error = new ServerError(message || `HTTP ${response.status}`, response.status);
    }

    // Apply error interceptor
    if (this.config.errorInterceptor) {
      throw await this.config.errorInterceptor(error);
    }

    this.notifyShellHttpResilience(response.status, config?.url, error);

    throw error;
  }

  private shouldNotRetry(error: AgentStackError, config?: RequestConfig): boolean {
    // Guest omit already fired project_session_required — do not replay the naked request.
    if (config?.omittedBearerForMismatch) {
      return true;
    }
    // Nginx warm-up 503 — retry even on POST (login / mint) while edge recovers.
    if (isApiWarmingUpError(error)) {
      return false;
    }
    if (error instanceof ServerBusyError) {
      return false;
    }
    if (
      error instanceof ServerError &&
      config?.method &&
      config.method !== HTTPMethod.GET
    ) {
      // Bare nginx 502/504 on the first POST (login) must retry; a later 503 list
      // below never runs once this branch returns.
      if (
        (error.status === 502 || error.status === 504) &&
        isBackendReconnectingError(error)
      ) {
        return false;
      }
      return true;
    }
    if (
      error instanceof ServerError &&
      error.status === 503 &&
      (error.apiCode === 'AgentCoinSchemaMissing' ||
        error.apiCode === 'auth_mint_in_progress' ||
        error.apiCode === 'project_key_unavailable' ||
        error.apiCode === 'auth_mint_timeout' ||
        error.apiCode === 'economy_crypto_disabled')
    ) {
      return true;
    }
    return error instanceof BadRequestError ||
           error instanceof UnauthorizedError ||
           error instanceof ForbiddenError ||
           error instanceof NotFoundError ||
           error instanceof DemoReadOnlyError ||
           error instanceof BudgetExceededError;
  }

  // ============================================================================
  // Cache Management
  // ============================================================================

  private beginCacheWriteFence(cacheKey: string): CacheWriteFence {
    const fence: CacheWriteFence = { invalidated: false };
    const fences = this.activeCacheWriteFences.get(cacheKey) ?? new Set<CacheWriteFence>();
    fences.add(fence);
    this.activeCacheWriteFences.set(cacheKey, fences);
    return fence;
  }

  private releaseCacheWriteFence(cacheKey: string, fence?: CacheWriteFence): void {
    if (!fence) return;
    const fences = this.activeCacheWriteFences.get(cacheKey);
    if (!fences) return;
    fences.delete(fence);
    if (fences.size === 0) this.activeCacheWriteFences.delete(cacheKey);
  }

  private async publishCachedGet<T>(
    cacheKey: string,
    config: ScopedRequestConfig,
    response: APIResponse<T>,
    fence: CacheWriteFence,
    identity: RequestIdentityContext,
  ): Promise<void> {
    if (fence.invalidated || !this.isRequestIdentityCurrent(identity)) return;

    this.setCache(cacheKey, response);
    const proteinCacheWrite = this.saveToProteinCache(config, response, identity);
    fence.proteinCacheWrite = proteinCacheWrite;
    try {
      await proteinCacheWrite;
    } finally {
      if (fence.proteinCacheWrite === proteinCacheWrite) {
        fence.proteinCacheWrite = undefined;
      }
    }
  }

  private getCacheKey(config: RequestConfig, identity?: RequestIdentityContext): string {
    const params = config.params ? `?${new URLSearchParams(config.params).toString()}` : '';
    const context = identity ?? (config as ScopedRequestConfig)._requestIdentity;
    const pid = context?.projectScope ?? this.cacheProjectScope(config);
    const authGeneration = context?.authGeneration ?? this.authGeneration;
    const userId = context?.userId ?? 'unknown';
    const switchGeneration = context?.switchGeneration ?? config.switchGeneration ?? this.activeSwitchGeneration;
    return `${config.method}:${config.url}${params}:auth=${authGeneration}:user=${userId}:pid=${pid}:sw=${switchGeneration}`;
  }

  private isCurrentOrUnscopedCacheKey(cacheKey: string): boolean {
    const switchStart = cacheKey.lastIndexOf(':sw=');
    if (switchStart < 0) return false;

    // Match the appended scope suffix rather than parsing URL/params, which may
    // themselves contain strings such as ':pid='.
    const switchSuffix = cacheKey.slice(switchStart);
    const configuredProjectScope =
      normalizeProjectId(this.config.projectId)?.toString() ??
      String(this.config.projectId ?? '');
    return (
      cacheKey.endsWith(`:pid=${configuredProjectScope}${switchSuffix}`) ||
      cacheKey.endsWith(`:pid=${switchSuffix}`)
    );
  }

  /** Effective project scope used by local cache and in-flight request dedupe keys. */
  private cacheProjectScope(config: RequestConfig): string {
    const explicitHeader = readProjectIdHeader(config.headers);
    if (explicitHeader != null) {
      return normalizeProjectId(explicitHeader)?.toString() ?? `invalid:${explicitHeader}`;
    }
    const context = (config as ScopedRequestConfig)._requestIdentity;
    if (context) return context.projectScope;
    const configured = this.config.projectId;
    return normalizeProjectId(configured)?.toString() ?? String(configured ?? '');
  }

  private cacheProjectId(config: RequestConfig): number | undefined {
    return normalizeProjectId(
      readProjectIdHeader(config.headers) ??
        (config as ScopedRequestConfig)._requestIdentity?.projectScope ??
        this.config.projectId,
    );
  }

  private cacheUserId(): number | undefined {
    return this.userIdFromToken(this.authToken);
  }

  private userIdFromToken(token: string | null): number | undefined {
    if (!token) return undefined;
    try {
      const userId = Number(HTTPClient.jwtClaim(token, 'user_id'));
      return Number.isSafeInteger(userId) && userId > 0 ? userId : undefined;
    } catch {
      return undefined;
    }
  }

  private configuredProjectScope(): string {
    return normalizeProjectId(this.config.projectId)?.toString() ?? String(this.config.projectId ?? '');
  }

  private captureRequestIdentity(config: RequestConfig): RequestIdentityContext {
    const authToken = this.authToken;
    const apiKey = this.apiKey;
    const credentials = { authToken, apiKey };
    const initial = Object.freeze({
      authGeneration: this.authGeneration,
      hasBearer: Boolean(authToken?.trim()),
      userId: this.userIdFromToken(authToken),
      projectScope: this.cacheProjectScope(config),
      configuredProjectScope: this.configuredProjectScope(),
      switchGeneration: config.switchGeneration ?? this.activeSwitchGeneration,
    });
    const scopedConfig = config as ScopedRequestConfig;
    scopedConfig._requestIdentity = initial;
    this.requestCredentials.set(initial, credentials);

    // Resolve route-specific project/header rules once, before any cache lookup.
    const requestUrl = this.buildURL(config.url, config.params);
    const headers = this.buildHeaders(config.headers ?? {}, requestUrl, config);
    const authorization = headers.Authorization ?? headers.authorization ?? '';
    const actualToken = String(authorization).replace(/^Bearer\s+/i, '').trim();
    const userId = this.userIdFromToken(actualToken || null);
    const projectHeader = readProjectIdHeader(headers);
    const projectScope = projectHeader == null
      ? initial.projectScope
      : normalizeProjectId(projectHeader)?.toString() ?? `invalid:${projectHeader}`;
    const identity = Object.freeze({
      ...initial,
      hasBearer: Boolean(actualToken),
      userId,
      projectScope,
    });
    if (identity !== initial) {
      this.requestCredentials.set(identity, credentials);
    }
    this.requestHeaders.set(identity, headers);
    return identity;
  }

  private buildBatchHeaders(identity: RequestIdentityContext): Record<string, string> {
    const requestHeaders = this.requestHeaders.get(identity) ?? {};
    const allowed = new Set([
      'authorization',
      'x-api-key',
      'x-project-id',
      'x-user-id',
      HTTPClient.CACHE_EPOCH_HEADER.toLowerCase(),
      HTTPClient.API_KEY_CACHE_EPOCH_HEADER.toLowerCase(),
      'x-auth-mint-grace',
      'x-agentstack-env',
      'x-as-demo',
      'x-as-demo-mode',
      'x-as-demo-id',
      'x-csrf-token',
      'x-request-id',
      'x-trace-id',
    ]);
    return Object.fromEntries(
      Object.entries(requestHeaders).filter(([name]) => allowed.has(name.toLowerCase())),
    );
  }

  private isRequestIdentityCurrent(identity: RequestIdentityContext): boolean {
    return (
      identity.authGeneration === this.authGeneration &&
      identity.switchGeneration === this.activeSwitchGeneration &&
      identity.configuredProjectScope === this.configuredProjectScope()
    );
  }

  private assertRequestIdentityCurrent(identity: RequestIdentityContext): void {
    if (!this.isRequestIdentityCurrent(identity)) throw this.createStaleRequestIdentityError(identity);
  }

  private createStaleRequestIdentityError(
    identity?: Pick<RequestIdentityContext, 'switchGeneration' | 'configuredProjectScope'>,
  ): Error {
    if (
      identity &&
      (identity.switchGeneration !== this.activeSwitchGeneration ||
        identity.configuredProjectScope !== this.configuredProjectScope())
    ) {
      return this.createStaleProjectScopeError();
    }
    const error = new Error('Request cancelled because the authenticated project context changed') as Error & { code: string };
    error.name = 'AbortError';
    error.code = 'auth_context_changed';
    return error;
  }

  private createStaleProjectScopeError(): UnauthorizedError {
    return new UnauthorizedError('Request belongs to a previous project scope', {
      code: 'stale_project_scope',
    });
  }

  private sanitizeRequestConfig(config: RequestConfig): RequestConfig {
    const sanitizedConfig = {
      ...config,
      params: snapshotQueryParams(config.params),
    };
    if (!config.headers) return sanitizedConfig;
    const secretHeaders = new Set([
      'authorization',
      'x-api-key',
      'x-user-token',
      'x-auth-token',
      'x-refresh-token',
      'cookie',
    ]);
    const headers = Object.fromEntries(
      Object.entries(config.headers).filter(([name]) => !secretHeaders.has(name.toLowerCase())),
    );
    return { ...sanitizedConfig, headers };
  }

  private assertConfigRequestIdentityCurrent(config?: RequestConfig): void {
    const identity = (config as ScopedRequestConfig | undefined)?._requestIdentity;
    if (identity) this.assertRequestIdentityCurrent(identity);
  }

  /**
   * Построить queryKey из requestConfig для protein cache
   */
  private buildQueryKey(config: RequestConfig, identity?: RequestIdentityContext): string[] {
    const parts = [config.method, config.url];
    const context = identity ?? (config as ScopedRequestConfig)._requestIdentity;
    
    // Добавить параметры если есть
    if (config.params) {
      const sortedParams = Object.keys(config.params)
        .sort()
        .map(key => `${key}=${config.params![key]}`);
      parts.push(...sortedParams);
    }
    
    // Project scope must match the actual request header, not only SDK defaults.
    const projectScope = context?.projectScope ?? this.cacheProjectScope(config);
    if (projectScope) {
      parts.push(`project_id=${projectScope}`);
    }
    if (context?.userId !== undefined) {
      parts.push(`user_id=${context.userId}`);
    }
    
    return parts;
  }

  /**
   * Сохранить ответ в protein cache
   */
  private async saveToProteinCache<T>(
    config: ScopedRequestConfig,
    response: APIResponse<T>,
    identity: RequestIdentityContext,
  ): Promise<void> {
    if (
      !this.proteinCache ||
      config.method !== HTTPMethod.GET ||
      identity.userId === undefined ||
      !this.isRequestIdentityCurrent(identity)
    ) {
      return;
    }

    try {
      const queryKey = this.buildQueryKey(config, identity);
      
      // Извлечь project_id и user_id из headers если есть
      const projectId = normalizeProjectId(identity.projectScope);
      
      // Попытаться извлечь user_id из токена
      const userId = identity.userId;

      await this.proteinCache.set(
        queryKey,
        response.data,
        {
          ttl: (this.config as any).proteinCacheTTL || 300000,
          project_id: projectId,
          user_id: userId
        }
      );
    } catch (error) {
      logger.warn('Error saving to protein cache:', error);
      // Не прерывать выполнение при ошибке кеширования
    }
  }

  private getFromCache<T>(key: string): APIResponse<T> | null {
    const entry = this.cache.get(key);
    if (!entry) return null;

    const age = Date.now() - entry.timestamp;
    const maxAge = entry.ttl + HTTPClient.STALE_ETAG_MAX_MS;
    if (age > maxAge) {
      this.cache.delete(key);
      return null;
    }
    if (age > entry.ttl) {
      return null;
    }

    return entry.data as APIResponse<T>;
  }

  private setCache<T>(key: string, response: APIResponse<T>): void {
    const etag =
      response.headers['etag'] ??
      response.headers['ETag'] ??
      (response.headers as Record<string, string>)['etag'];
    if (!etag) return;

    this.cache.set(key, {
      data: response,
      etag: String(etag),
      timestamp: Date.now(),
      ttl: 5 * 60 * 1000 // 5 minutes
    });
  }

  public clearCache(): void {
    const pendingProteinWrites: Promise<void>[] = [];
    for (const fences of this.activeCacheWriteFences.values()) {
      for (const fence of fences) {
        fence.invalidated = true;
        if (fence.proteinCacheWrite) pendingProteinWrites.push(fence.proteinCacheWrite);
      }
    }
    this.requestQueue.clear();
    this.requestQueueTimestamps.clear();
    this.requestBatcher?.clear();
    this.cache.clear();
    // Clear the persistent ProteinCache (IndexedDB) so a newly-logged-in user
    // never sees a previous user's cached responses during the 5-minute TTL window.
    if (this.proteinCache) {
      void Promise.all(pendingProteinWrites.map((write) => write.catch(() => {})))
        .then(() => this.proteinCache?.clear())
        .catch((e) => {
        // Best-effort: log but don't block the caller
        console.warn('[HTTPClient] Failed to clear ProteinCache:', e);
      });
    }
  }

  /**
   * Evict all cached responses whose URL contains the given substring from both
   * the in-memory ETag cache and the persistent ProteinCache (IndexedDB).
   *
   * Use after mutations that affect a specific endpoint (e.g. connect/disconnect OAuth
   * provider) so that the next React Query refetch hits the network, not a stale cache.
   *
   * @param urlSubstring - A substring of the URL to match (e.g. '/api/oauth2/connected-providers')
   */
  public async evictCacheByUrl(urlSubstring: string): Promise<void> {
    // Fence active cacheable GETs first. Their response may still reach its caller,
    // but it must not republish an entry after this URL has been evicted.
    const pendingProteinWrites: Promise<void>[] = [];
    for (const [cacheKey, fences] of this.activeCacheWriteFences) {
      if (
        !cacheKey.includes(urlSubstring) ||
        !this.isCurrentOrUnscopedCacheKey(cacheKey)
      ) {
        continue;
      }
      for (const fence of fences) {
        fence.invalidated = true;
        if (fence.proteinCacheWrite) pendingProteinWrites.push(fence.proteinCacheWrite);
      }
    }

    // 1. Remove matching entries from the in-memory ETag cache.
    //    Cache keys have the format "METHOD:URL?params", so a plain includes() check works.
    for (const key of Array.from(this.cache.keys())) {
      if (key.includes(urlSubstring) && this.isCurrentOrUnscopedCacheKey(key)) {
        this.cache.delete(key);
      }
    }

    // Detach the pre-eviction flights before awaiting IndexedDB so new callers
    // cannot join a response that is already fenced from cache publication.
    for (const [key, request] of this.requestQueue) {
      if (
        key.includes(urlSubstring) &&
        this.isCurrentOrUnscopedCacheKey(key) &&
        this.requestQueue.get(key) === request
      ) {
        this.requestQueue.delete(key);
        this.requestQueueTimestamps.delete(key);
      }
    }

    // A ProteinCache write that began before the fence must finish before the
    // persistent delete, or it could recreate the stale entry after eviction.
    await Promise.all(pendingProteinWrites.map((write) => write.catch(() => {})));

    // 2. Remove from ProteinCache (IndexedDB).
    //    ProteinCache keys are string[] built by buildQueryKey: ['METHOD', 'URL', ...params].
    //    Query keys may contain a nested URL and params; user scope is mandatory.
    if (this.proteinCache) {
      const projectId = normalizeProjectId(this.config.projectId);
      const userId = this.cacheUserId();
      if (userId !== undefined) {
        await this.proteinCache.deleteByUrlSubstring(urlSubstring, {
          project_id: projectId,
          user_id: userId,
        });
      }
      // Missing JWT user scope intentionally skips persistent eviction. The URL-only
      // API cannot safely identify entries for an anonymous or different principal.
    }

  }

  /**
   * Clear the client request queue / retry maps only.
   * Does **not** abort in-flight ``fetch`` (no AbortController).
   * Login / mint must also call ``auth.invalidateSessionBootstrap()`` so a stale
   * bootstrap GET cannot complete with a terminated JTI (AUTH-RACE-02).
   */
  public cancelPendingRequests(): void {
    // ✅ MEMORY LEAK FIX: Очищаем и очередь, и timestamps
    this.requestQueue.clear();
    this.requestQueueTimestamps.clear();
  }

  // ✅ MEMORY LEAK FIX: Очистка устаревших записей из Maps
  private cleanupStaleRetryEntries(): void {
    const now = Date.now();
    const MAX_AGE = 10 * 60 * 1000; // 10 минут
    const MAX_SIZE = HTTPClient.MAX_RETRY_MAP_SIZE; // Используем константу

    let cleanedCount = 0;

    // Очистка lastRetryTime (удаляем записи старше MAX_AGE) - это основной источник устаревших данных
    const staleUrls: string[] = [];
    this.lastRetryTime.forEach((timestamp, url) => {
      if (now - timestamp > MAX_AGE) {
        staleUrls.push(url);
      }
    });
    staleUrls.forEach(url => {
      this.urlRetryCounts.delete(url);
      this.urlRetryDelays.delete(url);
      this.lastRetryTime.delete(url);
      this.refreshRetryDepth.delete(url);
      cleanedCount++;
    });
    if (staleUrls.length > 0) {
      logger.debug(`Cleaned up ${staleUrls.length} expired retry entries (older than ${MAX_AGE}ms)`);
    }

    // ✅ MEMORY LEAK FIX: Очистка по размеру (если Maps все еще слишком большие после очистки по времени)
    const mapsToCheck = [
      { map: this.urlRetryCounts, name: 'urlRetryCounts' },
      { map: this.urlRetryDelays, name: 'urlRetryDelays' },
      { map: this.lastRetryTime, name: 'lastRetryTime' },
      { map: this.refreshRetryDepth, name: 'refreshRetryDepth' }
    ];

    mapsToCheck.forEach(({ map, name }) => {
      if (map.size > MAX_SIZE) {
        // Удаляем самые старые записи до достижения MAX_SIZE
        // Используем lastRetryTime как источник приоритета (удаляем самые старые)
        const entries = Array.from(this.lastRetryTime.entries())
          .sort((a, b) => a[1] - b[1]) // Сортируем по времени (старые первыми)
          .slice(0, map.size - MAX_SIZE);
        
        entries.forEach(([url]) => {
          this.urlRetryCounts.delete(url);
          this.urlRetryDelays.delete(url);
          this.lastRetryTime.delete(url);
          this.refreshRetryDepth.delete(url);
          cleanedCount++;
        });
        logger.debug(`Cleaned up ${entries.length} entries from ${name} (size limit: ${MAX_SIZE})`);
      }
    });

    // ✅ MEMORY LEAK FIX: Очистка requestQueue от устаревших запросов (старше 30 секунд)
    const REQUEST_QUEUE_TIMEOUT = 30 * 1000; // 30 секунд
    const staleQueueKeys: string[] = [];
    this.requestQueueTimestamps.forEach((timestamp, key) => {
      if (now - timestamp > REQUEST_QUEUE_TIMEOUT) {
        staleQueueKeys.push(key);
      }
    });
    if (staleQueueKeys.length > 0) {
      staleQueueKeys.forEach(key => {
        this.requestQueue.delete(key);
        this.requestQueueTimestamps.delete(key);
      });
      logger.debug(`Cleaned up ${staleQueueKeys.length} expired requests from queue (older than ${REQUEST_QUEUE_TIMEOUT}ms)`);
    }
    
    // Также очищаем если очередь слишком большая (более 50 запросов)
    if (this.requestQueue.size > 50) {
      // Удаляем самые старые запросы
      const entries = Array.from(this.requestQueueTimestamps.entries())
        .sort((a, b) => a[1] - b[1]) // Сортируем по времени (старые первыми)
        .slice(0, Math.floor(this.requestQueue.size / 2));
      
      entries.forEach(([key]) => {
        this.requestQueue.delete(key);
        this.requestQueueTimestamps.delete(key);
      });
      logger.debug(`Cleaned up ${entries.length} oldest requests from queue (size limit: 50)`);
    }

    // Очистка очереди ожидающих запросов (удаляем запросы старше 30 секунд)
    const REQUEST_TIMEOUT = 30 * 1000; // 30 секунд
    const validPendingRequests = this.pendingRequestsDuringRefresh.filter(({ startTime }) => {
      return now - startTime < REQUEST_TIMEOUT;
    });
    const removedPendingCount = this.pendingRequestsDuringRefresh.length - validPendingRequests.length;
    if (removedPendingCount > 0) {
      // Отклоняем устаревшие запросы
      const removed = this.pendingRequestsDuringRefresh.filter(({ startTime }) => {
        return now - startTime >= REQUEST_TIMEOUT;
      });
      removed.forEach(({ reject }) => {
        reject(new TimeoutError('Request timeout while waiting for token refresh'));
      });
      this.pendingRequestsDuringRefresh = validPendingRequests;
      logger.debug(`Cleaned up ${removedPendingCount} expired pending requests`);
    }

    if (cleanedCount > 0) {
      logger.debug(`Total cleaned up: ${cleanedCount} stale entries from retry Maps`);
    }
  }

  // ✅ MEMORY LEAK FIX: Полная очистка состояния HTTPClient
  public cleanup(): void {
    logger.debug('Cleaning up HTTPClient state...');

    // ✅ MEMORY LEAK FIX: Останавливаем cleanupInterval
    this.stopCleanupInterval();

    // Очистка всех Maps
    this.urlRetryCounts.clear();
    this.urlRetryDelays.clear();
    this.lastRetryTime.clear();
    this.refreshRetryDepth.clear();
    this.requestQueue.clear();
    this.requestQueueTimestamps.clear(); // ✅ MEMORY LEAK FIX: Очищаем timestamps

    // Сброс счетчиков
    this.refreshAttempts = 0;
    this.globalRefreshAttempts = 0;
    this.globalRefreshAttemptsResetTime = 0;
    this.lastRefreshTime = 0;
    this.refreshBlockedUntil = 0;
    this.globalRefreshDepth = 0; // ✅ MEMORY LEAK FIX: Сбрасываем глобальную глубину
    this.retryRecursionDepth = 0; // ✅ MEMORY LEAK FIX: Сбрасываем счетчик глубины retry

    // Очистка очереди ожидающих запросов
    const pending = [...this.pendingRequestsDuringRefresh];
    this.pendingRequestsDuringRefresh = [];
    const error = new UnauthorizedError('Session expired - cleanup called');
    pending.forEach(({ reject }) => {
      reject(error);
    });

    // Освобождение lock
    this.refreshLock = null;
    this.isRefreshingToken = false;

    // Очистка кэша
    this.clearCache();
    this.clearCacheEpoch();

    // Очистка proteinCache
    if (this.proteinCache) {
      // Если есть метод clear в proteinCache
      try {
        (this.proteinCache as any).clear?.();
      } catch (e) {
        // Игнорируем ошибки
      }
    }

    logger.debug('HTTPClient state cleaned up');
  }

  // ============================================================================
  // Utility Methods
  // ============================================================================

  private buildRequestConfig(config: Partial<RequestConfig>): RequestConfig {
    const isFormData = config.body instanceof FormData;
    const defaultHeaders: Record<string, string> = {
      'Accept': 'application/json',
      'X-API-Key': this.config.apiKey,
      ...this.config.defaultHeaders,
      ...config.headers
    };

    // HTTP header names are case-insensitive. Canonicalize this scope header before
    // cache/dedupe keys are made and before the fetch/batch paths consume it.
    const projectIdHeader =
      readProjectIdHeader(config.headers) ??
      readProjectIdHeader(this.config.defaultHeaders) ??
      readProjectIdHeader(defaultHeaders);
    if (projectIdHeader != null) {
      for (const key of Object.keys(defaultHeaders)) {
        if (key.toLowerCase() === 'x-project-id') delete defaultHeaders[key];
      }
      defaultHeaders['X-Project-ID'] = projectIdHeader;
    }

    // Don't set Content-Type for FormData, let browser set it with boundary
    if (!isFormData) {
      defaultHeaders['Content-Type'] = 'application/json';
    }
    if (this.config.sandboxEnv) {
      defaultHeaders['X-AgentStack-Env'] = String(this.config.sandboxEnv);
    }

    return {
      url: config.url || '',
      method: config.method || HTTPMethod.GET,
      headers: defaultHeaders,
      body: config.body,
      params: snapshotQueryParams(config.params),
      timeout:
        config.timeout ??
        (config.useAiTimeout
          ? this.config.aiTimeout ?? 180_000
          : this.config.timeout),
      retry: config.retry,
      idempotencyKey: config.idempotencyKey,
      skipCache: config.skipCache || false,
      skipAuthStateCheck: config.skipAuthStateCheck || false,
      skipAuthCriticalDefer: config.skipAuthCriticalDefer || false,
      skipBatching: config.skipBatching,
      signal: config.signal,
      fetchPriority: config.fetchPriority,
      useAiTimeout: config.useAiTimeout,
      switchGeneration: config.switchGeneration ?? this.activeSwitchGeneration,
      _epochRetry: config._epochRetry === true,
    };
  }

  private buildRetryConfig(config?: Partial<RetryConfig>): RetryConfig {
    return {
      maxAttempts: config?.maxAttempts ?? this.config.retryAttempts,
      delay: config?.delay || this.config.retryDelay,
      baseDelay: config?.baseDelay || this.config.retryDelay,
      maxDelay: config?.maxDelay || 30000,
      backoffMultiplier: config?.backoffMultiplier || 2,
      jitter: config?.jitter !== false
    };
  }

  private buildURL(url: string, params?: Record<string, any>): string {
    const baseUrl = this.config.baseUrl.replace(/\/$/, '');

    // ✅ CRITICAL FIX: Log baseUrl to debug production issues
    if (!baseUrl || baseUrl === '/api' || baseUrl === '') {
      logger.error('❌ CRITICAL: HTTPClient baseUrl is empty or invalid!', {
        baseUrl,
        configBaseUrl: this.config.baseUrl,
        apiBase: this.config.apiBase,
        url
      });
    }

    // Philosophy v0.2.11: URL Minimalism - Apply baseUrl prefix to all relative URLs
    // baseUrl already contains /api prefix from constructor
    // ✅ CRITICAL: Remove trailing slash from url to prevent double slashes
    let cleanUrl = url.replace(/\/$/, '');
    // ✅ Avoid double /api/: if baseUrl ends with /api and path starts with /api/, use path without leading /api
    if (baseUrl.endsWith('/api') && (cleanUrl.startsWith('/api/') || cleanUrl === '/api')) {
      cleanUrl = cleanUrl.replace(/^\/api/, '') || '/';
    }

    // ✅ CRITICAL FIX: Handle absolute URLs (starting with http/https) vs relative URLs
    let fullUrl: string;
    if (cleanUrl.startsWith('http://') || cleanUrl.startsWith('https://')) {
      // Absolute URL - use as-is (but ensure it has /api/ prefix if needed)
      fullUrl = cleanUrl;
    } else {
      // Relative URL - combine with baseUrl
      // ✅ CRITICAL FIX: baseUrl should already contain /api/ prefix from constructor
      // If url starts with /, it's already absolute path, just combine
      if (!baseUrl || baseUrl === '/api' || baseUrl === '') {
        let fallbackBaseUrl = '/api';
        if (typeof window !== 'undefined') {
          const isProduction = window.location.protocol === 'https:' ||
                              !window.location.hostname.includes('localhost');
          fallbackBaseUrl = isProduction
            ? `${window.location.origin}/api`
            : AGENTSTACK_DEV_API_BASE;
        }
        logger.warn('⚠️ HTTPClient baseUrl is empty, using fallback:', {
          originalBaseUrl: baseUrl,
          fallbackBaseUrl,
          url
        });
        fullUrl = `${fallbackBaseUrl}${cleanUrl.startsWith('/') ? cleanUrl : '/' + cleanUrl}`;
      } else {
        fullUrl = `${baseUrl}${cleanUrl.startsWith('/') ? cleanUrl : '/' + cleanUrl}`;
      }
    }

    // ✅ CRITICAL FIX: Ensure port 8000 is preserved if baseUrl contains it
    // This is critical for production where API runs on port 8000
    if (baseUrl.includes(':8000') && !fullUrl.includes(':8000') && fullUrl.startsWith('http')) {
      try {
        const urlObj = new URL(fullUrl);
        urlObj.port = '8000';
        fullUrl = urlObj.toString();
        logger.debug('🔍 SDK buildURL: Port 8000 restored', { original: fullUrl, restored: urlObj.toString() });
      } catch (e) {
        // If URL parsing fails, try to add port manually
        const hostMatch = fullUrl.match(/(https?:\/\/[^\/:]+)/);
        if (hostMatch && !fullUrl.includes(':')) {
          fullUrl = fullUrl.replace(hostMatch[1], `${hostMatch[1]}:8000`);
        }
      }
    }

    // ✅ Logger автоматически отключает debug логи в production
    logger.debug('🔍 SDK buildURL:', { url, baseUrl, fullUrl, hasParams: !!params, params });

    // Fix: Don't add ? if params is empty or undefined
    if (!params || Object.keys(params).length === 0) {
      logger.debug('🔍 SDK buildURL: No params, returning URL without query string');
      return fullUrl;
    }

    // ✅ FIX: For relative URLs in browser, don't use URL constructor
    // Just append query parameters manually
    logger.debug('🔍 SDK buildURL: Processing params', { params, paramsType: typeof params, paramsKeys: Object.keys(params || {}) });
    const queryString = Object.entries(params)
      .filter(([key, value]) => {
        // ✅ CRITICAL FIX: Filter out undefined, null, and objects
        if (value === undefined || value === null) {
          logger.debug(`🔍 SDK buildURL: Skipping ${key} (undefined/null)`);
          return false;
        }
        if (typeof AbortSignal !== 'undefined' && value instanceof AbortSignal) {
          logger.debug(`🔍 SDK buildURL: Skipping ${key} (AbortSignal — pass via fetch options, not query string)`);
          return false;
        }
        // Skip objects and arrays - these should not be in query params
        if (typeof value === 'object' && !Array.isArray(value)) {
          logger.warn(`⚠️ Skipping object parameter in query string. Objects should be flattened.`, { 
            key, 
            valueType: typeof value,
            value 
          });
          return false;
        }
        logger.debug(`🔍 SDK buildURL: Including param ${key}=${value} (type: ${typeof value})`);
        return true;
      })
      .map(([key, value]) => {
        // Don't serialize objects to JSON - use direct string conversion
        // Objects should be flattened or passed as individual parameters
        const stringValue = String(value);
        return `${encodeURIComponent(key)}=${encodeURIComponent(stringValue)}`;
      })
      .join('&');
    
    logger.debug('🔍 SDK buildURL: Query string built', { queryString, queryStringLength: queryString.length });

    // ✅ CRITICAL: Don't add ? if queryString is empty
    if (!queryString || queryString.length === 0) {
      return fullUrl;
    }

    const separator = fullUrl.includes('?') ? '&' : '?';
    const finalUrl = `${fullUrl}${separator}${queryString}`;

    // ✅ Logger автоматически отключает debug логи в production
    logger.debug('✅ SDK buildURL final:', { finalUrl });

    return finalUrl;
  }

  /**
   * Resolve a relative API path to an absolute URL (query params optional).
   * Use for streaming/SSE with `fetch` where the standard `get/post` helpers are not suitable.
   */
  public resolveApiUrl(path: string, params?: Record<string, any>): string {
    return this.buildURL(path, params);
  }

  /**
   * Headers for a browser `fetch`, matching auth/api-key behavior of the HTTP client.
   */
  public buildFetchHeaders(extra: Record<string, string> = {}, url?: string): Record<string, string> {
    return this.buildHeaders(extra, url);
  }

  /**
   * Run session interceptor (vault↔JWT) then build headers — use for SSE/blob fetch
   * that bypasses HTTPClient.request (so GET batch 401 cannot reappear on streams).
   */
  public async alignSessionThenBuildHeaders(
    extra: Record<string, string> = {},
    url?: string,
  ): Promise<Record<string, string>> {
    if (this.config.requestInterceptor) {
      await this.config.requestInterceptor({
        url: url || '/',
        method: HTTPMethod.GET,
        headers: extra,
        skipAuthStateCheck: true,
        skipBatching: true,
      } as RequestConfig);
    }
    return this.buildHeaders(extra, url);
  }

  /** Capture server epoch so subsequent requests can assert freshness (CFD-02). */
  private captureCacheEpochFromResponse(response: Response): void {
    try {
      const raw =
        response.headers.get(HTTPClient.CACHE_EPOCH_HEADER) ||
        response.headers.get(HTTPClient.CACHE_EPOCH_HEADER.toLowerCase());
      if (raw != null && String(raw).trim() !== '') {
        this.cacheEpoch = String(raw).trim();
      }
      const apiKeyRaw =
        response.headers.get(HTTPClient.API_KEY_CACHE_EPOCH_HEADER) ||
        response.headers.get(HTTPClient.API_KEY_CACHE_EPOCH_HEADER.toLowerCase());
      if (apiKeyRaw != null && String(apiKeyRaw).trim() !== '') {
        this.apiKeyCacheEpoch = String(apiKeyRaw).trim();
      }
    } catch {
      // ignore
    }
  }

  /** Clear client epoch (logout / auth reset). */
  public clearCacheEpoch(): void {
    this.cacheEpoch = null;
    this.apiKeyCacheEpoch = null;
  }

  private buildHeaders(customHeaders: Record<string, string>, url?: string, config?: RequestConfig): Record<string, string> {
    const identity = (config as ScopedRequestConfig | undefined)?._requestIdentity;
    const credentials = identity ? this.requestCredentials.get(identity) : undefined;
    const authToken = identity ? credentials?.authToken ?? null : this.authToken;
    const apiKey = identity ? credentials?.apiKey ?? null : this.apiKey;
    const hasRequestIdentity = Boolean(identity);
    // ✅ CRITICAL FIX: Загружаем токены из localStorage, если они отсутствуют
    // Hosted guest (skipStorageTokenHydration): never inherit SPA ecosystem JWT.
    if (
      !hasRequestIdentity &&
      typeof window !== 'undefined' &&
      (!authToken || !apiKey) &&
      !this.config.skipStorageTokenHydration
    ) {
      this.refreshTokensFromStorage();
    }
    
    // Clean customHeaders to remove any malformed values
    // ✅ CRITICAL: Remove Authorization header from customHeaders - it should only be set from authToken
    // This prevents "Bearer " (with space but no token) from being set incorrectly
    const cleanCustomHeaders: Record<string, string> = {};
    let presetBearer = '';
    for (const [key, value] of Object.entries(customHeaders)) {
      // Skip Authorization header - it will be set from authToken below,
      // unless this preset JWT already matches the outgoing X-Project-ID.
      if (key.toLowerCase() === 'authorization') {
        presetBearer = String(value || '').replace(/^Bearer\s+/i, '').trim();
        continue;
      }
      if (value && typeof value === 'string') {
        // Remove any leading commas or spaces from header values
        const cleanValue = value.replace(/^[,\s]+/, '').trim();
        if (cleanValue.length > 0) {
          cleanCustomHeaders[key] = cleanValue;
        }
      }
    }
    
    const headers: Record<string, string> = { ...cleanCustomHeaders };

    // Scale CFD-02: echo last auth:session epoch for warm L1 fail-closed.
    // Skip during post-login grace — login just bumped the server epoch; echoing the
    // pre-login value causes cache_epoch_stale on /auth/me/bootstrap (AUTH-EPOCH-01).
    if (
      this.cacheEpoch &&
      !headers[HTTPClient.CACHE_EPOCH_HEADER] &&
      !this.isInPostLoginGrace()
    ) {
      headers[HTTPClient.CACHE_EPOCH_HEADER] = this.cacheEpoch;
    }

    if (
      this.apiKeyCacheEpoch &&
      !headers[HTTPClient.API_KEY_CACHE_EPOCH_HEADER] &&
      !headers[HTTPClient.API_KEY_CACHE_EPOCH_HEADER.toLowerCase()]
    ) {
      headers[HTTPClient.API_KEY_CACHE_EPOCH_HEADER] = this.apiKeyCacheEpoch;
    }

    // Debug logging (logger automatically disables in production)
    logger.debug('SDK buildHeaders debug', {
      hasAuthToken: !!authToken,
      authTokenLength: authToken?.length || 0,
      hasApiKey: !!apiKey,
      apiKeyLength: apiKey?.length || 0,
      url: url,
      authTokenPreview: authToken ? maskSecretForLog(authToken) : 'null',
      apiKeyPreview: apiKey ? maskSecretForLog(apiKey) : 'null',
      customHeadersKeys: Object.keys(customHeaders)
    });

    // Add Authorization header if token exists and is valid
    if (authToken && typeof authToken === 'string' && authToken.trim().length > 0) {
      // Remove any leading/trailing whitespace, newlines, and invalid characters
      let cleanToken = authToken.trim()
        .replace(/^[,\s\n\r]+/g, '') // Remove leading commas, spaces, newlines
        .replace(/[,\s\n\r]+$/g, '')  // Remove trailing commas, spaces, newlines
        .replace(/\s+/g, '');         // Remove all internal whitespace
      
      // ✅ CRITICAL: Remove prefix pattern "number:number:" if present (e.g., "4:1:eyJ...")
      // Tokens should be pure JWT format without prefixes
      cleanToken = cleanToken.replace(/^\d+:\d+:/, '');
      
      // Validate JWT format (should have 3 parts separated by dots)
      const jwtParts = cleanToken.split('.');
      if (jwtParts.length === 3 && cleanToken.length > 0) {
        headers['Authorization'] = `Bearer ${cleanToken}`;
        logger.debug('✅ Authorization header set', {
          url,
          tokenLength: cleanToken.length,
          tokenPreview: maskSecretForLog(cleanToken),
          jwtParts: jwtParts.length,
          format: 'jwt'
        });
      } else if (cleanToken.length > 0) {
        // If not a JWT, still set it (might be a different format like hybrid_key)
        headers['Authorization'] = `Bearer ${cleanToken}`;
        logger.debug('⚠️ Authorization header set (non-JWT format)', {
          url,
          tokenLength: cleanToken.length,
          tokenPreview: maskSecretForLog(cleanToken),
          jwtParts: jwtParts.length
        });
      } else {
        // ✅ CRITICAL: Remove Authorization header if token is empty after cleaning
        // This prevents "Bearer " (with space but no token) from being sent
        delete headers['Authorization'];
        logger.warn('❌ Authorization header NOT set - token is empty after cleaning', {
          url,
          originalTokenLength: authToken.length,
          originalTokenPreview: maskSecretForLog(authToken)
        });
      }
    } else {
      // ✅ CRITICAL: Remove Authorization header if no token exists
      // This prevents "Bearer " (with space but no token) from being sent
      delete headers['Authorization'];
      // Anonymous / API-key-only / post-logout: missing Bearer is expected — avoid WARN spam in console.
      logger.debug('Authorization header not set (no bearer token)', {
        url,
        hasAuthToken: !!authToken,
        authTokenType: typeof authToken,
        authTokenLength: authToken?.length || 0
      });
    }

    // LEC P3-02: post-mint grace on all requests in the window — BE downgrades
    // terminated-JTI noise (incident mint_grace=False after restart/mint race).
    if (this.isInPostLoginGrace()) {
      headers['X-Auth-Mint-Grace'] = '1';
    }

    // ✅ Fix: Add API key header - API key is REQUIRED for /auth/login to validate project
    // Only skip for /auth/refresh (uses token refresh, not API key)
    const isRefreshEndpoint = url ? url.includes('/auth/refresh') : false;
    const callerApiKey = headers['X-API-Key'] || headers['x-api-key'];
    if (
      !callerApiKey &&
      apiKey &&
      typeof apiKey === 'string' &&
      apiKey.trim().length > 0 &&
      !isRefreshEndpoint
    ) {
      // Remove any leading/trailing whitespace, newlines, and invalid characters
      let cleanApiKey = apiKey.trim()
        .replace(/^[,\s\n\r]+/g, '') // Remove leading commas, spaces, newlines
        .replace(/[,\s\n\r]+$/g, '')  // Remove trailing commas, spaces, newlines
        .replace(/\s+/g, '');         // Remove all internal whitespace
      
      if (cleanApiKey.length > 0) {
        // ✅ Fix: Use X-API-Key (with capital I) to match server expectation
        headers['X-API-Key'] = cleanApiKey;
        logger.debug('✅ X-API-Key header set', {
          url,
          apiKeyLength: cleanApiKey.length,
          apiKeyPreview: maskSecretForLog(cleanApiKey)
        });
      } else {
        logger.warn('❌ X-API-Key header NOT set - API key is empty after cleaning', {
          url,
          originalApiKeyLength: apiKey.length,
          originalApiKeyPreview: maskSecretForLog(apiKey)
        });
      }
    } else if (!callerApiKey) {
      // Session/JWT-only browser clients often have no API key; public routes need neither — debug only.
      logger.debug('X-API-Key header not set', {
        url,
        hasApiKey: !!apiKey,
        apiKeyType: typeof apiKey,
        apiKeyLength: apiKey?.length || 0,
        isRefreshEndpoint
      });
    }

    // Add project context
    // ✅ CRITICAL: For login endpoint, always use project_id=1 (ecosystem)
    // Authorization is always through ecosystem, then session is created for target project based on API key
    const isAuthEndpoint = url ? isSessionAuthEndpoint(url) : false;
    const isSwitchProject = url ? isSwitchProjectEndpoint(url) : false;
    const hasProjectIdHeader = Boolean(headers['X-Project-ID'] || headers['x-project-id']);

    // Storage routes often pass explicit project_id in the query (e.g. ecosystem PID for messenger).
    // Align X-Project-ID with that param — otherwise this block would overwrite any caller header
    // with config.projectId (selected UI project), breaking ecosystem-scoped listings.
    let storageUrlProjectId: string | undefined;
    if (url && !isAuthEndpoint) {
      const lower = url.toLowerCase();
      if (lower.includes('/storage/') || lower.includes('/admin/storage/')) {
        const m = url.match(/[?&]project_id=(\d+)/i);
        if (m?.[1]) {
          storageUrlProjectId = m[1];
        }
      }
    }

    if (isAuthEndpoint && url && url.includes('/auth/login')) {
      headers['X-Project-ID'] = String(ECOSYSTEM_PROJECT_ID);
    } else if (isSwitchProject && authToken?.trim()) {
      const switchPid = jwtProjectIdFromToken(authToken);
      headers['X-Project-ID'] = String(
        switchPid != null && Number.isFinite(switchPid) ? switchPid : ECOSYSTEM_PROJECT_ID,
      );
      if (headers['Authorization'] && typeof window !== 'undefined') {
        try {
          window.dispatchEvent(
            new CustomEvent('agentstack.auth.beacon', {
              detail: {
                name: 'auth.sdk.switch_bearer_preserved',
                project_id: switchPid ?? ECOSYSTEM_PROJECT_ID,
              },
            }),
          );
        } catch {
          /* ignore */
        }
      }
    } else if (storageUrlProjectId) {
      headers['X-Project-ID'] = storageUrlProjectId;
    } else if (!hasProjectIdHeader && (identity?.projectScope || this.config.projectId)) {
      headers['X-Project-ID'] = identity?.projectScope || String(this.config.projectId);
    }

    // PAT / identity / user catalog: align header with JWT pid (G-A155 / G-A157).
    if (
      url &&
      isUserScopedSessionPath(url) &&
      authToken &&
      authToken.trim().length > 0
    ) {
      const jwtPid = jwtProjectIdFromToken(authToken);
      if (jwtPid != null && Number.isFinite(jwtPid) && jwtPid > 0) {
        headers['X-Project-ID'] = String(jwtPid);
      }
    }

    const overviewProjectId =
      url && isProjectOverviewApiPath(url) ? requestProjectId(url) : null;
    if (overviewProjectId != null) {
      headers['X-Project-ID'] = String(overviewProjectId);
    }

    // V3.2 H1: shared resolveRequestProjectContext — one identity Bearer, header is the workspace.
    const headerPidNow = String(headers['X-Project-ID'] || headers['x-project-id'] || '');
    const presetPid = presetBearer ? jwtProjectIdFromToken(presetBearer) : null;
    const presetMatchesHeader =
      Boolean(presetBearer) &&
      presetPid != null &&
      headerPidNow !== '' &&
      String(presetPid) === headerPidNow;
    if (presetMatchesHeader) {
      headers['Authorization'] = `Bearer ${presetBearer}`;
    }
    let omittedBearerForMismatch = false;
    if (
      authToken &&
      authToken.trim().length > 0 &&
      !isAuthEndpoint &&
      !presetMatchesHeader
    ) {
      const headerPidRaw = headers['X-Project-ID'] || headers['x-project-id'] || '';
      const binding = resolveRequestProjectContext({
        headerProjectId: headerPidRaw ? Number(headerPidRaw) : null,
        jwtProjectId: jwtProjectIdFromToken(authToken),
        vaultToken: authToken,
        requestPath: url || '',
      });
      if (binding.projectId) {
        headers['X-Project-ID'] = String(binding.projectId);
      }
      if (binding.bearer) {
        headers['Authorization'] = `Bearer ${binding.bearer}`;
      } else if (binding.mode === 'guest') {
        delete headers['Authorization'];
        delete headers['authorization'];
        omittedBearerForMismatch = true;
        if (config) {
          config.omittedBearerForMismatch = true;
        }
      } else {
        headers['Authorization'] = `Bearer ${authToken}`;
      }
    }

    // Add user context for authenticated requests (skip for auth endpoints)
    // Do not attach X-User-ID when Bearer was omitted for project mismatch (guest scope).
    if (
      authToken &&
      authToken.trim().length > 0 &&
      !isAuthEndpoint &&
      !omittedBearerForMismatch
    ) {
      // Extract user_id from JWT token (simple decode without validation for header)
      try {
        const tokenParts = authToken.split('.');
        if (tokenParts.length === 3) {
          const payload = JSON.parse(atob(tokenParts[1]));
          if (payload.user_id) {
            headers['X-User-ID'] = String(payload.user_id);
          }
        }
      } catch (error) {
        // Silently ignore JWT decode errors
        logger.warn('Failed to extract user_id from token for X-User-ID header');
      }
    }

    // Add demo context
    if (this.config.demoMode) {
      headers['X-AS-Demo'] = '1';
      headers['X-AS-Demo-Mode'] = this.config.demoMode;
      if (identity?.projectScope || this.config.projectId) {
        headers['X-AS-Demo-Id'] = identity?.projectScope || String(this.config.projectId);
      }
    }

    const { requestId, traceId } = getOrCreateCorrelationIds(headers);
    if (!headers['X-Request-Id'] && !headers['x-request-id']) {
      headers['X-Request-Id'] = requestId;
    }
    if (!headers['X-Trace-Id'] && !headers['x-trace-id']) {
      headers['X-Trace-Id'] = traceId;
    }

    applyCsrfHeader(headers);

    const lowerProjectId = headers['x-project-id'];
    const upperProjectId = headers['X-Project-ID'];
    if (
      lowerProjectId &&
      upperProjectId &&
      String(lowerProjectId) !== String(upperProjectId)
    ) {
      logger.warn('SDK conflicting project id headers; keeping X-Project-ID', {
        xProjectId: upperProjectId,
        legacyLower: lowerProjectId,
      });
    }
    const mergedProjectId = upperProjectId || lowerProjectId;
    delete headers['x-project-id'];
    if (mergedProjectId) {
      const pidNum = Number(mergedProjectId);
      if (Number.isFinite(pidNum) && pidNum > 0) {
        headers['X-Project-ID'] = String(Math.trunc(pidNum));
      } else {
        delete headers['X-Project-ID'];
      }
    }

    return headers;
  }

  private getAuthTokenFromStorage(): string | null {
    // Try to get token from browser storage (for frontend)
    if (typeof window !== 'undefined') {
      return getStorageItem('access_token') || 
             sessionStorage.getItem('access_token') || 
             getStorageItem('api_key') ||
             sessionStorage.getItem('api_key');
    }
    
    // For Node.js environments, return null (tokens should be passed explicitly)
    return null;
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    const contentType = response.headers.get('content-type') ?? '';
    // Single-read body parse — avoids json()+text() double-consume (switch-project / brotli).
    const buf = await response.arrayBuffer();
    if (buf.byteLength === 0) {
      if (contentType.includes('application/json')) {
        return null as T;
      }
      return '' as T;
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    if (contentType.includes('application/json')) {
      try {
        return JSON.parse(text) as T;
      } catch (parseErr) {
        throw parseErr instanceof Error
          ? parseErr
          : new SyntaxError('Invalid JSON response body');
      }
    }
    return text as T;
  }

  private parseHeaders(headers: Headers): Record<string, string> {
    const result: Record<string, string> = {};
    headers.forEach((value, key) => {
      result[key] = value;
    });
    return result;
  }

  private calculateRetryDelay(attempt: number, config: RetryConfig): number {
    let delay = (config.baseDelay || 1000) * Math.pow(config.backoffMultiplier || 2, attempt);
    delay = Math.min(delay, config.maxDelay || 30000);
    
    if (config.jitter) {
      delay += Math.random() * 1000; // Add up to 1 second of jitter
    }
    
    return delay;
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  private generateIdempotencyKey(): string {
    return `idemp_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  // ============================================================================
  // Metrics
  // ============================================================================

  private initializeMetrics(): SDKMetrics {
    return {
      requests: { total: 0, successful: 0, failed: 0, cached: 0 },
      latency: { min: Infinity, max: 0, avg: 0 },
      errors: {},
      cache: { hits: 0, misses: 0, evictions: 0 }
    };
  }

  private updateMetrics(type: 'successful' | 'failed' | 'cached', duration: number): void {
    if (!this.config.enableMetrics) return;

    this.metrics.requests.total++;
    this.metrics.requests[type]++;

    if (type !== 'cached') {
      this.metrics.latency.min = Math.min(this.metrics.latency.min, duration);
      this.metrics.latency.max = Math.max(this.metrics.latency.max, duration);
      this.metrics.latency.avg = (this.metrics.latency.avg + duration) / 2;
    }
  }

  public getMetrics(): SDKMetrics {
    return { ...this.metrics };
  }

  public resetMetrics(): void {
    this.metrics = this.initializeMetrics();
  }

  // ============================================================================
  // Configuration Management
  // ============================================================================

  public updateConfig(newConfig: Partial<SDKConfig>): void {
    const { projectId, ...rest } = newConfig;
    this.config = { ...this.config, ...rest };
    if (projectId !== undefined) this.applyProjectId(projectId);
  }

  public getConfig(): Required<SDKConfig> {
    return { ...this.config };
  }
}



