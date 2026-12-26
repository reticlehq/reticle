/**
 * Starting, stopping and restarting the daemon — the three commands that decide whether a `reticle`
 * process exists, and the waiting each of them has to do to answer honestly.
 *
 * Lifted out of `cli.ts` for the reason `cli-launch.ts` was before it: that file sat at exactly the
 * thousand-line cap, so the next line added to it — to any command, related or not — failed the
 * build. This is the largest group in it that is one idea rather than several.
 *
 * The idea is: a lifecycle command must report what is actually the case, and the only way to know
 * that is to wait and look. `serve` waits for the daemon to ANSWER before claiming it started,
 * because the child binds asynchronously and a parent that reports the spawn reports a guess.
 * `stop` waits for the process to be gone and escalates when it is not, because a daemon that
 * ignores SIGTERM is the one situation `stop` exists for. `restart` reports its two halves
 * separately, because "killed nothing" and "killed it but could not start a new one" leave the user
 * in different places and one exit code cannot say which.
 */

import { log } from '@/log.js';
import { RETICLE_VERIFY_DEFAULT_PORT } from '@/index.js';
import { strandedClientsNote, verifyEndpointMismatch } from '@/status-payload.js';
import {
  DAEMON_BIND_TIMEOUT_MS,
  probeDaemon,
  spawnedDaemonAlive,
  waitForDaemonBind,
} from '@/surface/mcp/mcp-proxy.js';
import { stateDirProblem } from '@/command/daemon/state-dir.js';
import {
  readPid,
  isAlive,
  removePid,
  spawnDaemon,
  logPath,
  reticleStateHome,
} from '@/command/daemon/daemon.js';
import { readDaemonStartupCause } from '@/command/daemon/lifetime/startup-failure.js';
import { PortPresence, probePresence } from '@/command/daemon/binding/port-presence.js';
import { describePortState } from '@/command/daemon/port-state.js';
import { daemonSpawnArgs } from '@/command/cli/daemon-start-options.js';
import { fetchStatus } from '@/command/daemon/binding/daemon-status-probe.js';
import { alternateLoopbackHost, resolveProbeHost } from '@/command/daemon/binding/probe-host.js';
import { isReticleDaemonCommand } from '@/command/daemon/daemon-argv.js';
import { captureLookup } from '@/command/cli/ports/port-holder.js';
import { requestShutdown, runKill } from '@/command/cli/cli-kill.js';
import { RETICLE_DEFAULT_PORT, ReticleEnv } from '@reticlehq/core';
import { diagnoseBindTimeout } from './bind-timeout-diagnosis.js';

export function handleServe(parsed: {
  port: number;
  driveUrl?: string;
  headless: boolean;
  http: boolean;
  httpPort?: number;
  httpToken?: string;
}): void {
  void serveWithHonestExit(parsed);
}

/**
 * Report the BIND, not the spawn.
 *
 * `serve` used to log `reticle_daemon_spawned` and exit 0 unconditionally, while the child died at
 * `reticle_daemon_start_failed` with an EADDRINUSE nothing joined back to the parent. Three surfaces
 * then disagreed about what was true and none of them named the port.
 *
 * Two changes, both about saying what is actually the case: refuse up front when the port is held by
 * something that is not a Reticle daemon (a spawn there cannot succeed), and after spawning, wait
 * for the daemon to actually answer before claiming it started.
 */
