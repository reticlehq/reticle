import { removeTempDir } from './machine/temp-dir.js';
import { afterEach, describe, expect, it } from 'vitest';
import * as http from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import {
  ReticleEnv,
  LOOPBACK_HOST,
  MessageKind,
  RETICLE_PROTOCOL_VERSION,
  RETICLE_WS_PATH,
  STATUS_PATH,
} from '@reticlehq/core';
import { resolveBridgeSecurity, startDaemon, type RunningServer } from './index.js';
import { FakeBrowser, waitUntil } from './portal/bridge/bridge.test-harness.js';

describe('resolveBridgeSecurity', () => {
  const ENV_KEYS = [ReticleEnv.TOKEN, ReticleEnv.HOST, ReticleEnv.ALLOWED_ORIGINS] as const;
  const saved = new Map<string, string | undefined>();
  for (const k of ENV_KEYS) saved.set(k, process.env[k]);
  afterEach(() => {
    for (const k of ENV_KEYS) {
      const v = saved.get(k);
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('prefers explicit options over the environment', () => {
    process.env[ReticleEnv.TOKEN] = 'from-env';
    const out = resolveBridgeSecurity({ token: 'from-opts', host: 'localhost' });
    expect(out.token).toBe('from-opts');
    expect(out.host).toBe('localhost');
  });

  it('falls back to the environment, parsing the origin allow-list', () => {
    process.env[ReticleEnv.TOKEN] = 'sek';
    process.env[ReticleEnv.ALLOWED_ORIGINS] = 'http://a.test, http://b.test ,';
    const out = resolveBridgeSecurity({});
    expect(out.token).toBe('sek');
    expect(out.allowedOrigins).toEqual(['http://a.test', 'http://b.test']);
  });

  it('omits keys entirely when neither option nor env is set (so Bridge defaults apply)', () => {
    delete process.env[ReticleEnv.TOKEN];
    delete process.env[ReticleEnv.HOST];
    delete process.env[ReticleEnv.ALLOWED_ORIGINS];
    const out = resolveBridgeSecurity({});
    expect('token' in out).toBe(false);
    expect('host' in out).toBe(false);
    expect('allowedOrigins' in out).toBe(false);
  });

  it('uses projectAllowedOrigins when neither option nor RETICLE_ALLOWED_ORIGINS is set (#2653)', () => {
    delete process.env[ReticleEnv.ALLOWED_ORIGINS];
    const out = resolveBridgeSecurity({}, ['http://myapp.test:5173']);
    expect(out.allowedOrigins).toEqual(['http://myapp.test:5173']);
  });

  it('prefers explicit options, then RETICLE_ALLOWED_ORIGINS, then projectAllowedOrigins (#2653)', () => {
    process.env[ReticleEnv.ALLOWED_ORIGINS] = 'http://env.test:4000';
    expect(resolveBridgeSecurity({}, ['http://file.test:5173']).allowedOrigins).toEqual([
      'http://env.test:4000',
    ]);
    expect(
      resolveBridgeSecurity({ allowedOrigins: ['http://opt.test:3000'] }, ['http://file.test:5173'])
        .allowedOrigins,
    ).toEqual(['http://opt.test:3000']);

    process.env[ReticleEnv.ALLOWED_ORIGINS] = '   ';
    expect(resolveBridgeSecurity({}, ['http://file.test:5173']).allowedOrigins).toEqual([
      'http://file.test:5173',
    ]);
  });
});

describe('startDaemon port collision', () => {
  let server: RunningServer | undefined;
  let root: string | undefined;
  let blocker: http.Server | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
    if (blocker !== undefined) await new Promise<void>((r) => blocker?.close(() => r()));
    blocker = undefined;
    if (root !== undefined) await removeTempDir(join(root, '..'));
    root = undefined;
  });

  it('REJECTS (does not hang) when the port is already in use', async () => {
    // Occupy a port, then ask the daemon to bind the same one. Before the fix this hung forever
    // (the 'error' event had no listener), orphaning the process; now it must reject promptly.
    blocker = http.createServer();
    const port = await new Promise<number>((resolve) => {
      blocker?.listen(0, LOOPBACK_HOST, () => {
        const addr = blocker?.address();
        resolve('object' === typeof addr && addr !== null ? addr.port : 0);
      });
    });
    const dir = await mkdtemp(join(tmpdir(), 'reticle-daemon-collide-'));
    root = join(dir, '.reticle');
    await expect(
      // pairingTokenDir → temp so auto-provisioning never writes to the real ~/.reticle in tests.
      startDaemon({ port, reticleRoot: root, pairingTokenDir: root, now: () => 1_700_000_000_000 }),
    ).rejects.toThrow();
  });
});

/**
 * A daemon that has verified nothing must not leave a directory behind.
 *
 * Reported from the field: `.reticle/` kept reappearing in a backend directory the user had never
 * instrumented. Their agent's MCP registration simply starts the daemon there, and the workspace
 * `.gitignore` was written on the START path — so the directory was created by the act of booting,
 * with no project, no session and no verdict in it. Deleting it fixed nothing: the next boot
 * recreated it, which is what made it feel like a loop.
 *
 * The ignore file still gets written, one layer later, against the root a session's artifacts
 * actually land in — which is also the root that was missing it whenever the daemon's cwd and the
 * project's checkout were different trees.
 */
describe('a daemon that nothing connected to', () => {
  let server: RunningServer | undefined;
  let dir: string | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
    if (dir !== undefined) await removeTempDir(dir);
    dir = undefined;
  });

  it('creates no .reticle directory where it was started', async () => {
    dir = await mkdtemp(join(tmpdir(), 'reticle-daemon-untouched-'));
    const root = join(dir, '.reticle');
    server = await startDaemon({
      port: 0,
      reticleRoot: root,
      pairingTokenDir: join(dir, 'token'),
      now: () => 1_700_000_000_000,
    });
    // Startup work is best-effort and async; give it a turn to happen before asserting it did not.
    await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(root)).toBe(false);
  });

  it('writes the workspace ignore once a session connects, when this IS a Reticle project', async () => {
    dir = await mkdtemp(join(tmpdir(), 'reticle-daemon-connected-'));
    const root = join(dir, '.reticle');
    // A daemon a developer started in their OWN app: the directory is already a Reticle workspace,
    // so an unmatched session still belongs here. This is the case the daemon-root fallback was
    // written for, and the only one it still covers.
    mkdirSync(root, { recursive: true });
    server = await startDaemon({
      port: 0,
      reticleRoot: root,
      pairingTokenDir: join(dir, 'token'),
      token: 'pair-me',
      now: () => 1_700_000_000_000,
    });
    const browser = new FakeBrowser(await server.bridge.ready, 'sess-ignore', false, 'pair-me');
    await browser.open();
    await waitUntil(() => existsSync(join(root, '.gitignore')));
    browser.close();
  });

  it('writes nothing into a directory that is not a Reticle project at all', async () => {
    dir = await mkdtemp(join(tmpdir(), 'reticle-daemon-guest-'));
    const root = join(dir, '.reticle');
    // No `.reticle.json`, no `.reticle/` — a backend the user's editor happened to be sitting in.
    // A session that cannot be matched to a project must not make this directory into a workspace;
    // its evidence goes to the user's own `~/.reticle/unmatched/<projectId>` instead.
    server = await startDaemon({
      port: 0,
      reticleRoot: root,
      pairingTokenDir: join(dir, 'token'),
      token: 'pair-me',
      now: () => 1_700_000_000_000,
    });
    const browser = new FakeBrowser(await server.bridge.ready, 'sess-guest', false, 'pair-me');
    await browser.open();
    // Give the session-create handlers the time they would have needed to write.
    await new Promise((r) => setTimeout(r, 250));
    browser.close();
    expect(existsSync(root)).toBe(false);
  });
});

