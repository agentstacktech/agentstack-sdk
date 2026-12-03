/**
 * Protein Cache - кеширование белков (данных в формате 8DNA)
 * 
 * Философия: Высокоуровневый кеш для белков с интеграцией DNAStorage и IndexCache
 * - Использует DNAStorage для хранения данных
 * - Использует IndexCache для быстрого поиска
 * - Предотвращает дубликаты запросов
 * - TTL и инвалидация
 */

import { DNAStorage, DNAStorageEntry } from './dna-storage';
import { IndexCache, IndexEntry } from './index-cache';

let warnedAboutCacheKeyCrypto = false;

export interface ProteinCacheConfig {
  defaultTTL?: number;
  dnaStorage?: DNAStorage;
  indexCache?: IndexCache;
}

export interface CacheOptions {
  ttl?: number;
  project_id?: number;
  user_id?: number;
  uuid?: string;
}

export class ProteinCache {
  private dnaStorage: DNAStorage;
  private indexCache: IndexCache;
  private defaultTTL: number;
  private pendingRequests = new Map<string, Promise<any>>();

  constructor(config: ProteinCacheConfig = {}) {
    this.defaultTTL = config.defaultTTL || 300000; // 5 минут по умолчанию
    this.dnaStorage = config.dnaStorage || new DNAStorage();
    this.indexCache = config.indexCache || new IndexCache();
  }

  /**
   * Получить данные по queryKey
   */
  async get<T = any>(queryKey: string[]): Promise<T | null> {
    try {
      // Проверить индексный кеш
      const cacheKey = await this.indexCache.get(queryKey);
      
      if (!cacheKey) {
        return null;
      }

      // Получить данные из DNAStorage
      const entry = await this.dnaStorage.get(cacheKey);
      
      if (!entry) {
        // Индекс указывает на несуществующую запись, удалить индекс
        await this.indexCache.delete(queryKey);
        return null;
      }

      return entry.data as T;
    } catch (error) {
      console.error('Error getting from protein cache:', error);
      return null;
    }
  }

  /**
   * Сохранить данные в кеш
   */
  async set<T = any>(
    queryKey: string[],
    data: T,
    options: CacheOptions = {}
  ): Promise<void> {
    try {
      // Генерировать cacheKey
      const cacheKey = await this.generateCacheKey(queryKey, options);
      if (!cacheKey) return;
      
      // Сохранить в DNAStorage
      const entry: DNAStorageEntry = {
        id: cacheKey,
        uuid: options.uuid,
        project_id: options.project_id,
        user_id: options.user_id,
        data,
        config: {
          ttl: options.ttl || this.defaultTTL,
          timestamp: Date.now()
        },
        created_at: Date.now(),
        updated_at: Date.now()
      };

      await this.dnaStorage.set(entry);

      // Сохранить в индексный кеш
      await this.indexCache.set(queryKey, cacheKey, options.ttl || this.defaultTTL);
    } catch (error) {
      console.error('Error setting protein cache:', error);
    }
  }

  /**
   * Удалить данные из кеша
   */
  async delete(queryKey: string[]): Promise<void> {
    try {
      // Получить cacheKey из индекса
      const cacheKey = await this.indexCache.get(queryKey);
      
      if (cacheKey) {
        // Удалить из DNAStorage
        await this.dnaStorage.delete(cacheKey);
        
        // Удалить индекс
        await this.indexCache.delete(queryKey);
      }
    } catch (error) {
      console.error('Error deleting from protein cache:', error);
    }
  }

  /**
   * Evict GET query-key variants by URL substring within one exact user/project scope.
   * The lookup starts from existing DNAStorage indexes and never scans payloads or other users.
   */
  async deleteByUrlSubstring(
    urlSubstring: string,
    scope: { project_id?: number; user_id: number },
  ): Promise<number> {
    const { project_id: projectId, user_id: userId } = scope;
    if (
      !urlSubstring ||
      (projectId !== undefined && (!Number.isSafeInteger(projectId) || projectId <= 0)) ||
      !Number.isSafeInteger(userId) ||
      userId <= 0
    ) {
      return 0;
    }

    try {
      const scopedCacheKeys = await this.dnaStorage.findIdsByProjectAndUser(projectId, userId);
      if (scopedCacheKeys.length === 0) return 0;

      const indexEntries = await this.indexCache.getByCacheKeys(scopedCacheKeys);
      const entriesByCacheKey = new Map<string, typeof indexEntries>();
      for (const entry of indexEntries) {
        const refs = entriesByCacheKey.get(entry.cacheKey) ?? [];
        refs.push(entry);
        entriesByCacheKey.set(entry.cacheKey, refs);
      }

      const expectedProjectKey = projectId === undefined ? undefined : `project_id=${projectId}`;
      const matchingRefs: Array<Pick<IndexEntry, 'queryKey' | 'cacheKey'>> = [];
      const payloadCandidates: string[] = [];
      for (const [cacheKey, refs] of entriesByCacheKey) {
        const matching = refs.filter((entry) => {
          try {
            const queryKey = JSON.parse(entry.queryKey) as unknown;
            if (
              !Array.isArray(queryKey) ||
              queryKey[0] !== 'GET' ||
              typeof queryKey[1] !== 'string' ||
              !queryKey[1].includes(urlSubstring)
            ) {
              return false;
            }

            const projectKeys = queryKey.filter(
              (part): part is string => typeof part === 'string' && part.startsWith('project_id='),
            );
            return expectedProjectKey
              ? projectKeys.includes(expectedProjectKey)
              : projectKeys.length === 0;
          } catch {
            return false;
          }
        });
        matchingRefs.push(...matching);
        if (matching.length > 0 && matching.length === refs.length) payloadCandidates.push(cacheKey);
      }

      const deletedRefs = await this.indexCache.deleteMatching(matchingRefs);
      if (payloadCandidates.length > 0) {
        const remainingRefs = await this.indexCache.getByCacheKeys(payloadCandidates);
        const referenced = new Set(remainingRefs.map((entry) => entry.cacheKey));
        await this.dnaStorage.deleteManyByScope(
          payloadCandidates.filter((cacheKey) => !referenced.has(cacheKey)),
          projectId,
          userId,
        );
      }
      return deletedRefs;
    } catch (error) {
      console.error('Error evicting scoped ProteinCache URLs:', error);
      return 0;
    }
  }

