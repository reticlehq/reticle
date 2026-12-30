/**
 * Port resolution for the reticle CLI. Split out so it can be unit-tested independently.
 *
 * Priority (highest → lowest):
 * 1. --port flag (parsed by parseCliArgs, already overrides defaultPort)
 * 2. RETICLE_PORT env var
 * 3..reticle.json "port" field in the cwd ← per-project isolation
 * 4. RETICLE_DEFAULT_PORT (4400)
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  SILENT_HOST,
  buildNodeIo,
  deriveProjectId,
  expoWebPort,
  findWorkspaceApps,
  isDesktopProject,
  packageName,
} from '@reticlehq/init';
import { asProjectId, mainCheckoutTwin, type ProjectId } from '@reticlehq/core';

/** The project config `reticle init` writes. */
export const RETICLE_CONFIG_BASENAME = '.reticle.json';

/** The `.reticle.json` key storing extra allowed browser origins (#2653). */
export const ALLOWED_ORIGINS_KEY = 'allowedOrigins';

/**
 * How far up to look for the project config before giving up.
 *
 * A cap rather than "walk to the filesystem root" so a process started somewhere unrelated cannot
 * silently adopt a config from a distant ancestor and dial a port that belongs to another project.
 * Deep enough for the layouts that actually broke: an app in `frontend/` or `apps/web/`, a git
 * worktree checked out beside its main repo, and an agent whose cwd is a package inside a monorepo.
 */
const MAX_CONFIG_SEARCH_DEPTH = 6;

/**
 * Find the nearest `.reticle.json` at or above `cwd`, and return its parsed contents.
 *
 * Every reader below used to join the basename onto `cwd` and stop there, so a process whose
 * working directory was one level away from the config behaved exactly like a project that had
 * never been through `init`: no port, no projectId, no journal setting, and a diagnostic that told
 * the user to run an install they had already run. Every layout that hits it — an app wired in a
 * subdirectory, an agent running from a repo root, a worktree beside its
 * main checkout — and they are all the same missing walk.
 *
 * Returns undefined when nothing is found, which keeps every caller's existing default intact.
 */
export function findProjectConfig(cwd: string): Record<string, unknown> | undefined {
  const dir = findProjectConfigDir(cwd) ?? configDirInMainCheckout(cwd);
  return dir === undefined ? undefined : readConfigAt(dir);
}

/**
 * The main checkout's config folder, for a git worktree that has no `.reticle.json` of its own (it
 * is git-ignored, or not committed yet). Every worktree is the same project, so it keeps one id and
 * one port. Only the config's VALUES come from here; the worktree stays the project folder.
 */
function configDirInMainCheckout(cwd: string): string | undefined {
  const twin = mainCheckoutTwin(resolve(cwd), (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined; // Missing or a directory: not the `.git` file this looks for.
    }
  });
  return twin === undefined ? undefined : findProjectConfigDir(twin);
}

