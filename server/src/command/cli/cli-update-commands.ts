/**
 * The self-update command pair — `reticle update` and `reticle update --rollback`.
 *
 * Split out of cli.ts, which sits at the 600-line cap: these two are one cohesive unit (swap the
 * installed version, restart) and the file they came from is the CLI's dispatch table, which grows
 * for entirely different reasons.
 */
import { checkForUpdate } from '@/command/update/update-checker.js';
import { isNewerVersion, updateTarget } from '@/command/update/update-nudge.js';
import { applyUpdate, rollback } from '@/command/update/updater.js';
import {
  refreshAgentRules,
  detectPackageManager,
  buildNodeIo,
  enclosingWorkspaceRoot,
  SILENT_HOST,
} from '@reticlehq/init';
import { SERVER_VERSION } from '@/command/version/identity/server-version.js';
import { log } from '@/log.js';
import { readFileSync, writeFileSync, existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { RETICLE_DEFAULT_PORT } from '@reticlehq/core';
import { fetchStatus } from '@/command/daemon/binding/daemon-status-probe.js';
import { readProjectAllowedOrigins } from './ports/resolve/cli-port.js';
import { unsavedOriginsNote } from '@/status-payload.js';
import { reticleDepsOf, sdkSyncCommand } from '@/command/update/sdk-sync.js';
import { PORT_FLAG } from './cli-parse-grammar.js';
import { syncMcpPins } from '@/command/update/update-skew.js';
import { installedSdkVersion, readTextFile } from '@/command/cli/launch/sdk-version-match.js';

const WINDOWS_MANUAL_UPDATE =
  'irm https://raw.githubusercontent.com/reticlehq/reticle/main/install/install.ps1 | iex';

/**
 * What a person reads. `log` lines are JSON on stderr for the daemon's log, and a human running
 * `reticle update` in a terminal used to see nothing else — not even that the restart was theirs.
 */
const MSG_SDK_SYNCED = (version: string): string =>
  `Updated this app's Reticle SDK to ${version}. Now restart your dev server and reload the tab: ` +
  'a running dev server keeps serving the old SDK, overlay included.';
const MSG_SDK_SYNC_FAILED = (command: string): string =>
  `Could not update this app's Reticle SDK. Run \`${command}\`, then restart your dev server.`;
const MSG_SDK_SYMLINK = (modules: string, command: string): string =>
  `${modules} is a symlink, so an install here can replace the link or change a folder that other ` +
  `projects share. Reticle did not run it. To update this app's Reticle SDK, run \`${command}\` ` +
  'yourself, then restart your dev server.';
const MSG_CLI_LATEST = (version: string): string =>
  `This Reticle CLI is on the latest version (${version}).`;
const MSG_SDK_LINKED =
  'This app links its Reticle packages locally, so `reticle update` leaves them as they are.';
/** Dependency specs that point at a local copy, not the registry: rewriting one to a pin breaks it. */
const LOCAL_SPEC = /^(workspace|link|file|portal):/;

function linksLocally(manifest: unknown, packages: readonly string[]): boolean {
  if ('object' !== typeof manifest || null === manifest) {
    return false;
  }
  const m = manifest as Record<string, unknown>;
  return packages.some((name) =>
    ['dependencies', 'devDependencies'].some((field) => {
      const deps = m[field];
      if ('object' !== typeof deps || null === deps) {
        return false;
      }
      const spec = (deps as Record<string, unknown>)[name];
      return 'string' === typeof spec && LOCAL_SPEC.test(spec);
    }),
  );
}
const MSG_NO_SDK_HERE =
  "No Reticle SDK in this folder, so only the CLI was checked. Run `reticle update` in your app's " +
  'folder to bring its SDK up too.';

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** Is `path` a symlink? A missing path is not one. */
function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Bring the SDK in the CURRENT project to the version being installed.
 *
 * Best-effort and non-fatal on purpose: `reticle update` is run from wherever the human happens to
 * be, which is often not an app at all. A directory with no manifest, or one that has none of our
 * packages, simply has nothing to sync — that is a normal outcome, not a failure, and it must never
 * stop the CLI half from happening.
 */
function syncProjectSdk(target: string, cwd: string): void {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  } catch {
    say(MSG_NO_SDK_HERE);
    return; // not an app directory
  }
  const packages = reticleDepsOf(manifest);
  if (linksLocally(manifest, packages)) {
    say(MSG_SDK_LINKED);
    return;
  }
  // Nothing to trace and nothing to report: this reads the manifest and runs one package-manager
  // command. It never enters `runInit`, so there is no init outcome for a host to carry.
  const io = buildNodeIo(cwd, SILENT_HOST);
  // A workspace member keeps its lockfile at the workspace root: read both, or an app in a pnpm
  // workspace looks lockfile-less and is installed with npm.
  const workspace = enclosingWorkspaceRoot(cwd, io);
  const rootIo = workspace === undefined ? io : buildNodeIo(workspace, SILENT_HOST);
  const pm = detectPackageManager(
    new Set([...io.rootFiles(), ...rootIo.rootFiles()]),
    new Set([...io.listDirs('node_modules'), ...rootIo.listDirs('node_modules')]),
  );
  const cmd = sdkSyncCommand(pm, packages, target);
  if (null === cmd) {
    log('reticle_update_sdk', { synced: false, reason: 'no @reticlehq packages in this project' });
    say(MSG_NO_SDK_HERE);
    return;
  }
  const line = `${cmd.command} ${cmd.args.join(' ')}`;
  // A package manager installs through a symlinked node_modules into the folder it points at, or
  // replaces the link with a real folder. Both change what other projects see: print, do not run.
  const linked = [cwd, ...(workspace === undefined ? [] : [workspace])]
    .map((dir) => join(dir, 'node_modules'))
    .find(isSymlink);
  if (linked !== undefined) {
    log('reticle_update_sdk', { synced: false, reason: 'node_modules is a symlink', linked });
    say(MSG_SDK_SYMLINK(linked, line));
    return;
  }
  const ok = io.exec(cmd.command, cmd.args);
  log('reticle_update_sdk', { synced: ok, packages, to: target, packageManager: pm });
  if (!ok) {
    log('reticle_update_sdk_failed', {
      hint: `run \`${line}\` by hand, then restart the dev server`,
    });
    say(MSG_SDK_SYNC_FAILED(line));
    return;
  }
  say(MSG_SDK_SYNCED(target));
}

