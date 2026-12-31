import type { PathSessionIndex, Playbook, PlaybookId, PlaybookStateV2 } from '../types/playbookTypes';
import type { IPathStore } from './IPathStore';
import { isPlaybookStateV2, migrateV1ToV2, normalizePathState } from './migrateV1ToV2';
import { normalizePathSessionIndex } from './normalizePathSessionIndex';
import { pathStateMatchesScope, pathStorageScopeSegment } from './pathStorageScope';

const KEY_PREFIX = 'agentstack.compass.path.v2';
const INDEX_SUFFIX = 'index';
const MAX_SESSIONS = 3;

export class LocalPathStore implements IPathStore {
  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage) {}

  private scopedUserKey(userId: string, projectId?: number | null): string {
    return `${userId}.${pathStorageScopeSegment(projectId)}`;
  }

  private stateKey(userId: string, playbookId: PlaybookId, projectId?: number | null): string {
    return `${KEY_PREFIX}.${this.scopedUserKey(userId, projectId)}.${playbookId}`;
  }

  private legacyStateKey(userId: string, playbookId: PlaybookId): string {
    return `${KEY_PREFIX}.${userId}.${playbookId}`;
  }

  private indexKey(userId: string, projectId?: number | null): string {
    return `${KEY_PREFIX}.${this.scopedUserKey(userId, projectId)}.${INDEX_SUFFIX}`;
  }

  private legacyIndexKey(userId: string): string {
    return `${KEY_PREFIX}.${userId}.${INDEX_SUFFIX}`;
  }

  private parseStateRaw(
    raw: string,
    playbook: Playbook | undefined,
    projectId: number | null | undefined,
  ): PlaybookStateV2 | null {
    try {
      const parsed = JSON.parse(raw) as unknown;
      let state: PlaybookStateV2 | null = null;
      if (isPlaybookStateV2(parsed)) {
        state = playbook ? normalizePathState(playbook, parsed) : parsed;
      } else if (playbook && parsed && typeof parsed === 'object' && 'playbookId' in parsed) {
        state = normalizePathState(
          playbook,
          migrateV1ToV2(playbook, parsed as import('../types/playbookTypes').PlaybookStateV1),
        );
      }
      if (!state) return null;
      if (!pathStateMatchesScope(state.projectId, projectId)) return null;
      return state;
    } catch {
      return null;
    }
  }

  loadState(
    userId: string,
    playbookId: PlaybookId,
    playbook?: Playbook,
    projectId?: number | null,
  ): PlaybookStateV2 | null {
    try {
      const raw = this.storage.getItem(this.stateKey(userId, playbookId, projectId));
      if (raw) {
        return this.parseStateRaw(raw, playbook, projectId);
      }
      const legacyRaw = this.storage.getItem(this.legacyStateKey(userId, playbookId));
      if (!legacyRaw) return null;
      const legacy = this.parseStateRaw(legacyRaw, playbook, projectId);
      if (!legacy) return null;
      this.saveState(userId, playbookId, legacy, projectId);
      return legacy;
    } catch {
      return null;
    }
  }

  saveState(
    userId: string,
    playbookId: PlaybookId,
    state: PlaybookStateV2,
    projectId?: number | null,
  ): void {
    try {
      this.storage.setItem(
        this.stateKey(userId, playbookId, projectId ?? state.projectId),
        JSON.stringify(state),
      );
    } catch {
      /* quota */
    }
  }

  clearState(userId: string, playbookId: PlaybookId, projectId?: number | null): void {
    this.storage.removeItem(this.stateKey(userId, playbookId, projectId));
    this.storage.removeItem(this.legacyStateKey(userId, playbookId));
  }

  private loadLegacySessionIndex(
    userId: string,
    projectId?: number | null,
  ): PathSessionIndex {
    try {
      const raw = this.storage.getItem(this.legacyIndexKey(userId));
      if (!raw) return { activePlaybookId: null, sessions: [] };
      const normalized = normalizePathSessionIndex(JSON.parse(raw) as unknown);
      const sessions = normalized.sessions.filter((entry) => {
        const state = this.loadState(userId, entry.playbookId, undefined, projectId);
        if (state) return true;
        const legacyOnly = this.storage.getItem(this.legacyStateKey(userId, entry.playbookId));
        if (!legacyOnly) return pathStorageScopeSegment(projectId) === 'global';
        return this.parseStateRaw(legacyOnly, undefined, projectId) != null;
      });
      return {
        activePlaybookId:
          normalized.activePlaybookId &&
          sessions.some((s) => s.playbookId === normalized.activePlaybookId)
            ? normalized.activePlaybookId
            : sessions[0]?.playbookId ?? null,
        sessions,
      };
    } catch {
      return { activePlaybookId: null, sessions: [] };
    }
  }

  loadSessionIndex(userId: string, projectId?: number | null): PathSessionIndex {
    try {
      const raw = this.storage.getItem(this.indexKey(userId, projectId));
      if (raw) {
        return normalizePathSessionIndex(JSON.parse(raw) as unknown);
      }
      const migrated = this.loadLegacySessionIndex(userId, projectId);
      if (migrated.sessions.length) {
        try {
          this.storage.setItem(this.indexKey(userId, projectId), JSON.stringify(migrated));
        } catch {
          /* quota */
        }
      }
      return migrated;
    } catch {
      return { activePlaybookId: null, sessions: [] };
    }
  }

  touchSessionIndex(
    userId: string,
    entry: PathSessionIndex['sessions'][number],
    activePlaybookId?: PlaybookId | null,
    projectId?: number | null,
  ): void {
    const prev = this.loadSessionIndex(userId, projectId);
    const rest = prev.sessions.filter((s) => s.playbookId !== entry.playbookId);
    const sessions = [entry, ...rest].slice(0, MAX_SESSIONS);
    const index: PathSessionIndex = {
      activePlaybookId: activePlaybookId ?? entry.playbookId,
      sessions,
    };
    try {
      this.storage.setItem(this.indexKey(userId, projectId), JSON.stringify(index));
    } catch {
      /* quota */
    }
  }
}