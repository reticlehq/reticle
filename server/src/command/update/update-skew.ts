/**
 * What `reticle update` does about the MCP pin in an agent config (#2475).
 *
 * The CLI can be on the latest release while the agent's MCP config pins `@reticlehq/server@X`, so
 * an agent restart loads that same old X. This module moves an older pin up and says the exact fix
 * where it cannot.
 *
 * It never runs a client's own CLI, never adds a registration to a client that has none, and never
 * moves a pin down. The daemon half lives in `cli/cli-update-daemon.ts`.
 */
import { ConfigFormat, ConfigScope, MCP_CLIENTS, RETICLE_NPM_PACKAGE } from '@reticlehq/init';
import { MCP_SERVER_NAME } from '@reticlehq/core';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isNewerVersion } from '@/command/update/update-nudge.js';

/** Claude Code's project-scope config. `init` exports no constant for it. */
const PROJECT_MCP_CONFIG = '.mcp.json';
const PROJECT_SERVERS_KEY = 'mcpServers';
const PIN_PREFIX = `${RETICLE_NPM_PACKAGE}@`;
/** Only a plain release number compares. `latest`, a range or a tag is left alone. */
const RELEASE = /^\d+\.\d+\.\d+$/;
const TOKEN_BREAK = /[\s"',[\]=]+/;
const JSON_INDENT = 2;
/** How far up from the app folder to look for the repository root. */
const MAX_UP_LEVELS = 12;

const MSG_PIN_REWRITTEN = (path: string, old: string, target: string): string =>
  `Updated the Reticle MCP entry in ${path} from ${PIN_PREFIX}${old} to ${PIN_PREFIX}${target}.`;
const MSG_PIN_MANUAL = (path: string, old: string, target: string): string =>
  `Reticle could not edit ${path}. Its Reticle MCP entry pins ${PIN_PREFIX}${old}. ` +
  `Change that to ${PIN_PREFIX}${target} by hand.`;
const CLAUDE_SCOPE_USER = 'user';
const CLAUDE_SCOPE_LOCAL = 'local';
const CLAUDE_STATE_FILE = '.claude.json';
const CLAUDE_REMOVE = (scope: string): string => `claude mcp remove ${MCP_SERVER_NAME} -s ${scope}`;
const CLAUDE_ADD = (scope: string, target: string): string =>
  `claude mcp add ${MCP_SERVER_NAME} -s ${scope} -- npx ${PIN_PREFIX}${target} mcp`;
const MSG_CLAUDE_PIN = (old: string, scope: string, commands: readonly string[]): string =>
  `The Claude Code ${scope}-scope Reticle entry pins ${PIN_PREFIX}${old}. Claude Code owns that ` +
  `entry, so Reticle does not edit it. Run these two commands:\n${commands.map((c) => `  ${c}`).join('\n')}`;
const MSG_RESTART_AGENT = 'Restart your agent so that it starts the new MCP server.';
function readText(path: string): string | null {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : null;
  } catch {
    return null;
  }
}

/** The version in a `@reticlehq/server@X.Y.Z` token, or undefined for any other string. */
function pinnedVersion(token: string): string | undefined {
  if (!token.startsWith(PIN_PREFIX)) {
    return undefined;
  }
  const version = token.slice(PIN_PREFIX.length);
  return RELEASE.test(version) ? version : undefined;
}

/** Every string inside an entry, in any client shape (`args` array, one `command` array, ...). */
function stringsIn(value: unknown): string[] {
  if ('string' === typeof value) {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(stringsIn);
  }
  if ('object' === typeof value && null !== value) {
    return Object.values(value).flatMap(stringsIn);
  }
  return [];
}

/** The first pin that is OLDER than `target`. A newer or equal pin is never touched. */
function olderPin(tokens: readonly string[], target: string): string | undefined {
  for (const token of tokens) {
    const pin = pinnedVersion(token);
    if (pin !== undefined && isNewerVersion(target, pin)) {
      return pin;
    }
  }
  return undefined;
}

/** The same value with every older pin moved to `target`. */
function withPinsAt(value: unknown, target: string): unknown {
  if ('string' === typeof value) {
    const pin = pinnedVersion(value);
    return pin !== undefined && isNewerVersion(target, pin) ? `${PIN_PREFIX}${target}` : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => withPinsAt(item, target));
  }
  if ('object' === typeof value && null !== value) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, withPinsAt(item, target)]),
    );
  }
  return value;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return 'object' === typeof value && null !== value && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

interface ConfigFile {
  readonly path: string;
  readonly serversKey: string;
  readonly format: ConfigFormat;
}

