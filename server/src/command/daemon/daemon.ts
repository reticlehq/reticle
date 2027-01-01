import { nodeOptionsNodeAccepts } from './daemon-argv.js';
import { join } from 'node:path';
import { homedir, uptime } from 'node:os';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  unlinkSync,
  openSync,
  closeSync,
  readdirSync,
  statSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { spawn } from 'node:child_process';
import {
  daemonRegistryFileName,
  DaemonSpawnMethod,
  ReticleEnv,
  type DaemonRegistryEntry,
} from '@reticlehq/core';
import { log } from '@/log.js';
import { uncleanPredecessor } from './lifetime/unclean-predecessor.js';
import { deathCauseFromLog, readLogTail, type DeathCause } from './lifetime/death-cause.js';
import { reportDaemonDiedUnclean } from '@/telemetry/proxy-telemetry.js';
import { MAX_DAEMON_LOG_BYTES, pruneOldDaemonLogs } from './lifetime/log-cap.js';
import { escapeJobViaWmi, type EscapeRequest, type EscapeResult } from './win32-escape.js';
import { captureLookup } from '@/command/cli/ports/port-holder.js';
import { isReticleDaemonCommand } from './daemon-argv.js';

// Re-exported from their owner so callers outside this directory — the proxy log, the rotation
// tests — keep reaching `daemon` rather than `lifetime`, which is a sink. See lifetime/log-cap.ts.
export { MAX_DAEMON_LOG_BYTES, recoverOversizedLog } from './lifetime/log-cap.js';

/** Env override for the whole state directory — see ReticleEnv.STATE_DIR. */
export const STATE_DIR_ENV = ReticleEnv.STATE_DIR;

/**
 * Where the daemon keeps pidfiles, the discovery registry and its logs.
 *
 * `~/.reticle` unless overridden. The override exists because a read-only $HOME is not hypothetical
 * — a sandboxed agent or a locked-down Windows profile cannot write there, and until now that meant
 * the daemon could not start at all. Read per call rather than captured at import, so a test (and a
 * wrapper that sets it late) sees the current value.
 */
export function reticleStateHome(): string {
  const override = process.env[STATE_DIR_ENV];
  if (override !== undefined && override.length > 0) return override;
  return join(homedir(), '.reticle');
}

function pidPath(port: number, home: string = reticleStateHome()): string {
  return join(home, `daemon-${port}.pid`);
}

function registryPath(port: number): string {
  return join(reticleStateHome(), daemonRegistryFileName(port));
}

export function logPath(port: number): string {
  return join(reticleStateHome(), `daemon-${port}.log`);
}

/**
 * Roll the log over if it has grown past the cap. Best-effort: a daemon must still start when the
 * log cannot be rotated, because failing to launch over housekeeping is strictly worse than a large
 * file. The cap itself, the mid-run check and the prune live in lifetime/log-cap.ts.
 */
export function rotateDaemonLog(
  path: string,
  deps: { fileSize(p: string): number; renameFile(from: string, to: string): void },
  max: number = MAX_DAEMON_LOG_BYTES,
): boolean {
  try {
    if (max >= deps.fileSize(path)) return false;
    deps.renameFile(path, `${path}.1`);
    return true;
  } catch {
    return false;
  }
}

export function readPid(port: number, home: string = reticleStateHome()): number | null {
  const path = pidPath(port, home);
  if (!existsSync(path)) return null;
  const n = parseInt(readFileSync(path, 'utf8').trim(), 10);
  return isNaN(n) ? null : n;
}

/**
 * Whether a process with this pid exists. `EPERM` means it exists and this process may not signal
 * it, which a daemon that WMI started can answer on Windows; only `ESRCH` means it is gone. Reading
 * every throw as "dead" reclaimed a live daemon and started a second one on its port.
 */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err instanceof Error && 'code' in err && 'EPERM' === err.code;
  }
}

/** Three-way result of checking whether a PID belongs to a Reticle daemon. */
export type PidIdentity = 'daemon' | 'not-daemon' | 'unknown';

/**
 * Classify whether `pid` is alive and running a Reticle daemon (`_daemon`).
 *
 * A PID recorded inside another PID namespace can collide with an unrelated host process (including
 * root kernel threads that answer `EPERM` to `kill(pid, 0)`). Distinguishing `'not-daemon'` from
 * `'unknown'` prevents treating a missing or failed `ps` lookup (e.g. in slim containers) as a
 * stale pidfile.
 *
 * On Windows (`win32`), command-line inspection is not performed here and live PIDs return
 * `'daemon'` (falling back to `isAlive`).
 */