async function serveWithHonestExit(parsed: {
  port: number;
  driveUrl?: string;
  headless: boolean;
  http: boolean;
  httpPort?: number;
  httpToken?: string;
}): Promise<void> {
  const presence = await probePresence(parsed.port, {
    tcpOpen: probeDaemon,
    status: fetchStatus,
  });
  if (presence === PortPresence.DAEMON) {
    // A daemon that is already up was started with ITS flags, not these — `serve` only attaches.
    // Exiting 0 here regardless is how `--http-port` came to be accepted and ignored (#687): the
    // running daemon kept serving whatever it was started with, and the flag vanished without a
    // word. Ask the daemon which verify port it actually serves and refuse when it is not the one
    // requested — a flag that cannot be honoured must say so, not report success.
    if (parsed.http) {
      const mismatch = verifyEndpointMismatch(
        await fetchStatus(parsed.port),
        parsed.httpPort ?? RETICLE_VERIFY_DEFAULT_PORT,
      );
      if (mismatch !== undefined) {
        log('reticle_daemon_start_refused', { port: parsed.port, reason: mismatch });
        process.stderr.write(`${mismatch}\n`);
        process.exit(1);
        return;
      }
    }
    if (undefined !== parsed.driveUrl) {
      // `drive` deliberately does not accept --port: use its existing RETICLE_PORT input.
      // Quote the URL so copying the suggestion preserves its query string.
      const safeUrlArg = `'${parsed.driveUrl.replace(/'/g, String.raw`'\''`)}'`;
      const driveCommand = `reticle drive ${safeUrlArg}`;
      const runnableCommand =
        RETICLE_DEFAULT_PORT === parsed.port
          ? driveCommand
          : `RETICLE_PORT=${String(parsed.port)} ${driveCommand}`;
      const reason =
        'a Reticle daemon is already running. `serve --drive` cannot open a tab in it. ' +
        `Use \`${runnableCommand}\` instead.`;
      log('reticle_daemon_start_refused', { port: parsed.port, reason });
      process.stderr.write(`${reason}\n`);
      process.exit(1);
      return;
    }
    log('reticle_daemon_already_running', { port: parsed.port });
    return;
  }
  if (presence === PortPresence.FOREIGN) {
    log('reticle_daemon_start_refused', {
      port: parsed.port,
      presence,
      reason: describePortState(presence, parsed.port),
    });
    process.stderr.write(`${describePortState(presence, parsed.port)}\n`);
    process.exit(1);
    return;
  }
  const scriptPath = process.argv[1];
  if (scriptPath === undefined) {
    log('reticle_serve_no_script', {});
    process.exit(1);
    return;
  }
  const daemonArgs = daemonSpawnArgs(parsed);
  const startupStartedAt = Date.now();
  spawnDaemon(process.execPath, scriptPath, daemonArgs, parsed.port);
  // The child binds asynchronously and, when it cannot, exits 1 long after this process would have
  // reported success. Wait for it to ANSWER — `/status` responding is the only evidence a daemon
  // exists that does not come from the pid file the child may never have earned. The wait tracks
  // the child (#1541): a live child keeps it waiting up to the bind ceiling, because a slow
  // Windows start — a `--drive` Chromium launch runs before the bind — is still a start; a dead
  // child ends it at once, because a dead child will never bind. The probe reads the pid file
  // on every check and treats an unknown pid as still starting, because the Windows spawn
  // path can remove the pid file when it gets no pid in time.
  const bound = await waitForDaemonBind(parsed.port, {
    childAlive: () => spawnedDaemonAlive(parsed.port),
  });
  if (!bound) {
    // The ceiling passed and the child is still alive: it may yet bind, and it stays running
    // either way. Name it, so a script that trusts this exit code does not tear down or retry
    // into a port conflict against a daemon it cannot see (#1541).
    const childPid = readPid(parsed.port);
    if (childPid !== null && isAlive(childPid)) {
      const probeHost = resolveProbeHost();
      const alternateFamilyHost = alternateLoopbackHost(probeHost);
      const alternateFamilyAnswered =
        alternateFamilyHost !== undefined &&
        (await fetchStatus(parsed.port, alternateFamilyHost)) !== undefined;
      const pidCommandLine = captureLookup('ps', ['-o', 'command=', '-p', String(childPid)]);
      const pidIsReticleDaemon =
        null === pidCommandLine ? undefined : isReticleDaemonCommand(pidCommandLine);
      const settled = await probePresence(parsed.port, {
        tcpOpen: probeDaemon,
        status: fetchStatus,
      });
      const configuredHost = process.env[ReticleEnv.HOST]?.trim();
      const timeoutDiagnosis = diagnoseBindTimeout({
        port: parsed.port,
        pid: childPid,
        probeHost,
        ...(configuredHost === undefined || 0 === configuredHost.length ? {} : { configuredHost }),
        ...(alternateFamilyHost === undefined ? {} : { alternateFamilyHost }),
        alternateFamilyAnswered,
        ...(null === pidCommandLine ? {} : { pidCommandLine }),
        ...(pidIsReticleDaemon === undefined ? {} : { pidIsReticleDaemon }),
        presence: settled,
        portState: describePortState(settled, parsed.port),
      });
      if (timeoutDiagnosis !== undefined) {
        log('reticle_daemon_start_failed_parent', {
          port: parsed.port,
          pid: childPid,
          stillStarting: false,
          reason: timeoutDiagnosis,
          log: logPath(parsed.port),
        });
        process.stderr.write(
          `the daemon did not come up on :${String(parsed.port)} — ${timeoutDiagnosis}\n` +
            `see ${logPath(parsed.port)}\n`,
        );
      } else {
        log('reticle_daemon_start_failed_parent', {
          port: parsed.port,
          pid: childPid,
          stillStarting: true,
          reason: `the daemon is still starting after ${String(DAEMON_BIND_TIMEOUT_MS)}ms`,
          log: logPath(parsed.port),
        });
        process.stderr.write(
          `the daemon is still starting on :${String(parsed.port)} (pid ${String(childPid)}) — ` +
            `it did not bind within ${String(Math.round(DAEMON_BIND_TIMEOUT_MS / 1000))}s.\n` +
            `it is still running: run \`reticle status\` to check it, or \`reticle stop\` to stop it.\n` +
            `see ${logPath(parsed.port)}\n`,
        );
      }
      process.exit(1);
      return;
    }
    const settled = await probePresence(parsed.port, { tcpOpen: probeDaemon, status: fetchStatus });
    const startupCause = readDaemonStartupCause(logPath(parsed.port), startupStartedAt);
    log('reticle_daemon_start_failed_parent', {
      port: parsed.port,
      presence: settled,
      reason: describePortState(settled, parsed.port),
      log: logPath(parsed.port),
      stateDir: stateDirProblem(reticleStateHome()) === undefined ? 'writable' : 'unwritable',
      ...(startupCause === undefined ? {} : { cause: startupCause }),
    });
    // Name the CAUSE when we can see it. An unwritable state directory is a first-run failure mode
    // (locked-down home, read-only container mount, managed profile) that produced only "nothing is
    // listening" — the symptom restated — and then pointed at a log INSIDE that directory, which
    // cannot exist. Reproduced with `chmod 555 ~/.reticle`.
    const dirProblem = stateDirProblem(reticleStateHome());
    process.stderr.write(
      dirProblem === undefined
        ? startupCause === undefined
          ? `the daemon did not come up on :${String(parsed.port)} — ${describePortState(settled, parsed.port)}\n` +
            `see ${logPath(parsed.port)}\n`
          : `the daemon did not come up on :${String(parsed.port)}.\n${startupCause}\n` +
            `see ${logPath(parsed.port)}\n`
        : `the daemon did not come up on :${String(parsed.port)}.\n${dirProblem}\n`,
    );
    process.exit(1);
    return;
  }
  log('reticle_daemon_spawned', { port: parsed.port, ...(parsed.http ? { http: true } : {}) });
}