/**
 * Bring this project's agent rules up with the version.
 *
 * The managed block has always been updatable — marker-delimited, idempotent by comparing content —
 * and nothing called it after the first install. `mergeMarkedInstruction` is reachable from
 * `buildPlan` alone, so a project set up on an older release kept that release's instructions
 * forever and every improvement to them reached new projects only.
 *
 * That is backwards: the people who most need better instructions are the ones already installed
 * and not getting value, and this is the moment they are touching the install anyway. Only files
 * that ALREADY carry the block are touched, and only inside the markers.
 */
function refreshProjectRules(cwd: string, version: string): void {
  const refreshed = refreshAgentRules(cwd, {
    read: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null),
    write: (path, content) => {
      writeFileSync(path, content, 'utf8');
    },
  });
  if (0 !== refreshed.updated.length) {
    log('reticle_rules_refreshed', { files: refreshed.updated, to: version });
  }
}

export const OldDaemon = {
  NONE: 'none',
  CURRENT: 'current',
  STOPPED: 'stopped',
  /** Agents use it now, so it was left running, and the person was told how to restart it. */
  IN_USE: 'in-use',
  FAILED: 'failed',
} as const;
export type OldDaemon = (typeof OldDaemon)[keyof typeof OldDaemon];

interface OldDaemonIo {
  status: () => Promise<unknown>;
  /** Runs `reticle stop` with the binary on disk, which the install has just replaced. */
  stop: () => boolean;
  /** Origins saved in `.reticle.json`, so an idle stop warns before dropping unsaved env origins. */
  savedAllowedOrigins?: () => readonly string[] | undefined;
}

/**
 * The daemon of THIS project. Ask and stop the same port: `reticle stop` alone resolves the port from
 * the environment and `.reticle.json`, so a probe of the default port could judge one daemon and stop
 * another, which may be current or in use. With no port, the probe reads the default port and the
 * stop resolves its own.
 */
function oldDaemonIo(port?: number, cwd: string = process.cwd()): OldDaemonIo {
  const stopArgs = [
    process.argv[1] ?? '',
    'stop',
    ...(port === undefined ? [] : [PORT_FLAG, String(port)]),
  ];
  return {
    status: () => fetchStatus(port ?? RETICLE_DEFAULT_PORT),
    stop: () => 0 === spawnSync(process.execPath, stopArgs, { stdio: 'inherit' }).status,
    savedAllowedOrigins: () => readProjectAllowedOrigins(cwd),
  };
}

/**
 * Deal with a daemon that runs an older version than `target`.
 *
 * `reticle update` installed the new CLI and exited for Claude Code to restart it. Run in a
 * terminal, nothing touched the daemon: `reticle doctor` then showed the same PID on the old
 * version with a different wire contract.
 *
 * With no agent connected, the old daemon is stopped, and the next agent call starts the new one in
 * its own mode (a restart from here would always start it headless). With an agent connected, it is
 * left running, so no agent loses its link in the middle of a task, and the person is told the one
 * command that finishes the update. A newer daemon is never taken down.
 */