/** The directory holding the nearest `.reticle.json` at or above `cwd`, by the same walk. */
export function findProjectConfigDir(cwd: string): string | undefined {
  let dir = resolve(cwd);
  for (let depth = 0; depth <= MAX_CONFIG_SEARCH_DEPTH; depth += 1) {
    if (readConfigAt(dir) !== undefined) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return undefined;
}

/**
 * The directory of the project this invocation serves: where its `.reticle.json` is, else the one
 * wired workspace app below a monorepo root, else `cwd` itself. What the CLI reads the installed SDK
 * from, so it answers for the app the port above belongs to rather than for the directory it was
 * started in.
 */
export function projectDirOf(cwd: string): string {
  const configDir = findProjectConfigDir(cwd);
  if (configDir !== undefined) {
    return appPointedAtBy(configDir) ?? configDir;
  }
  const apps = workspaceAppPorts(cwd);
  const only = 1 === apps.length ? apps[0] : undefined;
  return only === undefined ? resolve(cwd) : join(resolve(cwd), only.app);
}

/**
 * The one workspace app below `dir` whose own config names the project `dir`'s does, or undefined.
 *
 * `init` writes a copy of the app's `.reticle.json` at the root the agent runs from, so the root's
 * config is a pointer to that app rather than a project of its own. The projectId is the link — no
 * path is stored — and a root whose id no app shares, or several do, is its own project.
 */
function appPointedAtBy(dir: string): string | undefined {
  const id = readConfigAt(dir)?.['projectId'];
  if ('string' !== typeof id || 0 === id.length) {
    return undefined;
  }
  const named = workspaceApps(dir).filter(
    (app) => id === readConfigAt(join(dir, app))?.['projectId'],
  );
  const only = 1 === named.length ? named[0] : undefined;
  return only === undefined ? undefined : join(dir, only);
}

/**
 * Does the `.reticle.json` in `dir` carry the projectId of a workspace app below it?
 *
 * Then the root config points at that app, and a daemon of ANOTHER app in the workspace is the wrong
 * app for an agent at the root. The MCP proxy adopts a daemon inside its project folder only when
 * this is false: a root id that no app carries, as a stale config from an earlier install leaves.
 */
export function namesWorkspaceApp(dir: string): boolean {
  const id = readConfigAt(dir)?.['projectId'];
  if ('string' !== typeof id || 0 === id.length) {
    return false;
  }
  return workspaceApps(dir).some((app) => id === readConfigAt(join(dir, app))?.['projectId']);
}

/** The `.reticle.json` in exactly `dir` — no walk — or undefined when absent or not an object. */
function readConfigAt(dir: string): Record<string, unknown> | undefined {
  try {
    const config: unknown = JSON.parse(readFileSync(join(dir, RETICLE_CONFIG_BASENAME), 'utf8'));
    if ('object' === typeof config && config !== null && !Array.isArray(config)) {
      return config as Record<string, unknown>;
    }
  } catch {
    // Absent, unreadable, or not JSON at this level.
  }
  return undefined;
}

/**
 * The dev-server port heuristics live in `@reticlehq/init` — `existing-config.ts` is what diagnoses
 * a `.reticle.json` whose `port` is the app's own dev-server port, and the scaffolder may not import
 * the daemon. Re-exported here so the runtime readers (the dev-server probe, the no-session
 * diagnosis, and `cli.ts`) are unchanged.
 */
export { DEV_SERVER_PORTS, isLikelyDevServerPort, devServerPortWarning } from '@reticlehq/init';

/**
 * Expo web's port when `directory` is an Expo app, or undefined. Kept out of DEV_SERVER_PORTS: 8081
 * is Metro's port for every React Native app, so only an Expo project's scans and warnings add it.
 */
export function expoPortIn(directory: string): number | undefined {
  let manifest: string | undefined;
  try {
    manifest = readFileSync(join(directory, 'package.json'), 'utf8');
  } catch {
    manifest = undefined;
  }
  return expoWebPort(manifest, (name) => existsSync(join(directory, name)));
}

/** A config's `port`, when it is a usable TCP port. */
function configPort(config: Record<string, unknown> | undefined): number | undefined {
  const p = config?.['port'];
  if ('number' === typeof p && Number.isInteger(p) && p > 0 && p < 65536) {
    return p;
  }
  return undefined;
}

/**
 * Read the port stored in the project's .reticle.json (written by `reticle init`).
 * Returns undefined if the file is absent, unreadable, or has no valid numeric port.
 *
 * With no config at or above `cwd`, it looks DOWN, the same way `projectIdsAt` does. Running from a
 * monorepo root whose app was wired in `apps/web` used to find nothing and fall back to the default
 * port, so `status`, `mcp` and `verify` quietly talked to another project's daemon. One wired app
 * below, or several that agree, give their port; several that disagree give none, and
 * `workspacePortConflict` is what says so rather than letting the default win in silence.
 */
export function readProjectPort(cwd: string): number | undefined {
  const config = findProjectConfig(cwd);
  if (config !== undefined) {
    return configPort(config);
  }
  const ports = new Set(workspaceAppPorts(cwd).map((a) => a.port));
  return 1 === ports.size ? [...ports][0] : undefined;
}

/** Each workspace app under `cwd` whose own `.reticle.json` records a port. */
function workspaceAppPorts(cwd: string): { app: string; port: number }[] {
  const found: { app: string; port: number }[] = [];
  for (const app of workspaceApps(cwd)) {
    // The app's OWN file only — walking up from an unwired sibling would reach the root, or past it.
    const port = configPort(readConfigAt(join(cwd, app)));
    if (port !== undefined) {
      found.push({ app, port });
    }
  }
  return found;
}

/** init's workspace discovery under `cwd`, relative app directories; empty when `cwd` is no package. */
function workspaceApps(cwd: string): string[] {
  // Only from a directory that is itself a package: a root with no package.json is not a workspace,
  // and scanning, say, a home directory would adopt the port of whichever checkout happened to sit
  // there.
  if (packageNameAt(cwd) === undefined) {
    return [];
  }
  try {
    return findWorkspaceApps(buildNodeIo(cwd, SILENT_HOST));
  } catch {
    // Discovery touches the filesystem; an unreadable tree is simply no further evidence.
    return [];
  }
}

/**
 * The sentence for a monorepo root whose wired apps name different ports, or undefined when there is
 * nothing to choose between. `readProjectPort` refuses to pick one; this is what tells the person
 * which ports exist and how to name the one they meant.
 */
export function workspacePortConflict(cwd: string): string | undefined {
  if (findProjectConfig(cwd) !== undefined) {
    return undefined;
  }
  const apps = workspaceAppPorts(cwd);
  if (new Set(apps.map((a) => a.port)).size < 2) {
    return undefined;
  }
  const listed = apps.map((a) => `${a.app} (:${String(a.port)})`).join(', ');
  return (
    `This workspace has more than one app wired for Reticle, on different ports: ${listed}. ` +
    'Not guessing which one you meant — run the command from inside that app, or pass --port.'
  );
}

/**
 * The directory whose `.reticle.json` a config write should update, or an error when writing at
 * `cwd` would shadow multiple wired workspace apps.
 *
 * Checks `cwd` and ancestors first, then a git worktree's main checkout, then a sole wired
 * workspace app below `cwd`. Refuses a multi-app workspace root rather than creating a shadowing
 * root file.
 */
export function resolveProjectConfigWriteTarget(cwd: string): { dir: string } | { error: string } {
  const configDir = findProjectConfigDir(cwd);
  if (configDir !== undefined) {
    return { dir: configDir };
  }
  const mainDir = configDirInMainCheckout(cwd);
  if (mainDir !== undefined) {
    return { dir: mainDir };
  }
  const apps = workspaceAppPorts(cwd);
  const only = 1 === apps.length ? apps[0] : undefined;
  if (only !== undefined) {
    return { dir: join(resolve(cwd), only.app) };
  }
  if (apps.length > 1) {
    const listed = apps.map((a) => `${a.app} (:${String(a.port)})`).join(', ');
    return {
      error:
        `This workspace has more than one app wired for Reticle: ${listed}. ` +
        'Not creating a root .reticle.json that would shadow them — run this command from inside the app you meant.',
    };
  }
  return { dir: resolve(cwd) };
}

/**
 * Read the extra browser origins stored in the project's `.reticle.json` (`"allowedOrigins"`), so
 * non-localhost apps survive daemon restarts and updates when `RETICLE_ALLOWED_ORIGINS` is not in
 * the restarting shell's environment (#2653). Returns undefined when absent, not an array, or empty.
 */
export function readProjectAllowedOrigins(cwd: string): string[] | undefined {
  const direct = findProjectConfig(cwd)?.[ALLOWED_ORIGINS_KEY];
  const raw =
    direct !== undefined ? direct : findProjectConfig(projectDirOf(cwd))?.[ALLOWED_ORIGINS_KEY];
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const origins: string[] = [];
  for (const entry of raw) {
    if ('string' !== typeof entry) {
      continue;
    }
    const trimmed = entry.trim();
    if (trimmed.length > 0) {
      origins.push(trimmed);
    }
  }
  return origins.length > 0 ? origins : undefined;
}

/**
 * Read the stable projectId stored in the project's .reticle.json (written by `reticle init`). The daemon
 * uses it as the default resolve scope so auto-selection stays within the active app. Returns
 * undefined if the file is absent/unreadable or has no non-empty string projectId.
 */
export function readProjectId(cwd: string): ProjectId | undefined {
  const id = findProjectConfig(cwd)?.['projectId'];
  // MINTED HERE. The other provenance boundary: the `projectId` key of a project's own
  // `.reticle.json`. Like HELLO's field, it is a project's id because of WHERE it was read, not
  // because of what it looks like.
  if ('string' === typeof id && id.length > 0) {
    return asProjectId(id);
  }
  return undefined;
}

const PACKAGE_JSON = 'package.json';

/** The package name in `dir/package.json`, or undefined when there is no readable one. */
function packageNameAt(dir: string): string | undefined {
  try {
    return packageName(JSON.parse(readFileSync(join(dir, PACKAGE_JSON), 'utf8')));
  } catch {
    return undefined;
  }
}

/** The id an app at `dir` carries: the one `init` recorded, else the one the build plugin derives. */
function projectIdFor(dir: string): ProjectId {
  return readProjectId(dir) ?? asProjectId(deriveProjectId(packageNameAt(dir), dir));
}

/**
 * Every project id this directory can speak for, for "has THIS project ever connected".
 *
 * `readProjectId` knows only what `init` wrote. The build plugins derive the same id from the package
 * name and the app root WITHOUT writing `.reticle.json`, so a monorepo root (the app lives in
 * `apps/web`) and an app wired by the plugin alone both read `undefined`, and the handshake told a
 * working project nothing had ever connected. Deriving the plugin's own id cannot reopen the opposite
 * lie: an id only counts once an app with exactly that id has dialled in.
 *
 * Workspace discovery is init's `findWorkspaceApps`, reused so the two cannot disagree about which
 * directories are apps. Best-effort: a directory it cannot read contributes nothing.
 */
export function projectIdsAt(cwd: string): ProjectId[] {
  const recorded = readProjectId(cwd);
  if (recorded !== undefined) {
    return [recorded];
  }
  const ids: ProjectId[] = [];
  if (packageNameAt(cwd) !== undefined) {
    ids.push(projectIdFor(cwd));
  }
  try {
    for (const app of findWorkspaceApps(buildNodeIo(cwd, SILENT_HOST))) {
      ids.push(projectIdFor(join(cwd, app)));
    }
  } catch {
    // Discovery touches the filesystem; an unreadable tree is simply no further evidence.
  }
  return [...new Set(ids)];
}

/**
 * The framework `reticle init` stamped into `.reticle.json`, when there is one.
 *
 * Read so the no-session diagnosis can RANK its causes instead of printing one static differential.
 * Nuxt is the case that pays for this: it does not register a newly added plugin on HMR, so a dev
 * server older than the wiring is its single most likely cause — `init` warns about it at install
 * time and the hint the agent reads hours later never mentioned it.
 */
export function readProjectFramework(cwd: string): string | undefined {
  const framework = findProjectConfig(cwd)?.['framework'];
  if ('string' === typeof framework && framework.length > 0) {
    return framework;
  }
  return undefined;
}

/**
 * Whether the project this directory serves is a desktop shell (Electron, Tauri) — the same question
 * `doctor` asks, answered from the same files. Read so the no-session guidance stops sending a
 * desktop user to a browser URL.
 */
export function readProjectIsDesktop(cwd: string): boolean {
  const dir = projectDirOf(cwd);
  return isDesktopProject((relative) => {
    try {
      return readFileSync(join(dir, relative), 'utf8');
    } catch {
      return undefined;
    }
  });
}

/**
 * Whether the durable causal journal is enabled. On by default (the journal IS the loop); off only via
 * explicit opt-out — `.reticle.json` `"journal": false`, or `RETICLE_JOURNAL` set to `0`/`false`. The env
 * wins so CI/tests can force it off without editing the project file.
 */
export function readJournalEnabled(cwd: string, env: string | undefined): boolean {
  if (env !== undefined) {
    const v = env.trim().toLowerCase();
    if ('0' === v || 'false' === v || 'off' === v) {
      return false;
    }
    if ('1' === v || 'true' === v || 'on' === v) {
      return true;
    }
  }
  if (false === findProjectConfig(cwd)?.['journal']) {
    return false;
  }
  return true;
}

/**
 * Resolve the daemon port from all available sources in priority order.
 * Pass `portFlag` when the user explicitly supplied --port; pass `undefined` to fall through.
 */
export function resolvePort(
  portFlag: number | undefined,
  envPort: number | undefined,
  projectPort: number | undefined,
  defaultPort: number,
): number {
  return portFlag ?? envPort ?? projectPort ?? defaultPort;
}

/**
 * Detect a port mismatch between the daemon and the project's SDK configuration.
 *
 * Returns a diagnostic string when the daemon port differs from what `.reticle.json` declares.
 * The SDK reads `.reticle.json` at build/connect time, so a mismatch means the app will dial a
 * port nothing is listening on — the silent no-connect that #261 documents.
 */
export function diagnosePortMismatch(
  daemonPort: number,
  projectPort: number | undefined,
): string | undefined {
  if (projectPort === undefined) {
    return undefined;
  }
  if (projectPort === daemonPort) {
    return undefined;
  }
  return (
    `.reticle.json says "port": ${String(projectPort)} but this daemon is on :${String(daemonPort)}` +
    ` — the SDK will dial :${String(projectPort)} and never connect. ` +
    `Either start the daemon with --port ${String(projectPort)}, or update .reticle.json to match.`
  );
}
