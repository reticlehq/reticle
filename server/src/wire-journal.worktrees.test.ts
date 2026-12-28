import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  devServerRegistryFileName,
  LOOPBACK_HOST,
  MessageKind,
  RETICLE_WS_PATH,
  ReticleDir,
  ReticleEnv,
} from '@reticlehq/core';
import { removeTempDirSync } from '@/machine/temp-dir.test-helpers.js';
import { artifactRootResolver } from './memory/project/artifact-root-resolver.js';
import { sessionRoot } from './memory/project/session-root.js';
import { Bridge } from './portal/bridge/bridge.js';
import { makeDeps, waitUntil } from './portal/bridge/bridge.test-harness.js';
import { artifactDirectories } from './portal/session/serving-directory.js';
import { attachJournal } from './wire-journal.js';

const projectId = 'split-vite-app';

afterEach(() => {
  vi.unstubAllEnvs();
});

it.each([
  ['loads Vite assets from another worktree', 'http://localhost:8000', 'other', 'other'],
  ['comes from an unrelated server', 'http://localhost:5175', 'other', 'other'],
  ['matches a page server first', 'http://localhost:5173', 'other', 'main'],
  ['has no matching announcement', 'http://localhost:8000', 'unknown', 'main'],
  ['has an older SDK', 'http://localhost:8000', undefined, 'main'],
  ['announces its root later', 'http://localhost:8000', 'other', 'other', 'late'],
  ['has a stale announcement', 'http://localhost:8000', 'other', 'main', 'stale'],
  ['names another project’s root', 'http://localhost:8000', 'other', 'main', 'foreign'],
  ['is remote', 'https://example.com', 'other', 'main'],
] as const)(
  'keeps the journal and tools together when the page %s',
  async (_, origin, hint, expectedTree, mode?: string) => {
    const state = mkdtempSync(join(tmpdir(), 'reticle-assets-'));
    vi.stubEnv(ReticleEnv.STATE_DIR, state);
    const main = join(state, 'main');
    const other = join(state, 'other');
    const reticleRoot = join(main, ReticleDir.ROOT);
    mkdirSync(reticleRoot, { recursive: true });
    const backend = join(state, 'backend');
    for (const [index, root] of [main, other, backend].entries()) {
      const vitePort = 5173 + index;
      writeFileSync(
        join(state, devServerRegistryFileName(vitePort)),
        JSON.stringify({
          port: vitePort,
          pid: 'stale' === mode && root === other ? 2147483647 : process.pid,
          root,
          projectId:
            root === backend || ('foreign' === mode && root === other)
              ? 'different-project'
              : projectId,
          url: `http://localhost:${String(vitePort)}/`,
          startedAt: 1,
        }),
      );
    }
    const bridge = new Bridge({ port: 0 });
    const deps = makeDeps(bridge);
    attachJournal(bridge, { fs: deps.fs, reticleRoot, enabled: false });
    const port = await bridge.ready;
    const socket = new WebSocket(`ws://${LOOPBACK_HOST}:${String(port)}${RETICLE_WS_PATH}`, {
      origin: 'http://localhost',
    });
    try {
      await once(socket, 'open');
      const sessionId = 'backend';
      const root = hint === undefined ? undefined : join(state, hint);
      const hello = {
        kind: MessageKind.HELLO,
        protocolVersion: 1,
        sessionId,
        projectId,
        url: `${origin}/orders`,
        title: 'Orders',
        adapters: [],
      };
      if ('late' === mode) {
        socket.send(JSON.stringify(hello));
        await waitUntil(() => bridge.sessions.get(sessionId)?.artifactRoot !== undefined);
      }
      socket.send(JSON.stringify({ ...hello, root }));
      await waitUntil(() => bridge.sessions.get(sessionId)?.artifactRoot !== undefined);
      await waitUntil(() => bridge.sessions.get(sessionId)?.projectRoot === root);
      const artifactRootFor = artifactRootResolver(reticleRoot, artifactDirectories);
      const expected = join(state, expectedTree, ReticleDir.ROOT);
      expect.soft(bridge.sessions.get(sessionId)?.artifactRoot).toBe(expected);
      expect(sessionRoot({ ...deps, reticleRoot, artifactRootFor }, sessionId)).toBe(expected);
    } finally {
      socket.close();
      await bridge.close();
      removeTempDirSync(state);
    }
  },
);
