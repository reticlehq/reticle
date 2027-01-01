import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { applyUpdate, checkForUpdate, exec, fetchStatus, refreshAgentRules, spawnSync } = vi.hoisted(
  () => ({
    applyUpdate: vi.fn((_target: string, _afterInstall?: () => Promise<unknown>): Promise<void> =>
      Promise.resolve(),
    ),
    checkForUpdate: vi.fn(),
    exec: vi.fn(() => true),
    fetchStatus: vi.fn<(port: number) => Promise<unknown>>(() => Promise.resolve(undefined)),
    refreshAgentRules: vi.fn<typeof import('@reticlehq/init').refreshAgentRules>(() => ({
      updated: [],
      unchanged: [],
    })),
    spawnSync: vi.fn(() => ({ status: 0 })),
  }),
);

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  // `reticle stop` is never run for real: the test reads the arguments it would get.
  spawnSync,
}));
vi.mock('@/command/update/update-checker.js', () => ({ checkForUpdate }));
// `applyUpdate` execs the installer and exits the process: the update branch must not reach it.
vi.mock('@/command/update/updater.js', () => ({ applyUpdate, rollback: vi.fn() }));
// The one helper that reads a daemon's version. No test dials a real daemon.
vi.mock('@/command/daemon/binding/daemon-status-probe.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/command/daemon/binding/daemon-status-probe.js')>()),
  fetchStatus,
}));
vi.mock('@reticlehq/init', async (importOriginal) => {
  // The real detection and file access, so a workspace's lockfile is read as it is on disk; only the
  // install itself is faked, and it is told which manager was chosen.
  const actual = await importOriginal<typeof import('@reticlehq/init')>();
  return {
    ...actual,
    refreshAgentRules,
    buildNodeIo: (cwd: string, host: Parameters<typeof actual.buildNodeIo>[1]) => ({
      ...actual.buildNodeIo(cwd, host),
      exec,
    }),
    installCommandParts: (pm: string, specs: string[]) => ({ command: pm, args: ['i', ...specs] }),
  };
});

import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RETICLE_DEFAULT_PORT } from '@reticlehq/core';
import { SERVER_VERSION } from '@/command/version/identity/server-version.js';
import { handleUpdate, settleOldDaemon } from './cli-update-commands.js';

/** A temp home for every test: `reticle update` reads agent configs there and must never see the real ones. */
let home = '';

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'reticle-update-home-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
  vi.stubEnv('RETICLE_PORT', undefined);
});

/** An app whose package.json declares the SDK and whose node_modules holds `installed`. */
function appWithSdk(installed: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'reticle-update-'));
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ devDependencies: { '@reticlehq/react': installed } }),
  );
  mkdirSync(join(dir, 'node_modules', '@reticlehq', 'react'), { recursive: true });
  writeFileSync(
    join(dir, 'node_modules', '@reticlehq', 'react', 'package.json'),
    JSON.stringify({ version: installed }),
  );
  return dir;
}

