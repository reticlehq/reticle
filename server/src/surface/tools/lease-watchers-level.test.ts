import { describe, expect, it } from 'vitest';
import { NARRATION_HERE } from '@reticlehq/core';
import { releaseLease } from './lease-release.js';
import type { ToolDeps } from './tool-kit.js';
import type { BrowserPool } from '@/portal/pool/browser-pool.js';

/**
 * A tab a person watches is told, with a level, that the agent came back from Reticle's own browser:
 * the level is what lets its run bar leave the "Working in Reticle's browser" state.
 */
describe('releasing the last lease tells a watching tab, with a level its bar reads', () => {
  it('narrates "here" to the watching tab, not to the lease', async () => {
    const told: { id: string; level: string | undefined }[] = [];
    const session = (id: string) => ({
      id,
      projectId: 'p1',
      pushNarration: (_text: string, _mirror?: boolean, _by?: unknown, level?: string) =>
        void told.push({ id, level }),
    });
    const sessions = [session('lease-1'), session('watcher')];
    const pool = {
      release: () => Promise.resolve(),
      activeCount: () => 0,
      leasedSessionIds: () => [],
    } as unknown as BrowserPool;
    const deps = {
      now: () => 0,
      pool,
      sessions: {
        get: (id: string) => sessions.find((s) => s.id === id),
        all: () => sessions,
      },
    } as unknown as ToolDeps;
    await releaseLease(deps, pool, 'lease-1');
    expect(told).toContainEqual({ id: 'watcher', level: NARRATION_HERE });
  });
});
