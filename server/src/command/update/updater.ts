import { execFile } from 'node:child_process';
import { NodePlatform } from '@/machine/platform.js';
import { PLUGIN_SERVER_DIR } from '@/telemetry/agent-client.js';
import { existsSync } from 'node:fs';
import { platform } from 'node:os';
import { dirname, join } from 'node:path';
import { loadManifest, saveManifest } from './update-checker.js';
import { RETICLE_NPM_PACKAGE, SERVER_VERSION } from '@/command/version/identity/server-version.js';
import { log } from '@/log.js';
import { windowsShellArg } from '@reticlehq/init';
import { TelemetryEventKind } from '@reticlehq/core/telemetry';
import { getTelemetry } from '@/telemetry/telemetry.js';
import { wasNudged } from './nudge-credit.js';

import { VersionChangeDirection, noteRunningVersion } from './version-seen.js';
import { INSTALL_STATE_DIR } from '@/telemetry/install-source.js';

/**
 * Report a completed version move. Never throws — an install that worked must still be reported done.
 *
 * Exported so the emit path can be exercised directly: `applyUpdate`/`rollback` both run a real npm
 * install and then `process.exit`, so there is no way to reach this through them in a test without
 * mocking the package manager and the process itself.
 */
export async function reportVersionChange(
  from: string,
  to: string,
  direction: VersionChangeDirection,
): Promise<void> {
  try {
    const nudged = wasNudged(to);
    await getTelemetry().emit(TelemetryEventKind.VERSION_CHANGED, {
      // Only when true: an absent flag reads as "we do not know", which is honest for a machine that
      // updated from a shell script or a package bump with no agent involved at all.
      versionChange: { from, to, direction, ...(nudged ? { nudged } : {}) },
    });
    // Record the new version now, so the next start does not report this move a second time.
    noteRunningVersion(to, INSTALL_STATE_DIR);
  } catch {
    /* best-effort, like every other send */
  }
}

const NPM_TIMEOUT_MS = 120_000;

/** How this reticle process was launched — determines which npm strategy to use for updates. */
const ExecutionKind = {
  /** Launched via `npx @reticlehq/server` — npm re-resolves the package on restart. */
  NPX: 'npx',
  /** Installed globally via `npm install -g`. */
  GLOBAL: 'global',
  /** Installed as a local project dependency. */
  LOCAL: 'local',
} as const;
type ExecutionKind = (typeof ExecutionKind)[keyof typeof ExecutionKind];

/**
 * Infer how reticle was launched from process.argv[1].
 *
 * npm's npx cache stores packages under a path containing `_npx`, which is the
 * most reliable cross-platform signal. Local installs always live inside a
 * `node_modules` directory. Everything else is treated as a global install.
 */
function detectExecutionKind(): ExecutionKind {
  return classifyExecutionKind(process.argv[1] ?? '');
}

/**
 * Classify a launch from the entry script path. Pure so it's testable. Global installs ALSO live under
 * a `node_modules`, but under the npm global prefix — a `lib/node_modules` (unix: /usr/local, Homebrew,
 * nvm) or AppData\npm (Windows). Match those FIRST, otherwise a global install is misread as local and
 * `apply_update` npm-installs into the user's own project (polluting their package.json).
 */
export function classifyExecutionKind(script: string): ExecutionKind {
  if (script.includes('/_npx/') || script.includes('\\_npx\\')) return ExecutionKind.NPX;
  // The Claude Code plugin's copy sits in a `node_modules`, but it is not the project's. It is pinned
  // to the plugin version, so treat it as npx: a restart picks the version, and nothing is installed.
  if (script.includes(`/${PLUGIN_SERVER_DIR}/`) || script.includes(`\\${PLUGIN_SERVER_DIR}\\`)) {
    return ExecutionKind.NPX;
  }
  const globalSignals = [
    '/lib/node_modules/',
    '\\npm\\node_modules\\',
    '/.nvm/',
    '/homebrew/',
    '/usr/local/',
    '/usr/lib/',
  ];
  if (globalSignals.some((s) => script.includes(s))) return ExecutionKind.GLOBAL;
  if (script.includes('/node_modules/') || script.includes('\\node_modules\\')) {
    return ExecutionKind.LOCAL;
  }
  return ExecutionKind.GLOBAL;
}

/** Walk up from cwd until a directory containing package.json is found. */
function findLocalProjectRoot(): string | null {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null; // reached filesystem root
    dir = parent;
  }
}

interface RunNpmOptions {
  cwd?: string;
}

/**
 * Spawn npm, through a shell on Windows because `npm.cmd` cannot be spawned without one.
 *
 * Since the CVE-2024-27980 fix -- in every supported Node -- spawning a `.cmd` with no shell throws
 * EINVAL. This repo has already paid for that lesson once, at `init/src/node-io.ts`: `reticle setup
 * mcp` probed for the Claude CLI with a bare `execFileSync`, the probe threw, and the installer
 * told the user their machine had no Claude Code on it. The same shape sat here, in the SELF-UPDATE
 * path -- the channel every other fix reaches a user through, and the one place a silent failure
 * strands somebody on an old version indefinitely.
 *
 * Arguments are quoted with init's own rule rather than a second copy of it. They are internal
 * today (`install`, `-g`, and a package spec whose version comes from the registry), but a shell
 * turns "internal" into "whatever the registry said", and the quoting is one import.
 */
