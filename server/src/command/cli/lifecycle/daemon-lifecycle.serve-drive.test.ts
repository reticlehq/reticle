import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PortPresence, probePresence } from '@/command/daemon/binding/port-presence.js';
import { fetchStatus } from '@/command/daemon/binding/daemon-status-probe.js';
import { runKill } from '@/command/cli/cli-kill.js';
import { log } from '@/log.js';
import { handleRestart, handleServe } from './daemon-lifecycle.js';

vi.mock('@/command/daemon/binding/port-presence.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/command/daemon/binding/port-presence.js')>()),
  probePresence: vi.fn(),
}));
vi.mock('@/command/daemon/binding/daemon-status-probe.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/command/daemon/binding/daemon-status-probe.js')>()),
  fetchStatus: vi.fn(),
}));
vi.mock('@/command/cli/cli-kill.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/command/cli/cli-kill.js')>()),
  runKill: vi.fn(),
}));
vi.mock('@/log.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/log.js')>()),
  log: vi.fn(),
}));

const PORT = 4400;
const DRIVE_URL = 'http://localhost:5173';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(probePresence).mockResolvedValue(PortPresence.DAEMON);
  vi.mocked(fetchStatus).mockResolvedValue(undefined);
  vi.mocked(runKill).mockResolvedValue(false);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('serve flags on an existing daemon (#1692)', () => {
  it('refuses an ignored --drive flag and points to reticle drive', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    handleServe({ port: PORT, driveUrl: DRIVE_URL, headless: true, http: false });

    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(1);
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining('reticle drive'));
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining(DRIVE_URL));
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining(`reticle drive '${DRIVE_URL}'`));
    });
    expect(log).toHaveBeenCalledWith(
      'reticle_daemon_start_refused',
      expect.objectContaining({ port: PORT }),
    );
  });

  it('prints a runnable command with a custom port and the exact URL (#1692)', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const otherPort = 4499;

    handleServe({ port: otherPort, driveUrl: DRIVE_URL, headless: true, http: false });

    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(1);
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining(`RETICLE_PORT=${String(otherPort)} reticle drive '${DRIVE_URL}'`),
      );
    });
  });

  it('still attaches without an error when serve has no --drive flag', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    handleServe({ port: PORT, headless: true, http: false });

    await vi.waitFor(() => {
      expect(log).toHaveBeenCalledWith('reticle_daemon_already_running', { port: PORT });
    });
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('restart warns before dropping unsaved allowed origins (#2653)', () => {
  it('writes a warning to stderr before killing a daemon with unsaved allowedOrigins', async () => {
    const order: string[] = [];
    vi.mocked(fetchStatus).mockResolvedValue({
      running: true,
      version: '4.4.2',
      sessions: [],
      allowedOrigins: ['http://myapp.test:5173'],
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      order.push(String(chunk));
      return true;
    });
    vi.mocked(runKill).mockImplementation(() => {
      order.push('KILL');
      return Promise.resolve(false);
    });
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await handleRestart(PORT, false, undefined);

    const warnIdx = order.findIndex((entry) => entry.includes('http://myapp.test:5173'));
    const killIdx = order.indexOf('KILL');
    expect(warnIdx).toBeGreaterThanOrEqual(0);
    expect(warnIdx).toBeLessThan(killIdx);
    expect(order[warnIdx]).toContain('reticle config --allowed-origins http://myapp.test:5173');
  });

  it('stays silent when the next daemon will load the same allowedOrigins', async () => {
    vi.mocked(fetchStatus).mockResolvedValue({
      running: true,
      version: '4.4.2',
      sessions: [],
      allowedOrigins: ['http://myapp.test:5173'],
    });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await handleRestart(PORT, false, ['http://myapp.test:5173']);

    expect(stderr).not.toHaveBeenCalled();
  });
});