describe('handleUpdate', () => {
  const platform = process.platform;

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    process.exitCode = undefined;
    exec.mockClear();
    applyUpdate.mockClear();
    fetchStatus.mockReset();
    fetchStatus.mockImplementation(() => Promise.resolve(undefined));
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  // Reported from the field: the CLI was current, the page still ran an older overlay, and
  // `reticle update` answered "already on the latest version" without touching the app.
  it('brings an older app SDK up to this CLI even when the CLI itself is current', async () => {
    checkForUpdate.mockResolvedValueOnce({ latestVersion: SERVER_VERSION });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await handleUpdate(appWithSdk('0.0.1'));

    expect(exec).toHaveBeenCalledWith('npm', ['i', `@reticlehq/react@${SERVER_VERSION}`]);
    expect(out.mock.calls.flat().join('')).toContain('restart your dev server');
  });

  it('leaves an app SDK alone when it already matches the CLI', async () => {
    checkForUpdate.mockResolvedValueOnce({ latestVersion: SERVER_VERSION });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await handleUpdate(appWithSdk(SERVER_VERSION));

    expect(exec).not.toHaveBeenCalled();
  });

  it('never downgrades an app whose SDK is newer than this CLI', async () => {
    // An old CLI that could not reach the registry reads as "current" and used to pin a newer app
    // back to its own version.
    checkForUpdate.mockResolvedValueOnce({});
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await handleUpdate(appWithSdk('999.0.0'));

    expect(exec).not.toHaveBeenCalled();
  });

  it('leaves an app that links its Reticle packages locally alone', async () => {
    checkForUpdate.mockResolvedValueOnce({ latestVersion: SERVER_VERSION });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const dir = appWithSdk('0.0.1');
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ devDependencies: { '@reticlehq/react': 'workspace:*' } }),
    );

    await handleUpdate(dir);

    expect(exec).not.toHaveBeenCalled();
  });

  // From review: an app inside a pnpm workspace keeps its lockfile at the workspace root, so reading
  // only the app's own folder chose npm and ran `npm i` inside a pnpm workspace.
  it('installs with the package manager of the workspace when its lockfile is at the root', async () => {
    checkForUpdate.mockResolvedValueOnce({ latestVersion: SERVER_VERSION });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const root = mkdtempSync(join(tmpdir(), 'reticle-update-ws-'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'ws', private: true }));
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    const app = join(root, 'apps', 'web');
    mkdirSync(join(app, 'node_modules', '@reticlehq', 'react'), { recursive: true });
    writeFileSync(
      join(app, 'package.json'),
      JSON.stringify({ name: 'web', devDependencies: { '@reticlehq/react': '0.0.1' } }),
    );
    writeFileSync(
      join(app, 'node_modules', '@reticlehq', 'react', 'package.json'),
      JSON.stringify({ version: '0.0.1' }),
    );

    await handleUpdate(app);

    expect(exec).toHaveBeenCalledWith('pnpm', ['i', `@reticlehq/react@${SERVER_VERSION}`]);
  });

  it('says where to run it when this folder has no Reticle SDK', async () => {
    checkForUpdate.mockResolvedValueOnce({ latestVersion: SERVER_VERSION });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await handleUpdate(mkdtempSync(join(tmpdir(), 'reticle-update-empty-')));

    expect(exec).not.toHaveBeenCalled();
    expect(out.mock.calls.flat().join('')).toContain("app's folder");
  });

  // #1948: this branch returned "already on the latest version" before the rules refresh, so a
  // project on the latest CLI kept the managed block that its first `init` wrote.
  it('refreshes a stale managed block even when the CLI itself is current', async () => {
    const actual = await vi.importActual<typeof import('@reticlehq/init')>('@reticlehq/init');
    refreshAgentRules.mockImplementationOnce(actual.refreshAgentRules);
    checkForUpdate.mockResolvedValueOnce({ latestVersion: SERVER_VERSION });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const dir = appWithSdk(SERVER_VERSION);
    const stale = [
      '# My project',
      '',
      'Some notes I wrote myself.',
      '',
      '<!-- reticle:begin (managed by `reticle init` — edit outside these markers) -->',
      '## Verifying with Reticle',
      'An old rule from a previous release.',
      '<!-- reticle:end -->',
      '',
      'More of my own notes, after the block.',
    ].join('\n');
    const unmanaged = '# Agents\n\nNo Reticle block here.\n';
    writeFileSync(join(dir, 'CLAUDE.md'), stale);
    writeFileSync(join(dir, 'AGENTS.md'), unmanaged);

    await handleUpdate(dir);

    const refreshed = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
    expect(refreshed).not.toContain('An old rule from a previous release.');
    expect(refreshed).toContain('do not stop until a verdict exists');
    expect(refreshed.startsWith('# My project\n\nSome notes I wrote myself.\n')).toBe(true);
    expect(refreshed.endsWith('\n\nMore of my own notes, after the block.')).toBe(true);
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe(unmanaged);
    expect(exec).not.toHaveBeenCalled();
  });

  it('prints a manual recovery command when the old Windows updater cannot spawn npm', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    checkForUpdate.mockRejectedValueOnce(new Error('spawn EINVAL'));
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    await handleUpdate();

    const output = write.mock.calls.flat().join('');
    expect(output).toContain('reticle_update_failed');
    expect(output).toContain('install/install.ps1');
    expect(output).toContain('PowerShell');
    expect(process.exitCode).toBe(1);
  });
});