export function npmSpawn(
  args: string[],
  /**
   * Injected so the Windows branch is testable on every platform.
   *
   * The bug this fixes could only be OBSERVED on Windows, and a check that can only fail on a
   * machine nobody here runs is a check that fails in CI at the earliest and in the field at the
   * latest. The rule is a pure function of the platform string, so it is one.
   */
  on: string = platform(),
): { file: string; argv: string[]; shell: boolean } {
  const bin = NodePlatform.WINDOWS === on ? 'npm.cmd' : 'npm';
  if (NodePlatform.WINDOWS !== on) return { file: bin, argv: args, shell: false };
  return { file: [bin, ...args.map(windowsShellArg)].join(' '), argv: [], shell: true };
}

function runNpm(args: string[], opts: RunNpmOptions = {}): Promise<void> {
  const spawn = npmSpawn(args);
  return new Promise((resolve, reject) => {
    execFile(
      spawn.file,
      spawn.argv,
      {
        timeout: NPM_TIMEOUT_MS,
        ...(spawn.shell ? { shell: true } : {}),
        ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      },
      (err, _stdout, stderr) => {
        if (err !== null) {
          reject(
            new Error(`npm ${args.join(' ')} failed: ${stderr !== '' ? stderr : err.message}`),
          );
        } else {
          resolve();
        }
      },
    );
  });
}

interface NpmInstall {
  args: string[];
  cwd?: string;
}

/**
 * The npm argv (and optional cwd) that installs `version` for the given launch kind, or null for
 * npx (which re-resolves the package on the next restart — no install needed). Installs
 * `@reticlehq/server` — the package that actually carries the `reticle` bin — never
 * `@reticlehq/core`, which is schema-only and has no executable.
 */
export function installArgs(
  version: string,
  kind: ExecutionKind,
  localRoot: string | null,
): NpmInstall | null {
  if (kind === ExecutionKind.NPX) return null;
  const pkg = `${RETICLE_NPM_PACKAGE}@${version}`;
  if (kind === ExecutionKind.LOCAL && localRoot !== null) {
    return { args: ['install', pkg], cwd: localRoot };
  }
  return { args: ['install', '-g', pkg] };
}

async function installVersion(version: string, kind: ExecutionKind): Promise<void> {
  const localRoot = kind === ExecutionKind.LOCAL ? findLocalProjectRoot() : null;
  const plan = installArgs(version, kind, localRoot);
  if (null === plan) {
    // npx re-resolves the package from npm on the next Claude Code restart — no npm
    // install needed. The restart itself is what triggers the update.
    log('reticle_update_npx_strategy', {
      note: 'Running via npx — exiting so Claude Code restarts and npx fetches the new version',
    });
    return;
  }
  if (kind === ExecutionKind.LOCAL && null === localRoot) {
    // Could not find a project root — fell back to a global install as a safe default.
    log('reticle_update_local_no_root', { fallback: 'global' });
  }
  await runNpm(plan.args, plan.cwd !== undefined ? { cwd: plan.cwd } : {});
}

/**
 * Install targetVersion using the appropriate strategy for the detected execution kind,
 * then exit so Claude Code restarts with the new binary. Saves the current version
 * first so rollback can restore it.
 */
export async function applyUpdate(
  targetVersion: string,
  /** Runs after the install and before the exit: the CLI settles an older daemon here. */
  afterInstall: () => Promise<unknown> = () => Promise.resolve(),
): Promise<void> {
  const manifest = loadManifest();
  if (manifest !== null) {
    saveManifest({ ...manifest, previousVersion: manifest.currentVersion });
  }

  const kind = detectExecutionKind();
  log('reticle_update_applying', { version: targetVersion, executionKind: kind });
  await installVersion(targetVersion, kind);
  log('reticle_update_applied', { version: targetVersion, executionKind: kind });
  // Under npx nothing was installed: the next start fetches the new version, so a restart now would
  // start the old one again.
  if (kind !== ExecutionKind.NPX) {
    await afterInstall();
  }
  // Emitted AFTER the install succeeded, so the metric counts versions that actually landed rather
  // than attempts. Awaited, unlike every other send in the product: `process.exit(0)` on the next
  // line would kill an in-flight fire-and-forget POST, and this event is rare enough that the wait
  // costs nothing. A failed send still cannot block the exit — `emit` swallows its own errors.
  await reportVersionChange(SERVER_VERSION, targetVersion, VersionChangeDirection.UPDATE);
  process.exit(0);
}

/**
 * Reinstall the previousVersion saved in the update manifest using the appropriate
 * strategy, then exit so Claude Code restarts with the restored binary.
 */
export async function rollback(): Promise<void> {
  const manifest = loadManifest();
  if (null === manifest || manifest.previousVersion === undefined) {
    throw new Error('No previous version available for rollback');
  }
  const prev = manifest.previousVersion;
  const kind = detectExecutionKind();
  // Under npx there is nothing to reinstall: the next start re-resolves the package. Say how to pin
  // the old version and stop, rather than logging and reporting a rollback that never landed.
  if (kind === ExecutionKind.NPX) {
    log('reticle_rollback_npx_strategy', {
      version: prev,
      note: 'Running via npx — update your .mcp.json args to pin the version you want to restore',
    });
    return;
  }
  log('reticle_rollback_applying', { version: prev, executionKind: kind });
  await installVersion(prev, kind);
  log('reticle_rollback_applied', { version: prev, executionKind: kind });
  // A rollback is a release-quality alarm — someone shipped something that broke a real user badly
  // enough for them to go backwards. Worth knowing about within the hour, not at the next retro.
  await reportVersionChange(SERVER_VERSION, prev, VersionChangeDirection.ROLLBACK);
  process.exit(0);
}