// #2653: a restarted daemon inherits the restarting shell's environment, not the previous daemon's.
// Persisting `allowedOrigins` in `.reticle.json` lets non-localhost apps survive restart and update.
describe('persisted allowedOrigins in .reticle.json (#2653)', () => {
  const savedEnv = process.env[ReticleEnv.ALLOWED_ORIGINS];
  let server: RunningServer | undefined;
  let dir: string | undefined;

  afterEach(async () => {
    if (savedEnv === undefined) {
      delete process.env[ReticleEnv.ALLOWED_ORIGINS];
    } else {
      process.env[ReticleEnv.ALLOWED_ORIGINS] = savedEnv;
    }
    await server?.close();
    server = undefined;
    if (dir !== undefined) {
      await removeTempDir(dir);
    }
    dir = undefined;
  });

  function dialAndHello(
    running: RunningServer,
    port: number,
    origin: string,
    sessionId: string,
  ): Promise<'accepted' | 'refused'> {
    return new Promise((resolve) => {
      const ws = new WebSocket(`ws://${LOOPBACK_HOST}:${String(port)}${RETICLE_WS_PATH}`, {
        origin,
      });
      let settled = false;
      const done = (outcome: 'accepted' | 'refused'): void => {
        if (settled) {
          return;
        }
        settled = true;
        ws.terminate();
        resolve(outcome);
      };
      ws.once('error', () => done('refused'));
      ws.once('close', () => done('refused'));
      ws.once('open', () => {
        ws.send(
          JSON.stringify({
            kind: MessageKind.HELLO,
            protocolVersion: RETICLE_PROTOCOL_VERSION,
            sessionId,
            url: `${origin}/`,
            title: 'Origin test',
            adapters: [],
            token: 'pair-me',
          }),
        );
        void waitUntil(() => running.bridge.sessions.get(sessionId) !== undefined, 1000)
          .then(() => done('accepted'))
          .catch(() => done('refused'));
      });
    });
  }

  async function fetchLocalStatus(port: number): Promise<Record<string, unknown>> {
    const res = await fetch(`http://${LOOPBACK_HOST}:${String(port)}${STATUS_PATH}`);
    return (await res.json()) as Record<string, unknown>;
  }

  it('allows an origin declared in .reticle.json when RETICLE_ALLOWED_ORIGINS is unset', async () => {
    delete process.env[ReticleEnv.ALLOWED_ORIGINS];
    dir = await mkdtemp(join(tmpdir(), 'reticle-daemon-origins-'));
    writeFileSync(
      join(dir, '.reticle.json'),
      JSON.stringify({
        projectId: 'proj-origins',
        allowedOrigins: ['http://myapp.test:5173', '*', 'invalid-no-scheme.test'],
      }),
    );
    const root = join(dir, '.reticle');
    server = await startDaemon({
      port: 0,
      reticleRoot: root,
      pairingTokenDir: join(dir, 'token'),
      token: 'pair-me',
      now: () => 1_700_000_000_000,
    });
    const port = await server.bridge.ready;

    // Valid persisted origin connects; invalid and wildcard entries stay refused (fail closed).
    expect(await dialAndHello(server, port, 'http://myapp.test:5173', 'sess-allowed')).toBe(
      'accepted',
    );
    expect(await dialAndHello(server, port, 'http://invalid-no-scheme.test', 'sess-invalid')).toBe(
      'refused',
    );
    expect(await dialAndHello(server, port, 'https://evil.example', 'sess-evil')).toBe('refused');

    const status = await fetchLocalStatus(port);
    expect(status['allowedOrigins']).toEqual(['http://myapp.test:5173']);
  });

  it('prefers RETICLE_ALLOWED_ORIGINS over .reticle.json', async () => {
    process.env[ReticleEnv.ALLOWED_ORIGINS] = 'http://env-only.test:4000';
    dir = await mkdtemp(join(tmpdir(), 'reticle-daemon-origins-env-'));
    writeFileSync(
      join(dir, '.reticle.json'),
      JSON.stringify({
        projectId: 'proj-origins-env',
        allowedOrigins: ['http://file-only.test:5173'],
      }),
    );
    const root = join(dir, '.reticle');
    server = await startDaemon({
      port: 0,
      reticleRoot: root,
      pairingTokenDir: join(dir, 'token'),
      token: 'pair-me',
      now: () => 1_700_000_000_000,
    });
    const port = await server.bridge.ready;

    expect(await dialAndHello(server, port, 'http://env-only.test:4000', 'sess-env')).toBe(
      'accepted',
    );
    expect(await dialAndHello(server, port, 'http://file-only.test:5173', 'sess-file')).toBe(
      'refused',
    );
  });
});