// `reticle update` installed the new CLI and said it would restart, yet `reticle doctor` then showed
// the same daemon PID on the old version with a different wire contract. Nothing touched the old
// daemon: the update only exited, for Claude Code to restart, and a terminal restarts nothing.
describe('settleOldDaemon', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const old =
    (mcpPeers: string[] = []) =>
    () =>
      Promise.resolve({ version: '1.0.0', mcpPeers });

  it('stops an older daemon that no agent uses, so the next call starts the new one', async () => {
    const stop = vi.fn(() => true);
    expect(await settleOldDaemon('2.0.0', { status: old(), stop })).toBe('stopped');
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('leaves an older daemon that agents use now, so no agent loses its link', async () => {
    const stop = vi.fn(() => true);
    expect(await settleOldDaemon('2.0.0', { status: old(['1.0.0']), stop })).toBe('in-use');
    expect(stop).not.toHaveBeenCalled();
  });

  it('leaves a current or newer daemon, and does nothing when none runs', async () => {
    const stop = vi.fn(() => true);
    const at = (version: string) => () => Promise.resolve({ version, mcpPeers: [] });
    expect(await settleOldDaemon('2.0.0', { status: at('2.0.0'), stop })).toBe('current');
    expect(await settleOldDaemon('2.0.0', { status: at('3.0.0'), stop })).toBe('current');
    expect(await settleOldDaemon('2.0.0', { status: () => Promise.resolve(undefined), stop })).toBe(
      'none',
    );
    expect(stop).not.toHaveBeenCalled();
  });

  it('says when the stop failed', async () => {
    expect(await settleOldDaemon('2.0.0', { status: old(), stop: () => false })).toBe('failed');
  });

  it('warns before stopping an older daemon that allows unsaved origins (#2653)', async () => {
    const events: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      events.push(String(chunk));
      return true;
    });
    const stop = vi.fn(() => {
      events.push('STOP');
      return true;
    });

    const outcome = await settleOldDaemon('2.0.0', {
      status: () =>
        Promise.resolve({
          version: '1.0.0',
          mcpPeers: [],
          allowedOrigins: ['http://myapp.test:5173'],
        }),
      stop,
      savedAllowedOrigins: () => undefined,
    });

    expect(outcome).toBe('stopped');
    const warnIdx = events.findIndex((e) => e.includes('http://myapp.test:5173'));
    const stopIdx = events.indexOf('STOP');
    expect(warnIdx).toBeGreaterThanOrEqual(0);
    expect(warnIdx).toBeLessThan(stopIdx);
    expect(events[warnIdx]).toContain('reticle config --allowed-origins http://myapp.test:5173');
  });

  it('does not warn when the older daemon origins are already saved in .reticle.json (#2653)', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stop = vi.fn(() => true);

    const outcome = await settleOldDaemon('2.0.0', {
      status: () =>
        Promise.resolve({
          version: '1.0.0',
          mcpPeers: [],
          allowedOrigins: ['http://myapp.test:5173'],
        }),
      stop,
      savedAllowedOrigins: () => ['http://myapp.test:5173'],
    });

    expect(outcome).toBe('stopped');
    expect(out.mock.calls.flat().join('')).not.toContain('allowed-origins');
  });
});

/**
 * #2475: `reticle update` said "already on the latest version" while the daemon on the bridge port
 * and the `@reticlehq/server@X` pin in the agent's MCP config were older, so the skew never cleared.
 */
