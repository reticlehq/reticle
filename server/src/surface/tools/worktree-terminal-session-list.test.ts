/**
 * A terminal session from another git worktree must never make `reticle_session { action: "list" }`
 * suggest `init`, nor steal id-less resolution or project memory from the caller's wired worktree
 * (#2641).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WebSocket } from 'ws';
import {
  MessageKind,
  NoSessionAction,
  PEER_ADAPTER,
  RETICLE_PROTOCOL_VERSION,
  ReticleDir,
  ReticleTool,
  TERMINAL_RUNTIME,
  type HelloMessage,
} from '@reticlehq/core';
import { runWithClientDirectory } from '@/hooks/client-directory.js';
import { removeTempDirSync } from '@/machine/temp-dir.test-helpers.js';
import { artifactRootResolver } from '@/memory/project/artifact-root-resolver.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import { sessionRoot } from '@/memory/project/session-root.js';
import { firstRunWiring } from '@/portal/session/first-run-wiring.js';
import { liveCheckoutSource } from '@/portal/session/serving-directory.js';
import { Session } from '@/portal/session/session.js';
import { SessionManager } from '@/portal/session/session-manager.js';
import { nextStepBesideLiveSessions } from './empty-session-list.js';
import { resetNextStep } from './next-step.js';
import { createToolInvoker } from './tool-invoker.js';
import type { ToolDeps } from './tool-kit.js';

const PROJECT_ID = 'worktree-web-app';
const APP_A_URL = 'http://localhost:5174/';
const TERMINAL_URL = 'app://npm%20test/';

const roots: string[] = [];

beforeEach(() => {
  resetNextStep();
});

afterEach(() => {
  for (const dir of roots.splice(0)) {
    removeTempDirSync(dir);
  }
});

/** Create a git main checkout and two linked worktrees that share one `.reticle.json` projectId. */
function twoWorktrees(): { main: string; wtA: string; wtB: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'reticle-2641-')));
  roots.push(base);
  const main = join(base, 'repo');
  const gitDir = join(main, '.git');
  const wtA = join(base, 'wt-a');
  const wtB = join(base, 'wt-b');

  mkdirSync(join(gitDir, 'worktrees', 'wt-a'), { recursive: true });
  mkdirSync(join(gitDir, 'worktrees', 'wt-b'), { recursive: true });
  mkdirSync(wtA, { recursive: true });
  mkdirSync(wtB, { recursive: true });

  writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(gitDir, 'worktrees', 'wt-a', 'gitdir'), `${join(wtA, '.git')}\n`);
  writeFileSync(join(gitDir, 'worktrees', 'wt-a', 'HEAD'), 'ref: refs/heads/feat/a\n');
  writeFileSync(join(gitDir, 'worktrees', 'wt-b', 'gitdir'), `${join(wtB, '.git')}\n`);
  writeFileSync(join(gitDir, 'worktrees', 'wt-b', 'HEAD'), 'ref: refs/heads/feat/b\n');

  writeFileSync(join(wtA, '.git'), `gitdir: ${join(gitDir, 'worktrees', 'wt-a')}\n`);
  writeFileSync(join(wtB, '.git'), `gitdir: ${join(gitDir, 'worktrees', 'wt-b')}\n`);

  const config = JSON.stringify({ projectId: PROJECT_ID });
  const pkg = JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '6' } });
  for (const dir of [main, wtA, wtB]) {
    writeFileSync(join(dir, '.reticle.json'), config);
    writeFileSync(join(dir, 'package.json'), pkg);
  }

  return { main, wtA, wtB };
}

function makeTerminalSession(options: {
  sessionId: string;
  projectId: string;
  root?: string;
}): Session {
  const hello: HelloMessage = {
    kind: MessageKind.HELLO,
    protocolVersion: RETICLE_PROTOCOL_VERSION,
    sessionId: options.sessionId,
    projectId: options.projectId,
    url: TERMINAL_URL,
    title: 'npm test (42)',
    adapters: [PEER_ADAPTER],
    hasCapabilities: false,
    ...(options.root === undefined ? {} : { root: options.root }),
  };
  const session = new Session(
    hello,
    {
      send: (raw: string): void => {
        const msg = JSON.parse(raw) as { id?: string; kind?: string };
        if (msg.id !== undefined) {
          session.handleResult({
            kind: MessageKind.COMMAND_RESULT,
            id: msg.id,
            ok: true,
            result: { elements: [] },
          });
        }
      },
    } as unknown as WebSocket,
    () => 1_000,
  );
  session.applyHealth(false, true, TERMINAL_RUNTIME);
  return session;
}

function makeWebSession(
  sessionId: string,
  url: string,
  now: () => number,
  projectId: string = PROJECT_ID,
): Session {
  const hello: HelloMessage = {
    kind: MessageKind.HELLO,
    protocolVersion: RETICLE_PROTOCOL_VERSION,
    sessionId,
    projectId,
    url,
    title: 'App A',
    adapters: [],
    hasCapabilities: true,
  };
  const session = new Session(hello, { send: (): void => undefined } as unknown as WebSocket, now);
  session.applyHealth(true, false, 'web');
  return session;
}

function makeDeps(options: {
  sessions: SessionManager;
  main: string;
  wtA: string;
  wtB: string;
  daemonDir?: string;
  servingByOrigin?: Readonly<Record<string, string>>;
}): ToolDeps {
  const daemonRoot = join(options.daemonDir ?? options.main, ReticleDir.ROOT);
  const serving = options.servingByOrigin ?? {};
  const artifactRootFor = artifactRootResolver(daemonRoot, {
    candidates: () => [
      { directory: options.main, projectId: PROJECT_ID },
      { directory: options.wtA, projectId: PROJECT_ID },
      { directory: options.wtB, projectId: PROJECT_ID },
    ],
    daemonIsProject: () => options.daemonDir === undefined,
    servingDirectory: (origin) => serving[origin],
  });
  return {
    sessions: options.sessions,
    reticleRoot: daemonRoot,
    artifactRootFor,
    firstRun: firstRunWiring(),
    fs: createNodeFileSystem(),
    now: () => 1_800_000_000_000,
  } as unknown as ToolDeps;
}