export function checkReticleDaemonPid(
  pid: number,
  exec: (command: string, args: readonly string[]) => string | null = captureLookup,
  platform: NodeJS.Platform = process.platform,
): PidIdentity {
  if (!isAlive(pid)) {
    return 'not-daemon';
  }
  if ('win32' === platform) {
    return 'daemon';
  }
  const commandLine = exec('ps', ['-o', 'command=', '-p', String(pid)]);
  if (null === commandLine) {
    return 'unknown';
  }
  return isReticleDaemonCommand(commandLine) ? 'daemon' : 'not-daemon';
}

export function writePid(port: number): void {
  mkdirSync(reticleStateHome(), { recursive: true });
  writeFileSync(pidPath(port), String(process.pid), 'utf8');
}

/**
 * Pure decision: may `expectedPid` remove a pidfile owned by `owner` (alive = is that owner running)?
 * Yes when we own it, it's empty, or its daemon is dead — never when a LIVE sibling owns it. This is
 * the orphan-race guard: a losing childB (EADDRINUSE) must not delete the winning childA's live pidfile.
 */
export function shouldRemovePid(
  owner: number | null,
  expectedPid: number,
  alive: boolean,
): boolean {
  return null === owner || owner === expectedPid || !alive;
}

export function removePid(port: number, expectedPid = process.pid): void {
  const path = pidPath(port);
  if (existsSync(path)) {
    const owner = readPid(port);
    if (
      shouldRemovePid(
        owner,
        expectedPid,
        owner !== null && 'not-daemon' !== checkReticleDaemonPid(owner),
      )
    ) {
      unlinkSync(path);
    }
  }
  // The discovery registry entry shares this daemon's lifetime — clean both so a dead daemon never
  // lingers in discovery. Keyed by port, so this is safe from the parent (stop) or the child (shutdown).
  removeDaemonRegistry(port);
}

/**
 * Publish this daemon to the discovery registry so a build-time plugin can find it by projectId. Called
 * from the daemon CHILD on ready (only it knows its cwd/projectId). Best-effort: a write failure must
 * never fail daemon startup — discovery just falls back to the default port.
 */
export function writeDaemonRegistry(
  port: number,
  meta: { pid: number; cwd: string; projectId?: string; startedAt: number },
): void {
  const entry: DaemonRegistryEntry = {
    port,
    pid: meta.pid,
    cwd: meta.cwd,
    startedAt: meta.startedAt,
    ...(meta.projectId !== undefined ? { projectId: meta.projectId } : {}),
  };
  try {
    mkdirSync(reticleStateHome(), { recursive: true });
    writeFileSync(registryPath(port), JSON.stringify(entry), 'utf8');
  } catch {
    // discovery is a convenience — never block startup on it
  }
}

function removeDaemonRegistry(port: number): void {
  const path = registryPath(port);
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch {
    // racing another cleaner — already gone
  }
}

export function isRunning(
  port: number,
  exec: (command: string, args: readonly string[]) => string | null = captureLookup,
): boolean {
  const pid = readPid(port);
  if (null === pid) {
    return false;
  }
  if ('not-daemon' === checkReticleDaemonPid(pid, exec)) {
    removePid(port, pid);
    return false;
  }
  return true;
}

/**
 * Find the port of a live reticle daemon by scanning ~/.reticle/daemon-<port>.pid files — so `reticle open`
 * can "find the port" itself instead of making the user reconcile it. Returns the first live one
 * (lowest port, deterministic), or null when none is running.
 */
export function discoverDaemonPort(): number | null {
  reclaimStaleDaemons(); // sweep crashed daemons' stale pidfiles before scanning for live ones
  let found: number | null = null;
  try {
    for (const file of readdirSync(reticleStateHome())) {
      const m = /^daemon-(\d+)\.pid$/.exec(file);
      if (null === m) continue;
      const port = Number(m[1]);
      if (isRunning(port) && (null === found || port < found)) found = port;
    }
  } catch {
    // no ~/.reticle yet → nothing running
  }
  return found;
}

/**
 * When the machine last booted, in epoch ms. A pidfile written before it names no daemon: every
 * process from before the boot is gone, and its pid may now belong to anything.
 */
function lastBootMs(): number {
  // The clock is read at this I/O boundary, as the other timestamps in this file are.
  return Date.now() - uptime() * 1000;
}

