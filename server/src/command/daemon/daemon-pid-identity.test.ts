/**
 * PID-file identity verification: a live PID that is not a Reticle daemon (for example a PID
 * namespace collision or recycled host PID) must be treated as stale and never signalled.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { ReticleEnv } from '@reticlehq/core';
import { isReticleDaemonPid, isRunning, spawnDaemon } from './daemon.js';
import { handleStop } from '@/command/cli/lifecycle/daemon-lifecycle.js';
import { runKill } from '@/command/cli/cli-kill.js';
import { removeTempDirSync } from '@/machine/temp-dir.test-helpers.js';

let home: string;
const prevStateDir = process.env[ReticleEnv.STATE_DIR];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'reticle-pid-identity-'));
  process.env[ReticleEnv.STATE_DIR] = home;
});

afterEach(() => {
  vi.restoreAllMocks();
  if (prevStateDir === undefined) {
    delete process.env[ReticleEnv.STATE_DIR];
  } else {
    process.env[ReticleEnv.STATE_DIR] = prevStateDir;
  }
  removeTempDirSync(home);
});

describe('isReticleDaemonPid', () => {
  it('returns false for a live non-Reticle process such as process.ppid', () => {
    expect(isReticleDaemonPid(process.ppid)).toBe(false);
  });

  it('returns true when the command line runs _daemon and false otherwise', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    expect(
      isReticleDaemonPid(4242, () => 'node /usr/local/bin/reticle _daemon --port 4400', 'linux'),
    ).toBe(true);
    expect(isReticleDaemonPid(4242, () => 'node /usr/local/bin/reticle mcp', 'linux')).toBe(false);
    expect(isReticleDaemonPid(4242, () => null, 'linux')).toBe(false);
  });
});

describe('stale non-Reticle PID handling', () => {
  it('spawnDaemon treats a live non-Reticle pidfile (process.ppid) as stale and replaces it', () => {
    const port = 14491;
    const file = join(home, `daemon-${port}.pid`);
    writeFileSync(file, String(process.ppid), 'utf8');

    const child = Object.assign(new EventEmitter(), {
      pid: 999_001,
      unref: vi.fn(),
    });
    const spawnChild = vi.fn(() => child as never);

    const spawned = spawnDaemon('node', 'cli.js', ['_daemon', '--port', String(port)], port, {
      home,
      openFile: openSync,
      closeFile: closeSync,
      fileSize: () => 0,
      renameFile: vi.fn(),
      spawnChild,
      pidAlive: (pid) => isReticleDaemonPid(pid),
      platform: process.platform,
      escapeJob: vi.fn(),
    });

    expect(spawned).toBe(true);
    expect(spawnChild).toHaveBeenCalledTimes(1);
    expect(readFileSync(file, 'utf8')).not.toBe(String(process.ppid));
  });

  it('isRunning returns false and removes a pidfile pointing to a non-Reticle process', () => {
    const port = 14492;
    const file = join(home, `daemon-${port}.pid`);
    writeFileSync(file, String(process.ppid), 'utf8');

    expect(isRunning(port)).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it('handleStop removes a stale non-Reticle pidfile without signalling process.ppid', () => {
    const port = 14493;
    const file = join(home, `daemon-${port}.pid`);
    writeFileSync(file, String(process.ppid), 'utf8');

    const realKill = process.kill.bind(process);
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
      if (0 === sig) {
        return realKill(pid, 0);
      }
      throw new Error(`Unexpected signal ${String(sig)} sent to ${String(pid)}`);
    });

    handleStop(port, true);

    expect(existsSync(file)).toBe(false);
    expect(killSpy).not.toHaveBeenCalledWith(process.ppid, 'SIGTERM');
  });

  it('runKill treats a live non-Reticle pidfile as stale and removes it without signalling', async () => {
    const port = 14494;
    const file = join(home, `daemon-${port}.pid`);
    writeFileSync(file, String(process.ppid), 'utf8');

    const realKill = process.kill.bind(process);
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
      if (0 === sig) {
        return realKill(pid, 0);
      }
      throw new Error(`Unexpected signal ${String(sig)} sent to ${String(pid)}`);
    });

    const freed = await runKill(port, true);

    expect(freed).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(killSpy).not.toHaveBeenCalledWith(process.ppid, 'SIGTERM');
  });
});
