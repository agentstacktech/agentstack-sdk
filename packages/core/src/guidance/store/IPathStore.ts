import type { PathSessionIndex, Playbook, PlaybookId, PlaybookStateV2 } from '../types/playbookTypes';

export interface IPathStore {
  loadState(
    userId: string,
    playbookId: PlaybookId,
    playbook?: Playbook,
    projectId?: number | null,
  ): PlaybookStateV2 | null;
  saveState(
    userId: string,
    playbookId: PlaybookId,
    state: PlaybookStateV2,
    projectId?: number | null,
  ): void;
  clearState(userId: string, playbookId: PlaybookId, projectId?: number | null): void;
  loadSessionIndex(userId: string, projectId?: number | null): PathSessionIndex;
  touchSessionIndex(
    userId: string,
    entry: PathSessionIndex['sessions'][number],
    activePlaybookId?: PlaybookId | null,
    projectId?: number | null,
  ): void;
}