/**
 * Does this pidfile name a daemon that is still running?
 *
 * The pid must be alive AND the file must be newer than the last boot. A pid alone is not enough:
 * the OS reuses pids, and after a reboot a pidfile named an unrelated Bluetooth service on Windows.
 * The port was free, but serve skipped the start because that pid was alive, and the daemon never
 * came up. A file whose age cannot be read is judged by its pid alone, as before.
 */
export function pidFileIsLive(
  path: string,
  pid: number,
  pidAlive: (pid: number) => boolean,
  bootMs: () => number = lastBootMs,
): boolean {
  if (!pidAlive(pid)) {
    return false;
  }
  let writtenMs: number;
  try {
    writtenMs = statSync(path).mtimeMs;
  } catch {
    return true;
  }
  return writtenMs >= bootMs();
}

/**
 * Sweep ~/.reticle for daemon-<port>.pid files whose process is no longer alive and delete them, so a
 * crashed daemon never leaves a stale pidfile that confuses discovery or makes a port look "taken".
 * Returns the ports reclaimed. `home` and `pidAlive` are injectable for testing (default to the real
 * ~/.reticle and the process.kill(pid,0) liveness probe).
 */
export function reclaimStaleDaemons(
  home: string = reticleStateHome(),
  pidAlive: (pid: number) => boolean = isAlive,
  bootMs: () => number = lastBootMs,
): number[] {
  const reclaimed: number[] = [];
  let files: string[];
  try {
    files = readdirSync(home);
  } catch {
    return reclaimed; // no ~/.reticle yet → nothing to reclaim
  }
  for (const file of files) {
    const match = /^daemon-(\d+)\.pid$/.exec(file);
    if (null === match) continue;
    const path = join(home, file);
    let pid: number | null = null;
    try {
      pid = parseInt(readFileSync(path, 'utf8').trim(), 10);
      if (isNaN(pid)) pid = null;
    } catch {
      pid = null; // unreadable pidfile counts as stale
    }
    if (null === pid || !pidFileIsLive(path, pid, pidAlive, bootMs)) {
      try {
        unlinkSync(path);
        removeDaemonRegistry(Number(match[1])); // drop the sidecar discovery entry too
        reclaimed.push(Number(match[1]));
      } catch {
        // racing another reclaimer — fine, it's already gone
      }
    }
  }
  return reclaimed;
}

/** The minimal shape of a spawned child that spawnDaemon uses. */
export interface SpawnedChild {
  readonly pid?: number | undefined;
  on(event: string, handler: (...args: unknown[]) => void): unknown;
  unref(): void;
}

/** Injectable deps for spawnDaemon — the testability seam. Defaults to the real implementations. */
export interface SpawnDaemonDeps {
  readonly home: string;
  openFile(path: string, flags: string): number;
  closeFile(fd: number): void;
  /** Size in bytes, or 0 when the file does not exist yet. */
  fileSize(path: string): number;
  renameFile(from: string, to: string): void;
  spawnChild(
    command: string,
    args: readonly string[],
    options: {
      detached: boolean;
      stdio: readonly ('ignore' | number)[];
      env?: Record<string, string | undefined>;
    },
  ): SpawnedChild;
  pidAlive(pid: number): boolean;
  /** When the machine last booted, epoch ms. Optional: the default reads `os.uptime()`. */
  readonly bootTimeMs?: () => number;
  /** `process.platform`. Optional so a test that does not care runs the detached start. */
  readonly platform?: string;
  /** Windows only: start the daemon outside the Job Object of this process. See win32-escape.ts. */
  readonly escapeJob?: (request: EscapeRequest) => EscapeResult;
  /**
   * A predecessor died without a clean stop; `ageMs` is how long it had run, and `cause` is what its
   * own log says about how it ended. Optional so a test that does not care reports nothing. The
   * default sends `daemon_died_unclean`.
   */
  onUncleanDeath?(ageMs: number, cause?: DeathCause): void;
}

function defaultSpawnDaemonDeps(): SpawnDaemonDeps {
  return {
    home: reticleStateHome(),
    openFile: openSync,
    closeFile: closeSync,
    fileSize: (path) => (existsSync(path) ? statSync(path).size : 0),
    renameFile: renameSync,
    spawnChild: (command, args, options) =>
      spawn(command, [...args], {
        detached: options.detached,
        stdio: [...options.stdio],
        ...(options.env === undefined ? {} : { env: options.env }),
      }),
    pidAlive: (pid) => 'not-daemon' !== checkReticleDaemonPid(pid),
    platform: process.platform,
    escapeJob: escapeJobViaWmi,
    onUncleanDeath: (ageMs, cause) => void reportDaemonDiedUnclean(ageMs, cause),
  };
}

