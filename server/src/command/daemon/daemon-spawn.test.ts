import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  mkdtempSync,
  existsSync,
  readFileSync,
  writeFileSync,
  openSync,
  statSync,
  renameSync,
  closeSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnDaemon, type SpawnDaemonDeps, type SpawnedChild } from './daemon.js';
import { removeTempDirSync } from '@/machine/temp-dir.test-helpers.js';

describe('spawnDaemon with injectable deps', () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'reticle-spawn-test-'));
  });

  afterEach(() => {
    removeTempDirSync(home);
  });

  function makeDeps(overrides?: Partial<SpawnDaemonDeps>): {
    deps: SpawnDaemonDeps;
    opened: Array<{ path: string; flags: string; fd: number }>;
    closed: number[];
    wasSpawned(): boolean;
  } {
    const opened: Array<{ path: string; flags: string; fd: number }> = [];
    const closed: number[] = [];
    let spawned = false;

    const deps: SpawnDaemonDeps = {
      home,
      openFile: (path, flags) => {
        const fd = openSync(path, flags);
        opened.push({ path, flags, fd });
        return fd;
      },
      fileSize: (path) => (existsSync(path) ? statSync(path).size : 0),
      renameFile: renameSync,
      closeFile: (fd) => {
        closed.push(fd);
        closeSync(fd);
      },
      spawnChild: () => {
        spawned = true;
        return { pid: 12345, on: () => undefined, unref: () => undefined };
      },
      pidAlive: () => false,
      ...overrides,
    };

    return { deps, opened, closed, wasSpawned: () => spawned };
  }

  it('spawns successfully and writes the pid to the pidfile', () => {
    const harness = makeDeps();
    const ok = spawnDaemon('node', 'script.mjs', ['--port', '4000'], 4000, harness.deps);

    expect(ok).toBe(true);
    expect(harness.wasSpawned()).toBe(true);
    const pidFile = join(home, 'daemon-4000.pid');
    expect(existsSync(pidFile)).toBe(true);
    expect(readFileSync(pidFile, 'utf8')).toBe('12345');
  });

  // The daemon exited before it bound its port: Node refused `--optimize-for-size` in the
  // NODE_OPTIONS that the daemon took from the process that started it.
  it('starts the daemon without a NODE_OPTIONS flag that Node refuses', () => {
    const before = process.env['NODE_OPTIONS'];
    process.env['NODE_OPTIONS'] = '--optimize-for-size --max-old-space-size=4096';
    let env: NodeJS.ProcessEnv | undefined;
    try {
      const harness = makeDeps({
        spawnChild: (_cmd, _args, options) => {
          env = options.env;
          return { pid: 12345, on: () => undefined, unref: () => undefined };
        },
      });
      spawnDaemon('node', 'script.mjs', ['--port', '4000'], 4000, harness.deps);
    } finally {
      if (before === undefined) {
        delete process.env['NODE_OPTIONS'];
      } else {
        process.env['NODE_OPTIONS'] = before;
      }
    }
    expect(env?.['NODE_OPTIONS']).toBe('--max-old-space-size=4096');
  });

  it('closes the log fd in the parent after spawn', () => {
    const { deps, opened, closed } = makeDeps();
    spawnDaemon('node', 'script.mjs', [], 4001, deps);

    const logEntry = opened.find((e) => 'a' === e.flags);
    expect(logEntry).toBeDefined();
    expect(closed).toContain(logEntry?.fd);
  });

  it('closes the lock fd after writing the pid', () => {
    const { deps, opened, closed } = makeDeps();
    spawnDaemon('node', 'script.mjs', [], 4002, deps);

    const lockEntry = opened.find((e) => 'wx' === e.flags);
    expect(lockEntry).toBeDefined();
    expect(closed).toContain(lockEntry?.fd);
  });

  it('returns false and cleans up when openFile(log) throws', () => {
    const realOpened: Array<{ path: string; flags: string; fd: number }> = [];
    let callCount = 0;
    const { deps, closed } = makeDeps({
      openFile: (path, flags) => {
        callCount += 1;
        if (2 === callCount) throw new Error('disk full');
        const fd = openSync(path, flags);
        realOpened.push({ path, flags, fd });
        return fd;
      },
    });

    const ok = spawnDaemon('node', 'script.mjs', [], 4003, deps);

    expect(ok).toBe(false);
    expect(realOpened.length).toBe(1);
    expect(closed).toContain(realOpened[0]?.fd);
    expect(existsSync(join(home, 'daemon-4003.pid'))).toBe(false);
  });

  it('returns false and cleans up when spawnChild throws', () => {
    const { deps, opened, closed } = makeDeps({
      spawnChild: () => {
        throw new Error('ENOMEM');
      },
    });

    const ok = spawnDaemon('node', 'script.mjs', [], 4004, deps);

    expect(ok).toBe(false);
    const lockEntry = opened.find((e) => 'wx' === e.flags);
    const logEntry = opened.find((e) => 'a' === e.flags);
    expect(lockEntry).toBeDefined();
    expect(logEntry).toBeDefined();
    expect(closed).toContain(lockEntry?.fd);
    expect(closed).toContain(logEntry?.fd);
    expect(existsSync(join(home, 'daemon-4004.pid'))).toBe(false);
  });

  it('returns false and cleans up when child.pid is undefined', () => {
    const undefinedPidChild: SpawnedChild = {
      pid: undefined,
      on: () => undefined,
      unref: () => undefined,
    };
    const { deps, opened, closed } = makeDeps({
      spawnChild: () => undefinedPidChild,
    });

    const ok = spawnDaemon('node', 'script.mjs', [], 4005, deps);

    expect(ok).toBe(false);
    const lockEntry = opened.find((e) => 'wx' === e.flags);
    const logEntry = opened.find((e) => 'a' === e.flags);
    expect(closed).toContain(lockEntry?.fd);
    expect(closed).toContain(logEntry?.fd);
    expect(existsSync(join(home, 'daemon-4005.pid'))).toBe(false);
  });

  // Field report (Windows): a pidfile that survived a reboot named an unrelated Bluetooth service
  // after the OS reused its pid. The port was free, but serve skipped the start because the pid was
  // alive, and the daemon never came up. A pidfile written before the last boot names no daemon.
  it('starts when the pidfile was written before the last boot, even though its pid is alive', () => {
    const harness = makeDeps({
      pidAlive: () => true,
      bootTimeMs: () => Date.now() - 60_000,
    });
    const pidFile = join(home, 'daemon-4007.pid');
    writeFileSync(pidFile, '424', 'utf8');
    const beforeBoot = (Date.now() - 3_600_000) / 1000;
    utimesSync(pidFile, beforeBoot, beforeBoot);

    expect(spawnDaemon('node', 'script.mjs', [], 4007, harness.deps)).toBe(true);
    expect(harness.wasSpawned()).toBe(true);
    expect(readFileSync(pidFile, 'utf8').trim()).toBe('12345');
  });

  it('returns false without spawning when a live daemon owns the port', () => {
    let spawned = false;
    const { deps } = makeDeps({
      pidAlive: () => true,
      spawnChild: () => {
        spawned = true;
        return { pid: 12345, on: () => undefined, unref: () => undefined };
      },
    });
    const pidFile = join(home, 'daemon-4006.pid');
    writeFileSync(pidFile, '99999', 'utf8');

    const ok = spawnDaemon('node', 'script.mjs', [], 4006, deps);

    expect(ok).toBe(false);
    expect(spawned).toBe(false);
  });

  it('reclaims a stale pidfile and spawns successfully', () => {
    const pidFile = join(home, 'daemon-4007.pid');
    writeFileSync(pidFile, '11111', 'utf8');

    const { deps } = makeDeps({ pidAlive: () => false });
    const ok = spawnDaemon('node', 'script.mjs', [], 4007, deps);

    expect(ok).toBe(true);
    expect(readFileSync(pidFile, 'utf8')).toBe('12345');
  });

  /**
   * The orphan branch is the only place a daemon that died without a clean stop is ever seen. It
   * wrote one line to the daemon log, which nobody uploads, so how often daemons die (and how old
   * they were) had no number.
   */
  it('reports a predecessor that died unclean, with its age', () => {
    const pidFile = join(home, 'daemon-4008.pid');
    writeFileSync(pidFile, '11111', 'utf8');
    const startedSecondsAgo = Date.now() / 1000 - 60;
    utimesSync(pidFile, startedSecondsAgo, startedSecondsAgo);
    const ages: number[] = [];

    const { deps } = makeDeps({
      pidAlive: () => false,
      onUncleanDeath: (ageMs) => ages.push(ageMs),
    });
    spawnDaemon('node', 'script.mjs', [], 4008, deps);

    expect(ages).toHaveLength(1);
    expect(ages[0]).toBeGreaterThanOrEqual(59_000);
  });

  it('reports why the predecessor died, read from its log before the log is rotated', () => {
    const pidFile = join(home, 'daemon-4010.pid');
    writeFileSync(pidFile, '11111', 'utf8');
    const startedMs = Date.now() - 120_000;
    utimesSync(pidFile, startedMs / 1000, startedMs / 1000);
    const lastBeat = JSON.stringify({
      t: new Date(startedMs + 30_000).toISOString(),
      event: 'reticle_daemon_alive',
      everyMs: 30_000,
      sessions: 1,
      served: true,
      rssMb: 150,
    });
    writeFileSync(join(home, 'daemon-4010.log'), `${lastBeat}\n`, 'utf8');
    const causes: unknown[] = [];

    const { deps } = makeDeps({
      pidAlive: () => false,
      onUncleanDeath: (_ageMs, cause) => causes.push(cause),
    });
    spawnDaemon('node', 'script.mjs', [], 4010, deps);

    expect(causes).toEqual([
      expect.objectContaining({ end: 'died_silently', sessions: 1, served: true, rssMb: 150 }),
    ]);
  });

  it('reports nothing when there was no predecessor', () => {
    const ages: number[] = [];
    const { deps } = makeDeps({ onUncleanDeath: (ageMs) => ages.push(ageMs) });
    spawnDaemon('node', 'script.mjs', [], 4009, deps);
    expect(ages).toEqual([]);
  });
});