/** How long a daemon gets to shut down on its own before `stop` stops asking politely. */
const GRACEFUL_STOP_MS = 5000;
/** How long after SIGKILL before we accept the process is not ours to kill and say so. */
const FORCED_STOP_MS = 2000;

export function handleStop(port: number, quiet: boolean): void {
  const pid = readPid(port);
  if (null === pid || !isAlive(pid)) {
    removePid(port);
    // No pid on record is not "not running": a daemon whose pid file vanished still answers its
    // port, and `kill` finds the listener and confirms it is Reticle's before signalling it.
    void fetchStatus(port).then(async (status) => {
      if (status !== undefined) {
        if (!(await runKill(port, false))) {
          process.exit(1);
        }
        return;
      }
      if (!quiet) {
        log('reticle_daemon_not_running', { port });
      }
    });
    return;
  }
  // Ask the daemon first, on every OS: on Windows a signal ends it at once, with no shutdown path
  // and no stop event. The signal is the fallback for an older daemon or a refused request.
  void requestShutdown(port).then((asked) => {
    if (!asked) {
      process.kill(pid, 'SIGTERM');
    }
    waitForStop(port, pid, quiet);
  });
}

/** Poll until `pid` is gone: SIGKILL after the graceful window, give up after the forced one. */
function waitForStop(port: number, pid: number, quiet: boolean): void {
  const started = Date.now();
  let escalated = false;
  const poll = setInterval(() => {
    if (!isAlive(pid)) {
      clearInterval(poll);
      removePid(port);
      if (!quiet) {
        log('reticle_daemon_stopped', { port, pid, ...(escalated ? { escalated } : {}) });
      }
      return;
    }
    const waited = Date.now() - started;
    // A daemon that ignores SIGTERM is WEDGED — which is the one situation `stop` exists for. Giving
    // up here left the port held, the pid file stale, and a human running `kill -9` by hand at the
    // first two minutes of setup. Escalate instead: graceful first, then unconditional.
    if (!escalated && waited > GRACEFUL_STOP_MS) {
      escalated = true;
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone between the liveness check and here — the next tick reports it stopped.
      }
      return;
    }
    if (waited > GRACEFUL_STOP_MS + FORCED_STOP_MS) {
      clearInterval(poll);
      // Surviving SIGKILL means the pid is not ours to kill (permissions) or is an unkillable
      // zombie. Neither is retryable, and both need the pid named so a human can act on it.
      if (!quiet) {
        log('reticle_daemon_stop_timeout', { port, pid, escalated });
      }
      process.exit(1);
    }
  }, 100);
}

/**
 * `reticle serve --restart` — free the port, then put a daemon back on it and prove it bound.
 *
 * The two halves are reported separately on purpose. A restart that killed the old daemon and then
 * could not start a new one leaves the user in a different place from one that could not kill
 * anything at all, and a single `ok: false` cannot tell them which happened.
 */
export async function handleRestart(port: number, force: boolean): Promise<void> {
  const stranded = strandedClientsNote(await fetchStatus(port));
  if (stranded !== undefined) {
    process.stderr.write(`${stranded}\n`);
  }
  const freed = await runKill(port, force);
  if (!freed) {
    log('reticle_restart_aborted', {
      port,
      reason: 'the port was not freed, so nothing was started — the old holder is still there',
    });
    process.exit(1);
    return;
  }
  // Reuses `serve`'s path, which waits for the daemon to ANSWER before claiming it started and exits
  // non-zero when it does not. A restart that reports success for a daemon that never bound is the
  // same lie `serve` already stopped telling.
  await serveWithHonestExit({ port, headless: true, http: false });
}