/**
 * Report a dead predecessor, aged from its pidfile: the parent writes that file at spawn time.
 * Read before the unlink, because after it nothing is left to age. A report must never stop a start.
 */
function reportUncleanAge(pidFilePath: string, logFilePath: string, deps: SpawnDaemonDeps): void {
  try {
    // The clock is read at this I/O boundary, the same as the log timestamps in this file.
    const now = Date.now();
    const startedMs = statSync(pidFilePath).mtimeMs;
    // Read before `rotateDaemonLog`, which renames the file this daemon wrote.
    const tail = readLogTail(logFilePath);
    const cause = tail === undefined ? undefined : deathCauseFromLog(tail, startedMs, now);
    deps.onUncleanDeath?.(Math.max(0, now - startedMs), cause);
  } catch {
    // An unreadable pidfile has no age to report.
  }
}

const WINDOWS = 'win32';

/** The WMI start must never stop a daemon start: a throw reads as "nothing launched". */
function tryEscapeJob(
  escape: (request: EscapeRequest) => EscapeResult,
  request: EscapeRequest,
): EscapeResult {
  try {
    return escape(request);
  } catch {
    return { launched: false };
  }
}

function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // racing another reclaimer — fine
  }
}

/**
 * The environment of the daemon: the caller's, with NODE_OPTIONS cut to the flags that this Node
 * allows there. With a refused flag Node does not start the daemon at all. Each flag that is cut
 * is logged, so a person who set it can see where it went.
 */
function daemonEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const options = nodeOptionsNodeAccepts(env['NODE_OPTIONS'], process.allowedNodeEnvironmentFlags);
  if (0 === options.dropped.length) {
    return env;
  }
  log('reticle_daemon_node_options_dropped', {
    dropped: options.dropped,
    why: 'this Node does not allow these flags in NODE_OPTIONS, and would not start the daemon',
  });
  return { ...env, NODE_OPTIONS: options.value };
}

/**
 * Spawn the reticle daemon as a detached background process, redirecting output to the log file.
 * Writes the PID file from the parent before returning so callers can call isRunning
 * immediately without a race window.
 *
 * `deps` is injectable for testing (default: real fs/spawn against ~/.reticle). The same seam
 * pattern as reclaimStaleDaemons(home, pidAlive).
 */