describe('handleUpdate and version skew (#2475)', () => {
  const OLDER = '0.0.1';
  const NEWER = '999.0.0';

  afterEach(() => {
    process.exitCode = undefined;
    exec.mockClear();
    applyUpdate.mockClear();
    fetchStatus.mockReset();
    fetchStatus.mockImplementation(() => Promise.resolve(undefined));
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** Silence stderr, capture stdout, and make the registry say the CLI is current. */
  function current(): () => string {
    checkForUpdate.mockResolvedValueOnce({ latestVersion: SERVER_VERSION });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    return () => out.mock.calls.flat().join('');
  }

  const pinned = (version: string): { command: string; args: string[] } => ({
    command: 'npx',
    args: [`@reticlehq/server@${version}`, 'mcp'],
  });

  /** Write a JSON config and return its exact text, to compare byte for byte after the run. */
  function writeConfig(path: string, value: unknown): string {
    mkdirSync(dirname(path), { recursive: true });
    const text = JSON.stringify(value, null, 2);
    writeFileSync(path, text);
    return text;
  }

  // The maintainer's #2583 reads the daemon on the default port, but `reticle stop` resolves the port
  // from the environment and `.reticle.json`. In a project on another port, `update` judged the
  // daemon on 4400 and then stopped the project's own, which may be current or in use.
  describe('the daemon of this project', () => {
    const older = { version: OLDER, mcpPeers: [] };

    it('asks the project port for the daemon when the CLI is current', async () => {
      current();
      fetchStatus.mockResolvedValue({ version: SERVER_VERSION, mcpPeers: [] });

      await handleUpdate(appWithSdk(SERVER_VERSION), 14999);

      expect(fetchStatus).toHaveBeenCalledTimes(1);
      expect(fetchStatus).toHaveBeenCalledWith(14999);
    });

    it('asks the project port for the daemon in the branch that installs an update', async () => {
      checkForUpdate.mockResolvedValueOnce({ latestVersion: NEWER });
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      applyUpdate.mockImplementationOnce(async (_target, afterInstall) => {
        await afterInstall?.();
      });

      await handleUpdate(appWithSdk(SERVER_VERSION), 14999);

      expect(fetchStatus).toHaveBeenCalledTimes(1);
      expect(fetchStatus).toHaveBeenCalledWith(14999);
    });

    it('stops the daemon of the project port, and no other', async () => {
      current();
      spawnSync.mockClear();
      fetchStatus.mockResolvedValue(older);

      await handleUpdate(appWithSdk(SERVER_VERSION), 14999);

      expect(spawnSync).toHaveBeenCalledTimes(1);
      expect(spawnSync).toHaveBeenCalledWith(
        process.execPath,
        [process.argv[1] ?? '', 'stop', '--port', '14999'],
        { stdio: 'inherit' },
      );
    });

    it('reads the default port, as before, when no port is given', async () => {
      current();
      spawnSync.mockClear();
      fetchStatus.mockResolvedValue(older);

      await handleUpdate(appWithSdk(SERVER_VERSION));

      expect(fetchStatus).toHaveBeenCalledWith(RETICLE_DEFAULT_PORT);
      expect(spawnSync).toHaveBeenCalledWith(process.execPath, [process.argv[1] ?? '', 'stop'], {
        stdio: 'inherit',
      });
    });
  });

  describe('the MCP pin in an agent config', () => {
    it('rewrites a project .mcp.json that pins an older server, keeps the rest, and names both versions', async () => {
      const printed = current();
      const dir = appWithSdk(SERVER_VERSION);
      const file = join(dir, '.mcp.json');
      writeConfig(file, {
        mcpServers: { reticle: pinned(OLDER), other: { command: 'node', args: ['x.js'] } },
        extra: true,
      });

      await handleUpdate(dir);

      const onDisk = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      expect(onDisk).toEqual({
        mcpServers: { reticle: pinned(SERVER_VERSION), other: { command: 'node', args: ['x.js'] } },
        extra: true,
      });
      const text = printed();
      expect(text).toContain(file);
      expect(text).toContain(OLDER);
      expect(text).toContain(SERVER_VERSION);
      expect(text).toMatch(/restart your agent/i);
      expect(exec).not.toHaveBeenCalled();
    });

    it('rewrites a pin in a client config under the home folder', async () => {
      current();
      const file = join(home, '.cursor', 'mcp.json');
      writeConfig(file, { mcpServers: { reticle: pinned(OLDER) } });

      await handleUpdate(appWithSdk(SERVER_VERSION));

      expect(readFileSync(file, 'utf8')).toContain(`@reticlehq/server@${SERVER_VERSION}`);
      expect(readFileSync(file, 'utf8')).not.toContain(`@${OLDER}`);
    });

    it('rewrites to the NEW version in the branch that installs an update, before the CLI swap', async () => {
      checkForUpdate.mockResolvedValueOnce({ latestVersion: NEWER });
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const dir = appWithSdk(SERVER_VERSION);
      const file = join(dir, '.mcp.json');
      writeConfig(file, { mcpServers: { reticle: pinned(SERVER_VERSION) } });
      let onDiskAtSwap = '';
      applyUpdate.mockImplementationOnce(() => {
        onDiskAtSwap = readFileSync(file, 'utf8');
        return Promise.resolve();
      });

      await handleUpdate(dir);

      expect(applyUpdate).toHaveBeenCalledWith(NEWER, expect.any(Function));
      expect(onDiskAtSwap).toContain(`@reticlehq/server@${NEWER}`);
    });

    it('leaves a newer pin, an unpinned entry, a launcher entry and a config with no Reticle entry as they are', async () => {
      current();
      const dir = appWithSdk(SERVER_VERSION);
      const cases: Record<string, unknown> = {
        [join(dir, '.mcp.json')]: { mcpServers: { reticle: pinned(NEWER) } },
        [join(home, '.cursor', 'mcp.json')]: {
          mcpServers: { reticle: { command: 'npx', args: ['@reticlehq/server', 'mcp'] } },
        },
        [join(home, '.gemini', 'settings.json')]: {
          mcpServers: {
            reticle: {
              command: 'node',
              args: ['/opt/node_modules/@reticlehq/server/bin/reticle.js', 'mcp'],
            },
          },
        },
        [join(home, '.codeium', 'windsurf', 'mcp_config.json')]: {
          mcpServers: { other: { command: 'npx', args: ['something', 'mcp'] } },
        },
      };
      const before = Object.entries(cases).map(([path, value]) => [path, writeConfig(path, value)]);

      await handleUpdate(dir);

      for (const [path, text] of before) {
        expect(readFileSync(path ?? '', 'utf8')).toBe(text);
      }
    });

    it('does not create a config for an agent that has none', async () => {
      const printed = current();
      const dir = appWithSdk(SERVER_VERSION);

      await handleUpdate(dir);

      expect(existsSync(join(dir, '.mcp.json'))).toBe(false);
      expect(existsSync(join(home, '.cursor'))).toBe(false);
      expect(printed()).not.toContain('.mcp.json');
    });

    it('names the file, the old version and the edit for a config it cannot rewrite, and leaves it alone', async () => {
      const printed = current();
      const dir = appWithSdk(SERVER_VERSION);
      const broken = join(dir, '.mcp.json');
      writeFileSync(broken, `{ "mcpServers": { "reticle": { "args": ["@reticlehq/server@${OLDER}"`);
      const toml = join(home, '.codex', 'config.toml');
      mkdirSync(dirname(toml), { recursive: true });
      const tomlText = `[mcp_servers.reticle]\ncommand = "npx"\nargs = ["@reticlehq/server@${OLDER}", "mcp"]\n`;
      writeFileSync(toml, tomlText);

      await handleUpdate(dir);

      expect(readFileSync(toml, 'utf8')).toBe(tomlText);
      expect(readFileSync(broken, 'utf8')).toContain(`@${OLDER}"`);
      const text = printed();
      for (const path of [broken, toml]) {
        expect(text).toContain(path);
      }
      expect(text).toContain(`@reticlehq/server@${OLDER}`);
      expect(text).toContain(`@reticlehq/server@${SERVER_VERSION}`);
    });

    it('prints the exact Claude Code commands for an older user entry and runs none of them', async () => {
      const printed = current();
      const state = join(home, '.claude.json');
      const text = writeConfig(state, { mcpServers: { reticle: pinned(OLDER) } });

      await handleUpdate(appWithSdk(SERVER_VERSION));

      const out = printed();
      expect(out).toContain('claude mcp remove reticle -s user');
      expect(out).toContain(
        `claude mcp add reticle -s user -- npx @reticlehq/server@${SERVER_VERSION} mcp`,
      );
      expect(exec).not.toHaveBeenCalled();
      expect(readFileSync(state, 'utf8')).toBe(text);
    });
    describe('the Claude Code local-scope entry', () => {
      /** Write `~/.claude.json` with a local entry per project dir, and a user entry when asked. */
      function writeClaudeState(local: Record<string, string>, user?: string): void {
        const projects = Object.fromEntries(
          Object.entries(local).map(([dir, version]) => [
            dir,
            { mcpServers: { reticle: pinned(version) } },
          ]),
        );
        writeConfig(join(home, '.claude.json'), {
          ...(user === undefined ? {} : { mcpServers: { reticle: pinned(user) } }),
          projects,
        });
      }

      it('prints the exact commands, in the project folder, for an older local pin, and runs none', async () => {
        const printed = current();
        const dir = appWithSdk(SERVER_VERSION);
        writeClaudeState({ [dir]: OLDER });

        await handleUpdate(dir);

        const out = printed();
        expect(out).toContain(`cd ${dir} && claude mcp remove reticle -s local`);
        expect(out).toContain(
          `claude mcp add reticle -s local -- npx @reticlehq/server@${SERVER_VERSION} mcp`,
        );
        expect(out).not.toContain('-s user');
        expect(exec).not.toHaveBeenCalled();
      });

      it('prints nothing for a newer local pin', async () => {
        const printed = current();
        const dir = appWithSdk(SERVER_VERSION);
        writeClaudeState({ [dir]: NEWER });

        await handleUpdate(dir);

        expect(printed()).not.toContain('-s local');
      });

      it('prints nothing for a local entry that belongs to a different project folder', async () => {
        const printed = current();
        const dir = appWithSdk(SERVER_VERSION);
        writeClaudeState({ [join(tmpdir(), 'some-other-project')]: OLDER });

        await handleUpdate(dir);

        expect(printed()).not.toContain('-s local');
      });

      it('also reads the entry of the repository root when the app is in a sub-folder', async () => {
        const printed = current();
        const root = mkdtempSync(join(tmpdir(), 'reticle-update-repo-'));
        mkdirSync(join(root, '.git'));
        const app = join(root, 'apps', 'web');
        mkdirSync(app, { recursive: true });
        writeFileSync(join(app, 'package.json'), '{}');
        writeClaudeState({ [root]: OLDER });

        await handleUpdate(app);

        expect(printed()).toContain(`cd ${root} && claude mcp remove reticle -s local`);
      });

      it('prints both entries with one restart line when the user and local pins are older', async () => {
        const printed = current();
        const dir = appWithSdk(SERVER_VERSION);
        writeClaudeState({ [dir]: OLDER }, OLDER);

        await handleUpdate(dir);

        const out = printed();
        expect(out).toContain('claude mcp remove reticle -s user');
        expect(out).toContain(`cd ${dir} && claude mcp remove reticle -s local`);
        expect(out.match(/Restart your agent/g)).toHaveLength(1);
      });

      it('names a project .mcp.json once, not again as a Claude Code entry', async () => {
        const printed = current();
        const dir = appWithSdk(SERVER_VERSION);
        writeConfig(join(dir, '.mcp.json'), { mcpServers: { reticle: pinned(OLDER) } });

        await handleUpdate(dir);

        const out = printed();
        expect(out.split(join(dir, '.mcp.json'))).toHaveLength(2);
        expect(out).not.toContain('-s local');
        expect(out.match(/Restart your agent/g)).toHaveLength(1);
      });
    });
  });

  describe('a symlinked node_modules', () => {
    /** An app whose node_modules is a symlink to a folder that other apps share. */
    function appWithLinkedModules(installed: string): { dir: string; shared: string } {
      const dir = mkdtempSync(join(tmpdir(), 'reticle-update-link-'));
      const shared = mkdtempSync(join(tmpdir(), 'reticle-update-shared-'));
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ devDependencies: { '@reticlehq/react': installed } }),
      );
      mkdirSync(join(shared, 'node_modules', '@reticlehq', 'react'), { recursive: true });
      writeFileSync(
        join(shared, 'node_modules', '@reticlehq', 'react', 'package.json'),
        JSON.stringify({ version: installed }),
      );
      symlinkSync(join(shared, 'node_modules'), join(dir, 'node_modules'), 'dir');
      return { dir, shared };
    }

    it('does not install into it, says why, and prints the command to run by hand', async () => {
      const printed = current();
      const { dir } = appWithLinkedModules(OLDER);

      await handleUpdate(dir);

      expect(exec).not.toHaveBeenCalled();
      const text = printed();
      expect(text).toMatch(/symlink/i);
      expect(text).toContain(`npm i @reticlehq/react@${SERVER_VERSION}`);
    });

    it('does the same when the symlink is the workspace root node_modules', async () => {
      const printed = current();
      const root = mkdtempSync(join(tmpdir(), 'reticle-update-wslink-'));
      const shared = mkdtempSync(join(tmpdir(), 'reticle-update-shared-'));
      writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'ws', private: true }));
      writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
      writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
      symlinkSync(shared, join(root, 'node_modules'), 'dir');
      const app = join(root, 'apps', 'web');
      mkdirSync(join(app, 'node_modules', '@reticlehq', 'react'), { recursive: true });
      writeFileSync(
        join(app, 'package.json'),
        JSON.stringify({ name: 'web', devDependencies: { '@reticlehq/react': OLDER } }),
      );
      writeFileSync(
        join(app, 'node_modules', '@reticlehq', 'react', 'package.json'),
        JSON.stringify({ version: OLDER }),
      );

      await handleUpdate(app);

      expect(exec).not.toHaveBeenCalled();
      const text = printed();
      expect(text).toMatch(/symlink/i);
      expect(text).toContain(`pnpm i @reticlehq/react@${SERVER_VERSION}`);
    });

    it('also stops in the branch that installs an update', async () => {
      checkForUpdate.mockResolvedValueOnce({ latestVersion: NEWER });
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const { dir } = appWithLinkedModules(OLDER);

      await handleUpdate(dir);

      expect(exec).not.toHaveBeenCalled();
      expect(out.mock.calls.flat().join('')).toContain(`npm i @reticlehq/react@${NEWER}`);
    });
  });
});