export async function settleOldDaemon(
  target: string,
  io: OldDaemonIo = oldDaemonIo(),
): Promise<OldDaemon> {
  const status = await io.status();
  if ('object' !== typeof status || null === status) {
    return OldDaemon.NONE;
  }
  const { version: running, mcpPeers } = status as { version?: unknown; mcpPeers?: unknown };
  if ('string' !== typeof running || !isNewerVersion(target, running)) {
    return OldDaemon.CURRENT;
  }
  if (Array.isArray(mcpPeers) && 0 < mcpPeers.length) {
    say(
      `The Reticle daemon still runs ${running}, and agents use it now. When they are done, run \`reticle serve --restart\` to start ${target}.`,
    );
    return OldDaemon.IN_USE;
  }
  const lostOrigins = unsavedOriginsNote(status, io.savedAllowedOrigins?.());
  if (lostOrigins !== undefined) {
    say(lostOrigins);
  }
  if (io.stop()) {
    say(`Stopped the Reticle daemon on ${running}. The next agent call starts ${target}.`);
    return OldDaemon.STOPPED;
  }
  say(
    `Could not stop the daemon on ${running}. Run \`reticle serve --restart\` to start ${target}.`,
  );
  return OldDaemon.FAILED;
}

/** `reticle update` — install the latest server version, sync the app's SDK, and restart. */
export async function handleUpdate(
  cwd: string = process.cwd(),
  /** The bridge port this project's daemon answers on, resolved the way every other command does. */
  port?: number,
): Promise<void> {
  try {
    const manifest = await checkForUpdate(SERVER_VERSION, () => Date.now());
    // Direction, not inequality: the registry being DIFFERENT is not the registry being newer, and
    // the old gate happily installed a downgrade — reported by a user. See updateTarget.
    const target = updateTarget(manifest);
    if (target === undefined) {
      // The CLI being current says nothing about the app. A CLI from the installer or a fresh npx
      // is on the latest release while the app keeps the SDK `init` pinned months ago, and this
      // branch used to return before the sync — so the one command that should fix that pair
      // answered "already on the latest version" and left the old overlay in the page.
      // The same holds for the agent rules: a project on the latest CLI kept the block that its
      // first `init` wrote, because this branch returned before the refresh (#1948).
      say(MSG_CLI_LATEST(SERVER_VERSION));
      refreshProjectRules(cwd, SERVER_VERSION);
      // Pins and the daemon are never fixed by the CLI being current: an agent restart loads its
      // pinned version again, and a daemon keeps its old code until it restarts (#2475).
      for (const line of syncMcpPins(cwd, SERVER_VERSION)) {
        say(line);
      }
      const installed = installedSdkVersion(cwd, readTextFile);
      if (installed === undefined) {
        say(MSG_NO_SDK_HERE);
      }
      // Only UP. A CLI that could not reach the registry also lands here, and an older one must
      // never pin a newer app back to itself.
      else if (isNewerVersion(SERVER_VERSION, installed)) {
        syncProjectSdk(SERVER_VERSION, cwd);
      }
      // The CLI is current, and the daemon can still be the old one (#2475). Last on purpose: the
      // line a person must act on is the one printed at the end.
      await settleOldDaemon(SERVER_VERSION, oldDaemonIo(port, cwd));
      log('reticle_update', {
        ok: false,
        message: 'already on the latest version',
        version: SERVER_VERSION,
      });
      return;
    }
    log('reticle_update', { ok: true, from: SERVER_VERSION, to: target });
    refreshProjectRules(cwd, target);
    // Before the CLI swap, for the reason below: `applyUpdate` never returns, and a pin left at the
    // old version brings the old server back at the next agent start.
    for (const line of syncMcpPins(cwd, target)) {
      say(line);
    }
    // The app's SDK FIRST, then the CLI. `reticle update` used to swap only the CLI, so the command
    // whose job is keeping an install current was itself a way to produce a version-skewed pair —
    // and the skew message told people to run it to fix an outdated SDK, which it could not do.
    //
    // Before the CLI swap because `applyUpdate` never returns (it execs and exits). If this half
    // fails the daemon is still the older one, which is the direction the HELLO check names clearly
    // and a re-run fixes; the reverse would leave a new daemon talking to an old page.
    syncProjectSdk(target, cwd);
    await applyUpdate(target, () => settleOldDaemon(target, oldDaemonIo(port, cwd))); // calls process.exit
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('reticle_update_failed', {
      error: message,
      ...('win32' === process.platform && message.includes('spawn EINVAL')
        ? { hint: `run \`${WINDOWS_MANUAL_UPDATE}\` in PowerShell to update manually` }
        : {}),
    });
    process.exitCode = 1;
  }
}

/** `reticle update --rollback` — restore the previous server version and restart. */
export async function handleRollback(): Promise<void> {
  try {
    await rollback(); // calls process.exit
  } catch (error) {
    log('reticle_rollback_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  }
}