export function spawnDaemon(
  nodeExec: string,
  scriptPath: string,
  args: string[],
  port: number,
  deps: SpawnDaemonDeps = defaultSpawnDaemonDeps(),
): boolean {
  try {
    mkdirSync(deps.home, { recursive: true });
  } catch (err) {
    // The log-file open below has always been guarded; this was not, so the ONE failure a sandboxed
    // agent actually hits — a read-only $HOME — escaped as a raw EACCES naming nothing. Refuse
    // loudly, and name the way out.
    log('reticle_daemon_state_unwritable', {
      home: deps.home,
      error: err instanceof Error ? err.message : String(err),
      fix: `Reticle could not create its state directory. Set ${STATE_DIR_ENV} to a writable path and retry.`,
    });
    return false;
  }
  const pidFilePath = join(deps.home, `daemon-${port}.pid`);
  const logFilePath = join(deps.home, `daemon-${port}.log`);
  // O_EXCL spawn-lock: only the FIRST racer to create the pidfile spawns. A concurrent second gets
  // EEXIST — if a LIVE daemon owns the port it skips (no duplicate detached daemon, no clobbered pid);
  // a stale pidfile from a crashed daemon is reclaimed. Returns false when it did not spawn.
  /** Set when this start reclaimed a pidfile whose owner is gone — see unclean-predecessor.ts. */
  let orphanPid: number | null = null;
  let lockFd: number;
  try {
    lockFd = deps.openFile(pidFilePath, 'wx');
  } catch {
    const existing = readPid(port, deps.home);
    if (
      existing !== null &&
      pidFileIsLive(pidFilePath, existing, (pid) => deps.pidAlive(pid), deps.bootTimeMs)
    ) {
      return false;
    }
    // This branch IS the crash detection — its own comment has always said so ("a stale pidfile from
    // a crashed daemon is reclaimed"), it just never said it out loud. Captured before the unlink,
    // because after it there is no trace left that the previous daemon died at all.
    orphanPid = uncleanPredecessor(existing, false, process.pid);
    if (null !== orphanPid) {
      reportUncleanAge(pidFilePath, logFilePath, deps);
    }
    try {
      unlinkSync(pidFilePath);
      lockFd = deps.openFile(pidFilePath, 'wx');
    } catch {
      return false; // lost a concurrent reclaim race
    }
  }
  // Roll the log BEFORE opening the append handle, or the daemon writes into the renamed file
  // through an fd that no longer matches any name anyone can find.
  rotateDaemonLog(logFilePath, deps);
  // Every OTHER port's leftovers, while we are already here and holding the directory. The clock is
  // read at this I/O boundary rather than injected, same as the timestamp written below.
  pruneOldDaemonLogs(deps.home, Date.now());
  let logFd: number;
  try {
    logFd = deps.openFile(logFilePath, 'a');
  } catch {
    // Log path unwritable (permissions, disk full). Clean up the lock so we don't leave a ghost.
    deps.closeFile(lockFd);
    try {
      unlinkSync(pidFilePath);
    } catch {
      // racing another reclaimer — fine
    }
    return false;
  }
  // Into the daemon log itself, not the parent's stdout: `doctor` points the reader at this file, and
  // a death recorded anywhere else is a death they will not find. Written through the fd the child is
  // about to inherit, so it lands immediately before that child's first line — exactly where a reader
  // comparing two `mcp_daemon_started` entries is already looking.
  if (null !== orphanPid) {
    try {
      writeSync(
        logFd,
        `${JSON.stringify({
          // Same convention as log(): the clock is read at the I/O boundary, not injected.
          t: new Date().toISOString(),
          event: 'reticle_daemon_previous_died_unclean',
          port,
          pid: orphanPid,
        })}\n`,
      );
    } catch {
      // A log we cannot write is not a reason to refuse to start the daemon.
    }
  }
  const base = daemonEnv(process.env);
  let method: DaemonSpawnMethod = DaemonSpawnMethod.DETACHED;
  if (WINDOWS === deps.platform && deps.escapeJob !== undefined) {
    const escaped = tryEscapeJob(deps.escapeJob, {
      command: nodeExec,
      args: [scriptPath, ...args],
      cwd: process.cwd(),
      env: { ...base, [ReticleEnv.SPAWN_METHOD]: DaemonSpawnMethod.WMI },
      logPath: logFilePath,
      specPath: join(deps.home, `daemon-${port}.spawn.json`),
    });
    if (escaped.launched) {
      deps.closeFile(logFd);
      // No pid in time: release the lock, so the pidfile never names a process that is not ours.
      if (escaped.pid === undefined) {
        deps.closeFile(lockFd);
        removeQuietly(pidFilePath);
        return true;
      }
      writeFileSync(lockFd, String(escaped.pid), 'utf8');
      deps.closeFile(lockFd);
      return true;
    }
    method = DaemonSpawnMethod.WMI_FALLBACK;
  }
  let child: SpawnedChild;
  try {
    child = deps.spawnChild(nodeExec, [scriptPath, ...args], {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: { ...base, [ReticleEnv.SPAWN_METHOD]: method },
    });
  } catch {
    // spawn can throw synchronously on some platforms (e.g. ENOMEM, invalid args).
    deps.closeFile(logFd);
    deps.closeFile(lockFd);
    try {
      unlinkSync(pidFilePath);
    } catch {
      // racing another reclaimer — fine
    }
    return false;
  }
  // The parent's copy of logFd is no longer needed — spawn duplicated it into the child.
  deps.closeFile(logFd);
  // Suppress the async ENOENT/EACCES that fires when the executable is missing or unexecutable.
  // The failure is already detected synchronously via `child.pid === undefined`; without this
  // handler the error propagates as an uncaught exception and crashes the parent process.
  child.on('error', () => undefined);
  if (child.pid === undefined) {
    // Spawn failed silently (resource exhaustion, invalid executable on some platforms). The pidfile
    // is empty — clean it up so discovery doesn't see a ghost, and report failure honestly.
    deps.closeFile(lockFd);
    try {
      unlinkSync(pidFilePath);
    } catch {
      // racing another reclaimer — fine
    }
    return false;
  }
  writeFileSync(lockFd, String(child.pid), 'utf8');
  deps.closeFile(lockFd);
  child.unref();
  return true;
}