/** Every file-backed config where an agent may keep our entry. Nothing is created in any of them. */
function configFiles(cwd: string, home: string): ConfigFile[] {
  const project: ConfigFile = {
    path: join(cwd, PROJECT_MCP_CONFIG),
    serversKey: PROJECT_SERVERS_KEY,
    format: ConfigFormat.JSON,
  };
  const clients = MCP_CLIENTS.filter((spec) => ConfigScope.CLI !== spec.scope).map((spec) => ({
    path: join(ConfigScope.HOME === spec.scope ? home : cwd, spec.relPath),
    serversKey: spec.serversKey,
    format: spec.format,
  }));
  return [project, ...clients];
}

/** The note for one config file, or undefined when it holds no older pin of ours. */
function updateConfigFile(
  file: ConfigFile,
  target: string,
): { line: string; wrote: boolean } | undefined {
  const text = readText(file.path);
  if (null === text) {
    return undefined;
  }
  let config: Record<string, unknown> | undefined;
  try {
    config = ConfigFormat.JSON === file.format ? asRecord(JSON.parse(text)) : undefined;
  } catch {
    config = undefined;
  }
  if (config === undefined) {
    // TOML, JSON with comments, or a broken file: never rewritten, only named.
    const old = olderPin(text.split(TOKEN_BREAK), target);
    return old === undefined
      ? undefined
      : { line: MSG_PIN_MANUAL(file.path, old, target), wrote: false };
  }
  const servers = asRecord(config[file.serversKey]);
  const entry = servers?.[MCP_SERVER_NAME];
  const old = olderPin(stringsIn(entry), target);
  if (servers === undefined || old === undefined) {
    return undefined;
  }
  const merged = {
    ...config,
    [file.serversKey]: { ...servers, [MCP_SERVER_NAME]: withPinsAt(entry, target) },
  };
  try {
    writeFileSync(file.path, `${JSON.stringify(merged, null, JSON_INDENT)}\n`, 'utf8');
  } catch {
    return { line: MSG_PIN_MANUAL(file.path, old, target), wrote: false };
  }
  return { line: MSG_PIN_REWRITTEN(file.path, old, target), wrote: true };
}

/** The nearest folder at or above `start` that holds a `.git`, or undefined. */
function repoRootOf(start: string): string | undefined {
  let dir = start;
  for (let level = 0; level < MAX_UP_LEVELS; level += 1) {
    if (existsSync(join(dir, '.git'))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
  return undefined;
}

/**
 * The lines for Claude Code's two own scopes. Claude Code owns `~/.claude.json`, so nothing is
 * written: each older pin gets the exact commands. The local scope is tied to the folder, so its
 * commands start with `cd`. The project scope (`.mcp.json`) is a file that `syncMcpPins` rewrites.
 */
function claudeScopeLines(cwd: string, home: string, target: string): string[] {
  const lines: string[] = [];
  const state = parseObject(
    readText(join(process.env['CLAUDE_CONFIG_DIR'] ?? home, CLAUDE_STATE_FILE)),
  );
  const user = olderPin(stringsIn(reticleEntryOf(state)), target);
  if (user !== undefined) {
    lines.push(
      MSG_CLAUDE_PIN(user, CLAUDE_SCOPE_USER, [
        CLAUDE_REMOVE(CLAUDE_SCOPE_USER),
        CLAUDE_ADD(CLAUDE_SCOPE_USER, target),
      ]),
    );
  }
  const projects = asRecord(state?.['projects']);
  const root = repoRootOf(cwd);
  for (const dir of new Set(root === undefined ? [cwd] : [cwd, root])) {
    const old = olderPin(stringsIn(reticleEntryOf(asRecord(projects?.[dir]))), target);
    if (old !== undefined) {
      lines.push(
        MSG_CLAUDE_PIN(old, CLAUDE_SCOPE_LOCAL, [
          `cd ${dir} && ${CLAUDE_REMOVE(CLAUDE_SCOPE_LOCAL)}`,
          `cd ${dir} && ${CLAUDE_ADD(CLAUDE_SCOPE_LOCAL, target)}`,
        ]),
      );
    }
  }
  return lines;
}

function parseObject(text: string | null): Record<string, unknown> | undefined {
  if (null === text) {
    return undefined;
  }
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function reticleEntryOf(scope: Record<string, unknown> | undefined): unknown {
  return asRecord(scope?.['mcpServers'])?.[MCP_SERVER_NAME];
}

/**
 * Move every EXISTING Reticle MCP entry that pins an older `@reticlehq/server` up to `target`, and
 * return the lines to print. Claude Code's user entry is not ours to edit: its two commands are
 * named instead.
 */
export function syncMcpPins(cwd: string, target: string): string[] {
  const home = homedir();
  const lines: string[] = [];
  let wrote = false;
  for (const file of configFiles(cwd, home)) {
    const result = updateConfigFile(file, target);
    if (result !== undefined) {
      lines.push(result.line);
      wrote = wrote || result.wrote;
    }
  }
  const claude = claudeScopeLines(cwd, home, target);
  lines.push(...claude);
  if (wrote || 0 < claude.length) {
    lines.push(MSG_RESTART_AGENT);
  }
  return lines;
}