describe('terminal session from another worktree (#2641)', () => {
  it('never makes session list suggest init when the caller worktree is already wired', async () => {
    const { main, wtA, wtB } = twoWorktrees();
    const sharedHome = realpathSync(mkdtempSync(join(tmpdir(), 'reticle-2641-home-')));
    roots.push(sharedHome);
    const sessions = new SessionManager();
    sessions.setDefaultScope({ projectId: PROJECT_ID });
    sessions.setCheckoutScope(liveCheckoutSource(() => undefined));
    // Terminal session opened in wtB, reporting the shared projectId without a loopback web origin.
    sessions.add(makeTerminalSession({ sessionId: 'term-b', projectId: PROJECT_ID }));

    const deps = makeDeps({ sessions, main, wtA, wtB, daemonDir: sharedHome });
    const invoke = createToolInvoker(deps);

    const listed = (await runWithClientDirectory(wtA, () =>
      invoke(ReticleTool.SESSIONS, {}),
    )) as Record<string, unknown>;

    expect(listed['next_step']).toBeUndefined();
    expect(JSON.stringify(listed)).not.toContain('init');
  });

  it('prefers the caller worktree web app over a focused terminal session for resolve and project memory', async () => {
    const { main, wtA, wtB } = twoWorktrees();
    const sessions = new SessionManager();
    sessions.setDefaultScope({ projectId: PROJECT_ID });
    // Even if the web app's serving directory is not observed by lsof, a terminal peer must not beat it.
    sessions.setCheckoutScope(liveCheckoutSource(() => undefined));

    const webA = makeWebSession('tab-a', APP_A_URL, () => 500);
    const termB = makeTerminalSession({ sessionId: 'term-b', projectId: PROJECT_ID, root: wtB });
    sessions.add(webA);
    sessions.add(termB);

    const deps = makeDeps({
      sessions,
      main,
      wtA,
      wtB,
      servingByOrigin: { 'http://localhost:5174': wtA },
    });
    const invoke = createToolInvoker(deps);

    const resolved = runWithClientDirectory(wtA, () => sessions.resolve());
    expect(resolved.id).toBe('tab-a');

    const root = runWithClientDirectory(wtA, () => sessionRoot(deps, undefined));
    expect(root).toBe(join(wtA, ReticleDir.ROOT));

    const listed = (await runWithClientDirectory(wtA, () =>
      invoke(ReticleTool.SESSIONS, {}),
    )) as Record<string, unknown>;
    expect(JSON.stringify(listed)).not.toContain('init');

    const memory = (await runWithClientDirectory(wtA, () =>
      invoke(ReticleTool.MEMORY, {}),
    )) as Record<string, unknown>;
    expect(JSON.stringify(memory)).not.toContain('init');
  });

  it('places a terminal session with a root in its own worktree so another worktree excludes it', () => {
    const { main, wtA, wtB } = twoWorktrees();
    const sessions = new SessionManager();
    sessions.setDefaultScope({ projectId: PROJECT_ID });
    sessions.setCheckoutScope(liveCheckoutSource(() => undefined));
    sessions.add(makeTerminalSession({ sessionId: 'term-b', projectId: PROJECT_ID, root: wtB }));

    const listed = runWithClientDirectory(wtA, () => sessions.list());
    expect(listed[0]?.worktree).toContain('feat/b');
    expect(() => runWithClientDirectory(wtA, () => sessions.resolve())).toThrow(/another worktree/);

    // Same worktree still resolves its own terminal session when it is the only one there.
    const own = runWithClientDirectory(wtB, () => sessions.resolve());
    expect(own.id).toBe('term-b');
    expect(main).toBeTruthy();
  });

  it('refuses when an unscoped call sees a web tab in project A and a terminal peer in project B', () => {
    const sessions = new SessionManager();
    sessions.add(makeWebSession('tab-a', APP_A_URL, () => 500, 'project-a'));
    sessions.add(makeTerminalSession({ sessionId: 'term-b', projectId: 'project-b' }));

    expect(() => sessions.resolve()).toThrow(/2 different projects are connected/);
  });

  it('keeps start_dev_server next_step for a wired worktree beside another project while suppressing init-shaped actions', () => {
    const { wtA } = twoWorktrees();
    const otherLive = [{ projectId: 'other-project' }];
    const makeStubDeps = (action: NoSessionAction): ToolDeps =>
      ({
        sessions: {
          noSessionNextAction: () => ({
            action,
            command: 'npm run dev',
            port: 5173,
            reason: 'test',
          }),
        },
        firstRun: { projectDirectory: (d: string) => d },
      }) as unknown as ToolDeps;

    const startStep = runWithClientDirectory(wtA, () =>
      nextStepBesideLiveSessions(makeStubDeps(NoSessionAction.START_DEV_SERVER), otherLive),
    );
    expect(startStep).toBeDefined();

    const initStep = runWithClientDirectory(wtA, () =>
      nextStepBesideLiveSessions(makeStubDeps(NoSessionAction.RUN_INIT), otherLive),
    );
    expect(initStep).toBeUndefined();

    const openStep = runWithClientDirectory(wtA, () =>
      nextStepBesideLiveSessions(makeStubDeps(NoSessionAction.OPEN_APP), otherLive),
    );
    expect(openStep).toBeUndefined();
  });
});
