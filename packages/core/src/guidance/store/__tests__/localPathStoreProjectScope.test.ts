import { describe, expect, it } from 'vitest';

import { initialPlaybookStateV2 } from '../../engine/runPathReducer';
import { LocalPathStore } from '../LocalPathStore';
import type { PlaybookId } from '../../types/playbookTypes';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

const PB = 'host-static-site' as PlaybookId;

describe('LocalPathStore project scope', () => {
  it('isolates session index per project', () => {
    const storage = memoryStorage();
    const store = new LocalPathStore(storage);
    const stateA = initialPlaybookStateV2(PB, 10, 'start');
    const stateB = initialPlaybookStateV2(PB, 20, 'start');
    store.saveState('7', PB, stateA, 10);
    store.saveState('7', PB, stateB, 20);
    store.touchSessionIndex(
      '7',
      {
        playbookId: PB,
        percent: 10,
        currentStepId: 'start',
        title: 'A',
        updatedAt: stateA.updatedAt,
      },
      PB,
      10,
    );
    store.touchSessionIndex(
      '7',
      {
        playbookId: PB,
        percent: 20,
        currentStepId: 'start',
        title: 'B',
        updatedAt: stateB.updatedAt,
      },
      PB,
      20,
    );
    expect(store.loadSessionIndex('7', 10).sessions[0]?.title).toBe('A');
    expect(store.loadSessionIndex('7', 20).sessions[0]?.title).toBe('B');
  });

  it('migrates legacy user-only keys when projectId matches state', () => {
    const storage = memoryStorage();
    const store = new LocalPathStore(storage);
    const state = initialPlaybookStateV2(PB, 42, 'start');
    storage.setItem(
      `agentstack.compass.path.v2.7.${PB}`,
      JSON.stringify(state),
    );
    const loaded = store.loadState('7', PB, undefined, 42);
    expect(loaded?.projectId).toBe(42);
    expect(storage.getItem(`agentstack.compass.path.v2.7.p42.${PB}`)).toContain('"projectId":42');
  });
});