  /**
   * Инвалидировать кеш по паттерну
   */
  async invalidate(pattern: {
    project_id?: number;
    user_id?: number;
    uuid?: string;
  }): Promise<number> {
    try {
      // Найти все записи по фильтру
      const entries = await this.dnaStorage.find(pattern);
      
      // Удалить все найденные записи
      let deleted = 0;
      for (const entry of entries) {
        await this.dnaStorage.delete(entry.id);
        await this.indexCache.deleteByCacheKey(entry.id);
        deleted++;
      }
      
      return deleted;
    } catch (error) {
      console.error('Error invalidating protein cache:', error);
      return 0;
    }
  }

  /**
   * Получить или загрузить данные (с предотвращением дубликатов)
   */
  async getOrLoad<T = any>(
    queryKey: string[],
    loader: () => Promise<T>,
    options: CacheOptions = {}
  ): Promise<T> {
    const scopedQueryKey = this.withScope(queryKey, options);
    const key = JSON.stringify({
      queryKey: scopedQueryKey,
      project_id: options.project_id ?? null,
      user_id: options.user_id ?? null,
      uuid: options.uuid ?? null,
    });
    
    // Проверить есть ли уже pending запрос
    if (this.pendingRequests.has(key)) {
      return this.pendingRequests.get(key)!;
    }

    // Проверить кеш
    const cached = await this.get<T>(scopedQueryKey);
    if (cached !== null) {
      return cached;
    }

    // Another caller may have populated the pending map while this IDB read awaited.
    if (this.pendingRequests.has(key)) {
      return this.pendingRequests.get(key)!;
    }

    // Загрузить данные
    const loadPromise = Promise.resolve()
      .then(loader)
      .then(async (data) => {
        await this.set(scopedQueryKey, data, options);
        return data;
      })
      .finally(() => this.pendingRequests.delete(key));

    this.pendingRequests.set(key, loadPromise);
    return loadPromise;
  }

  /**
   * Полностью очистить весь кеш — вызывается при logout / смене пользователя.
   * Без этого IndexedDB хранит ответы 5 минут, и новый пользователь видит
   * данные предыдущего вместо свежих.
   */
  async clear(): Promise<void> {
    this.pendingRequests.clear();
    await Promise.all([
      this.dnaStorage.clear(),
      this.indexCache.clear(),
    ]);
  }

  /**
   * Очистить устаревшие записи
   */
  async cleanup(): Promise<{ dna: number; index: number }> {
    try {
      const [dnaDeleted, indexDeleted] = await Promise.all([
        this.dnaStorage.cleanup(),
        this.indexCache.cleanup()
      ]);

      return { dna: dnaDeleted, index: indexDeleted };
    } catch (error) {
      console.error('Error cleaning up protein cache:', error);
      return { dna: 0, index: 0 };
    }
  }

  /**
   * Получить статистику кеша
   */
  async getStats(): Promise<{
    dna: { total: number; expired: number; size: number };
  }> {
    try {
      const dnaStats = await this.dnaStorage.getStats();
      return { dna: dnaStats };
    } catch (error) {
      console.error('Error getting protein cache stats:', error);
      return { dna: { total: 0, expired: 0, size: 0 } };
    }
  }

  /**
   * Генерировать cacheKey из queryKey и опций
   */
  /** Add explicit cache scope to query keys used by getOrLoad. */
  private withScope(queryKey: string[], options: CacheOptions): string[] {
    const scopedKey = [...queryKey];
    for (const [key, value] of [
      ['project_id', options.project_id],
      ['user_id', options.user_id],
      ['uuid', options.uuid],
    ] as const) {
      const part = value == null ? undefined : `${key}=${value}`;
      if (part && !scopedKey.includes(part)) scopedKey.push(part);
    }
    return scopedKey;
  }

  /** Build a collision-resistant key from a canonical cache identity. */
  private async generateCacheKey(queryKey: string[], options: CacheOptions): Promise<string | null> {
    const keyMaterial = JSON.stringify({
      queryKey,
      projectId: options.project_id ?? null,
      userId: options.user_id ?? null,
      uuid: options.uuid ?? null,
    });
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return this.bypassUnsafeCacheKey();
    let digest: ArrayBuffer;
    try {
      digest = await subtle.digest('SHA-256', new TextEncoder().encode(keyMaterial));
    } catch {
      return this.bypassUnsafeCacheKey();
    }
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    // Use a deterministic digest as the IndexedDB payload identifier.
    return `cache_v2_${hex}`;
  }

  private bypassUnsafeCacheKey(): null {
    if (!warnedAboutCacheKeyCrypto) {
      warnedAboutCacheKeyCrypto = true;
      console.warn('Web Crypto unavailable; skipping ProteinCache writes to avoid collision-prone IDs.');
    }
    return null;
  }

}
