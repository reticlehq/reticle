/**
 * PID-file identity verification: a live PID that is not a Reticle daemon (for example a PID
 * namespace collision or recycled host PID) must be treated as stale and never signalled, while an
 * unknown lookup result (`exec` returns `null`) must keep the pid file intact.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { ReticleEnv } from '@reticlehq/core';
import { PortPresence } from '@/command/daemon/binding/port-presence.js';
import { checkReticleDaemonPid, isRunning, spawnDaemon } from './daemon.js';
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

describe('checkReticleDaemonPid', () => {
  it.skipIf('win32' === process.platform)(
    'returns not-daemon for a live non-Reticle process such as process.ppid',
    () => {
      expect(checkReticleDaemonPid(process.ppid)).toBe('not-daemon');
    },
  );

  it('distinguishes daemon, not-daemon, and unknown when lookup fails', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    expect(
      checkReticleDaemonPid(4242, () => 'node /usr/local/bin/reticle _daemon --port 4400', 'linux'),
    ).toBe('daemon');
    expect(checkReticleDaemonPid(4242, () => 'node /usr/local/bin/reticle mcp', 'linux')).toBe(
      'not-daemon',
    );
    expect(checkReticleDaemonPid(4242, () => null, 'linux')).toBe('unknown');
  });
});

describe('stale non-Reticle PID handling', () => {
  it.skipIf('win32' === process.platform)(
    'spawnDaemon treats a live non-Reticle pidfile (process.ppid) as stale and replaces it',
    () => {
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
        pidAlive: (pid) => 'not-daemon' !== checkReticleDaemonPid(pid),
        platform: process.platform,
        escapeJob: vi.fn(),
      });

      expect(spawned).toBe(true);
      expect(spawnChild).toHaveBeenCalledTimes(1);
      expect(readFileSync(file, 'utf8')).not.toBe(String(process.ppid));
    },
  );

  it.skipIf('win32' === process.platform)(
    'isRunning returns false and removes a pidfile pointing to a non-Reticle process',
    () => {
      const port = 14492;
      const file = join(home, `daemon-${port}.pid`);
      writeFileSync(file, String(process.ppid), 'utf8');

      expect(isRunning(port)).toBe(false);
      expect(existsSync(file)).toBe(false);
    },
  );

  it.skipIf('win32' === process.platform)(
    'handleStop removes a stale non-Reticle pidfile without signalling process.ppid',
    () => {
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
    },
  );

  it.skipIf('win32' === process.platform)(
    'runKill treats a live non-Reticle pidfile as stale and removes it without signalling',
    async () => {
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
    },
  );
});

describe('unknown PID lookup (missing or failing ps)', () => {
  it.skipIf('win32' === process.platform)(
    'isRunning returns true and keeps the pidfile when exec returns null',
    () => {
      const port = 14495;
      const file = join(home, `daemon-${port}.pid`);
      writeFileSync(file, String(process.ppid), 'utf8');

      expect(isRunning(port, () => null)).toBe(true);
      expect(existsSync(file)).toBe(true);
    },
  );

  it.skipIf('win32' === process.platform)(
    'handleStop keeps the pidfile and declines to signal when exec returns null',
    () => {
      const port = 14496;
      const file = join(home, `daemon-${port}.pid`);
      writeFileSync(file, String(process.ppid), 'utf8');

      const realKill = process.kill.bind(process);
      const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
        if (0 === sig) {
          return realKill(pid, 0);
        }
        throw new Error(`Unexpected signal ${String(sig)} sent to ${String(pid)}`);
      });

      handleStop(port, false, () => null);

      expect(existsSync(file)).toBe(true);
      expect(killSpy).not.toHaveBeenCalledWith(process.ppid, 'SIGTERM');
    },
  );

  it.skipIf('win32' === process.platform)(
    'runKill keeps the pidfile, does not signal, and returns false when exec returns null',
    async () => {
      const port = 14497;
      const file = join(home, `daemon-${port}.pid`);
      writeFileSync(file, String(process.ppid), 'utf8');

      const realKill = process.kill.bind(process);
      const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
        if (0 === sig) {
          return realKill(pid, 0);
        }
        throw new Error(`Unexpected signal ${String(sig)} sent to ${String(pid)}`);
      });

      const freed = await runKill(port, true, {
        presence: () => Promise.resolve(PortPresence.FREE),
        status: () => Promise.resolve(undefined),
        listener: () => null,
        hostListenerPid: () => null,
        recordedPid: () => null,
        recordedIdentity: () => checkReticleDaemonPid(process.ppid, () => null),
        shutdown: () => Promise.resolve(false),
        terminate: () => Promise.reject(new Error('terminate must not be called for unknown PID')),
        removePid: () => {
          throw new Error('removePid must not be called for unknown PID');
        },
        log: vi.fn(),
      });

      expect(freed).toBe(false);
      expect(existsSync(file)).toBe(true);
      expect(killSpy).not.toHaveBeenCalledWith(process.ppid, 'SIGTERM');
    },
  );
});
