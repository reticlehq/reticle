/**
 * Open a realm as a session, and close what was opened (#2557).
 *
 * A task crosses realms: a change is driven in a page, and its mail opens in a desktop application.
 * Every realm joins the same bridge, but each one started its own way: the agent ran
 * `reticle-computer` by hand, or `reticle_attach_tab`. So an agent could not open the realm where
 * the next proof lives, and nothing closed what it opened.
 *
 * `open` starts the realm and answers with the session it became. `close` ends a session that the
 * same agent opened, and only that: a session a person or another agent opened is theirs. When the
 * agent leaves, every realm it opened is closed after a short grace.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { AskKind, ReticleCommand, ReticleEnv, ReticleTool } from '@reticlehq/core';
import type { HumanControlData } from '@reticlehq/core';
import { z } from 'zod';

import { detachTabs } from '@/portal/pool/attach-tab.js';
import { runAttachTab, type AttachIo } from './attach-tab-tool.js';
import { sessionIdShape, type ToolDef, type ToolDeps } from './tool-kit.js';
import { panelConnected } from '@/hooks/hook-stream.js';
import { emitAskHook } from '@/hooks/hook-emit.js';
import { takeOwnAnswer } from '@/portal/session/control-envelope.js';

export const Realm = {
  COMPUTER: 'computer',
  BROWSER: 'browser',
  TERMINAL: 'terminal',
} as const;
export type Realm = (typeof Realm)[keyof typeof Realm];

/** A desktop application can take a while: `npx` may download the computer realm first. */
const DEFAULT_OPEN_MS = 120_000;
const MAX_OPEN_MS = 300_000;
/** How long a closed process may take to stop before it is killed. */
const STOP_MS = 5_000;
/** The grace after an agent leaves: a proxy that reconnects keeps what it opened (as leases do). */
export const LEAVE_GRACE_MS = 30_000;
const DEFAULT_CDP_URL = 'http://127.0.0.1:9222';
const ERROR_TAIL = 600;

interface ChildLike {
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  exitCode: number | null;
  kill: (signal?: NodeJS.Signals) => boolean;
  once: (event: 'exit', listener: (code: number | null) => void) => unknown;
  on: (event: 'exit' | 'error', listener: (arg: unknown) => void) => unknown;
}

/** What open and close use. Tests give their own. */
export interface RealmIo {
  spawn?: (cmd: string, args: readonly string[]) => ChildLike;
  computerCommand?: () => { cmd: string; args: string[] };
  attach?: AttachIo;
  detach?: (cdpUrl: string) => Promise<number>;
  /** The text of ~/.reticle/computer-open.json, or undefined when there is none. */
  openList?: () => string | undefined;
  /** A control panel is on the screen (hook-stream.ts). Tests give their own. */
  panelOpen?: () => boolean;
  /** Write ~/.reticle/computer-open.json, when the person answered "Always". */
  writeOpenList?: (text: string) => void;
  /** ~/.reticle/computer-ask-again.json: the apps the person pressed Stop in. */
  askAgain?: { read: () => string | undefined; write: (text: string) => void };
  /** How long an open waits for the person's answer. Below the MCP client's limit. */
  consentWaitMs?: number;
  /** Whether the process `pid` still runs. Tests give their own. */
  alive?: (pid: number) => boolean;
}

/**
 * The apps an agent may open. It is not computer.json, which holds the limits of the person at the
 * machine: an agent adds an app to this list when the person says yes, and must never write the
 * file of limits.
 */
const OPEN_LIST_FILE = 'computer-open.json';
/** The apps the person pressed Stop in: the next open asks once more, though the app is listed. */
const ASK_AGAIN_FILE = 'computer-ask-again.json';

function readHomeFile(name: string): string | undefined {
  try {
    return readFileSync(join(homedir(), '.reticle', name), 'utf8');
  } catch {
    return undefined;
  }
}

function writeHomeFile(name: string, text: string): void {
  mkdirSync(join(homedir(), '.reticle'), { recursive: true });
  writeFileSync(join(homedir(), '.reticle', name), text);
}

function readOpenList(): string | undefined {
  return readHomeFile(OPEN_LIST_FILE);
}

const homeAskAgain = {
  read: () => readHomeFile(ASK_AGAIN_FILE),
  write: (text: string) => writeHomeFile(ASK_AGAIN_FILE, text),
};

/**
 * Whether the person listed this app as one an agent may open: `"open": ["Mail", "Notes"]` in
 * ~/.reticle/computer-open.json. A tool call is not a terminal command, so the approval prompt an agent
 * shows before `reticle-computer` does not ask the person; their list does instead. An agent that
 * changes the file runs a terminal command, and that prompt asks.
 */
function listedToOpen(app: string, settingsText: string | undefined): boolean {
  const parsed = safeJson(settingsText ?? '');
  const list = z.object({ open: z.array(z.string()) }).safeParse(parsed);
  return list.success && list.data.open.some((one) => one.toLowerCase() === app.toLowerCase());
}

/**
 * Whether the person listed this program as one an agent may run: `"commands": ["npm", "node"]` in
 * the same file. The first word must be a listed name exactly, so a listed `npm` never allows
 * `/tmp/evil/npm`. A daemon that ran any command from a tool call would skip the shell approval of
 * an agent host where the person approved Reticle's tools once.
 */
function listedToRun(program: string, settingsText: string | undefined): boolean {
  const list = z.object({ commands: z.array(z.string()) }).safeParse(safeJson(settingsText ?? ''));
  return list.success && list.data.commands.includes(program);
}

interface Opened {
  readonly sessionId: string;
  readonly realm: Realm;
  /** The application, for a computer realm: a second open of it reuses this one. */
  readonly app?: string;
  /** The window the realm is pinned to, as JSON. Absent: the whole app. */
  readonly pin?: string;
  readonly owner: string | undefined;
  readonly close: () => Promise<void>;
}

/** What to do when the app is not running and the agent did not ask to start it. */
const LAUNCH_NEXT =
  'If the application is not running, call this tool again with launch: true. It starts the application, then joins it.';

/** The computer realm's error when the application is not running (`attach.ts`). */
const NOT_OPEN = /^No application named .+ is open\./m;

/** The realm's hint for a person at a command line: an agent's argument is `launch` (LAUNCH_NEXT). */
const CLI_OPEN_HINT = / To start it and join it, add --open\./;

/** Every realm opened through `open` on this daemon, by session id. */
const opened = new Map<string, Opened>();
const leaving = new Map<string, NodeJS.Timeout>();

/**
 * The command that joins a desktop application. `npx` runs the computer realm of this release, so
 * the server and the realm speak the same version. On Windows `npx` is a `.cmd` file that needs a
 * shell, and a shell would read the application's name: run npm's own script with Node instead.
 */
/**
 * The release of this server. Every package is published in lockstep, so the version of
 * @reticlehq/core is the version of the computer realm to run; it is read here, and not from the
 * server's identity module, so that the tools do not reach into `command/`.
 */
function releaseVersion(): string {
  return (createRequire(import.meta.url)('@reticlehq/core/package.json') as { version: string })
    .version;
}

/**
 * The computer realm next to this server, of the same version: in the repository it is a
 * workspace package. `npx` cannot find an unpublished version there, and the join failed with
 * "reticle-computer: command not found". Absent in a published install, which uses `npx`.
 */
function localComputerBin(): string | undefined {
  try {
    const manifest = createRequire(import.meta.url).resolve('@reticlehq/computer/package.json');
    const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown };
    return version === releaseVersion() ? join(dirname(manifest), 'bin', 'attach.mjs') : undefined;
  } catch {
    return undefined;
  }
}

export function defaultComputerCommand(): { cmd: string; args: string[] } {
  const own = process.env[ReticleEnv.COMPUTER_BIN];
  if (own !== undefined && '' !== own) {
    return { cmd: own, args: [] };
  }
  const local = localComputerBin();
  if (local !== undefined) {
    return { cmd: process.execPath, args: [local] };
  }
  const npx = ['-y', '-p', `@reticlehq/computer@${releaseVersion()}`, 'reticle-computer'];
  if ('win32' === process.platform) {
    const cli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
    return { cmd: process.execPath, args: [cli, ...npx] };
  }
  return { cmd: 'npx', args: npx };
}

/**
 * The port of the daemon that opens the realm. Without it the realm dialled the default port (or
 * RETICLE_PORT), so a daemon on another port opened a realm that joined a different daemon, and
 * the next call on its sessionId found no such session.
 */
const portOf = (deps: ToolDeps): string[] =>
  'number' === typeof deps.bridgePort ? ['--port', String(deps.bridgePort)] : [];

const defaultSpawn = (cmd: string, args: readonly string[]): ChildLike =>
  nodeSpawn(cmd, [...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

function stopProcess(child: ChildLike): Promise<void> {
  if (child.exitCode !== null) {
    return Promise.resolve();
  }
  return new Promise((done) => {
    const hard = setTimeout(() => {
      child.kill('SIGKILL');
      done();
    }, STOP_MS);
    child.once('exit', () => {
      clearTimeout(hard);
      done();
    });
    child.kill('SIGTERM');
  });
}

/** The first line of the computer realm that says it joined, or why it did not. */
function waitForJoin(
  child: ChildLike,
  timeoutMs: number,
): Promise<{ sessionId: string; answer: Record<string, unknown> } | { error: string }> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let settled = false;
    const finish = (
      value: { sessionId: string; answer: Record<string, unknown> } | { error: string },
    ) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(
      () =>
        finish({
          error:
            `the computer realm did not join in ${String(timeoutMs)} ms. ${err.slice(-ERROR_TAIL)}`.trim(),
        }),
      timeoutMs,
    );
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      for (const line of out.split('\n')) {
        const parsed = z
          .object({ joined: z.literal(true), sessionId: z.string() })
          .passthrough()
          .safeParse(safeJson(line));
        if (parsed.success) {
          finish({ sessionId: parsed.data.sessionId, answer: parsed.data });
        }
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      err += chunk.toString();
    });
    child.on('error', (error) => finish({ error: String((error as Error).message ?? error) }));
    child.on('exit', () =>
      finish({
        error: (err.trim() || 'the computer realm stopped before it joined').slice(-ERROR_TAIL),
      }),
    );
  });
}

function safeJson(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
}

/** The three answers to "may an agent open this app?", as the person reads them. */
export const CONSENT_OPTIONS = {
  ONCE: 'Allow once',
  ALWAYS: 'Always',
  NO: 'No',
} as const;
type ConsentAnswer = (typeof CONSENT_OPTIONS)[keyof typeof CONSENT_OPTIONS];

const ConsentText = {
  QUESTION: (app: string): string => `An agent wants to open ${app} to finish its task. Allow it?`,
  WHY: (app: string): string =>
    `"Always" adds ${app} to ~/.reticle/computer-open.json. Stop in the panel ends the task, and the next open asks again.`,
  NOT_LISTED: (app: string): string =>
    `the person has not allowed an agent to open ${app}. Ask the person if an agent may open ${app}. If they agree, add "${app}" to the "open" list in ~/.reticle/computer-open.json (create the file as { "open": ["${app}"] } when it is not there), then call this tool again. With Reticle Desktop, the person can allow it in Settings, Permissions, Apps and commands: choose App, type ${app}, then Allow. Never change ~/.reticle/computer.json: it holds the person's limits.`,
  STOPPED: (app: string): string =>
    `the person pressed Stop in ${app} in an earlier task. Ask the person if an agent may open ${app} again. If they agree, remove "${app}" from the "apps" list in ~/.reticle/computer-ask-again.json, then call this tool again. With Reticle Desktop, the person can click "Allow again" in Settings, Permissions, Stopped by you.`,
  WAITING: (app: string): string =>
    `the person was asked on the screen whether an agent may open ${app}, and has not answered yet. Call this tool again to wait for the answer: the person is not asked twice.`,
  SAID_NO: (app: string): string =>
    `the person said no to opening ${app}. Do not open ${app} again in this task unless the person asks for it.`,
} as const;

/** One question about one app, and the person's answer when it came. */
interface Consent {
  answer?: ConsentAnswer;
  wake: Set<() => void>;
  /** The question as it was asked, sent again to a reader that came after it (Reticle Desktop). */
  view?: { askId: string; kind: string; question: string; why: string; options: string[] };
}

/** Keyed by the app's name in lower case: an agent that calls again waits for the same answer. */
const consents = new Map<string, Consent>();
const CONSENT_WAIT_MS = 45_000;
const AskAgainSchema = z.object({ apps: z.array(z.string()) });

function askedAgain(app: string, text: string | undefined): boolean {
  const list = AskAgainSchema.safeParse(safeJson(text ?? ''));
  return list.success && list.data.apps.some((one) => one.toLowerCase() === app.toLowerCase());
}

/**
 * The pages that can show a question card to the person. A desktop app's session has no page, and
 * a leased tab is Reticle's own browser, often headless: nobody would see the question there.
 */
function pagesOf(deps: ToolDeps): { pushView: (command: string, view: object) => void }[] {
  const all = (deps.sessions as { all?: () => Iterable<unknown> }).all?.() ?? [];
  return [...all].flatMap((one) => {
    const page = one as { id?: unknown; url?: unknown; pushView?: unknown };
    const leased = 'string' === typeof page.id && deps.pool?.leaseUrl(page.id) !== undefined;
    const web = !leased && 'string' === typeof page.url && /^https?:/.test(page.url);
    return web && 'function' === typeof page.pushView
      ? [page as { pushView: (command: string, view: object) => void }]
      : [];
  });
}

/** The person's list with `app` added, keeping every other key; undefined when it is not JSON. */
function withOpen(app: string, text: string | undefined): string | undefined {
  const parsed = text === undefined ? {} : safeJson(text);
  if ('object' !== typeof parsed || null === parsed || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  const open = Array.isArray(record['open'])
    ? record['open'].filter((a) => 'string' === typeof a)
    : [];
  return `${JSON.stringify({ ...record, open: [...open, app] }, null, 2)}\n`;
}

/** What the person's answer does at once, even when it comes after the agent stopped waiting. */
function applyAnswer(app: string, answer: ConsentAnswer, io: RealmIo): void {
  const askAgain = io.askAgain ?? homeAskAgain;
  const marks = AskAgainSchema.safeParse(safeJson(askAgain.read() ?? ''));
  if (marks.success && askedAgain(app, askAgain.read())) {
    const apps = marks.data.apps.filter((one) => one.toLowerCase() !== app.toLowerCase());
    askAgain.write(`${JSON.stringify({ apps })}\n`);
  }
  if (CONSENT_OPTIONS.ALWAYS === answer) {
    const next = withOpen(app, (io.openList ?? readOpenList)());
    if (next !== undefined) {
      (io.writeOpenList ?? ((text: string) => writeHomeFile(OPEN_LIST_FILE, text)))(next);
    }
  }
}

function answerOf(control: HumanControlData): ConsentAnswer {
  const value = Array.isArray(control.value) ? control.value[0] : control.value;
  const known: readonly string[] = Object.values(CONSENT_OPTIONS);
  // A skipped or unknown answer is not a yes.
  return true !== control.skipped && value !== undefined && known.includes(value)
    ? (value as ConsentAnswer)
    : CONSENT_OPTIONS.NO;
}

/**
 * Ask the person on the screen whether an agent may open `app`, and wait for the answer. Undefined
 * when the open may go on. The panel and every page show the question; the answer goes to this
 * code, never to an agent's inbox. With nothing on the screen to ask on, the agent is told to ask.
 * ponytail: a card answered on one surface stays on the others until they close it; add a
 * withdraw message when that shows.
 */
async function askToOpen(
  deps: ToolDeps,
  app: string,
  io: RealmIo,
  listed: boolean,
): Promise<Record<string, unknown> | undefined> {
  const key = app.toLowerCase();
  let consent = consents.get(key);
  if (consent === undefined) {
    const pages = pagesOf(deps);
    if (!(io.panelOpen ?? panelConnected)() && 0 === pages.length) {
      const error = listed ? ConsentText.STOPPED(app) : ConsentText.NOT_LISTED(app);
      return { ok: false, realm: Realm.COMPUTER, error };
    }
    const asked: Consent = { wake: new Set() };
    consent = asked;
    consents.set(key, asked);
    const askId = `open-${key.replace(/[^a-z0-9]+/g, '-')}-${String(Date.now())}`;
    const view = {
      askId,
      kind: AskKind.CHOICE,
      question: ConsentText.QUESTION(app),
      why: ConsentText.WHY(app),
      options: [CONSENT_OPTIONS.ONCE, CONSENT_OPTIONS.ALWAYS, CONSENT_OPTIONS.NO],
    };
    asked.view = view;
    takeOwnAnswer(askId, (control) => {
      asked.answer = answerOf(control);
      applyAnswer(app, asked.answer, io);
      asked.wake.forEach((wake) => wake());
    });
    emitAskHook(view);
    pages.forEach((page) => page.pushView(ReticleCommand.ASK, view));
  } else if (consent.answer === undefined && consent.view !== undefined) {
    // The same question again, never a new one: a reader that came after it (Reticle Desktop reads
    // from the start of each task) shows it, and the person is still asked once.
    const again = consent.view;
    emitAskHook(again);
    pagesOf(deps).forEach((page) => page.pushView(ReticleCommand.ASK, again));
  }
  const waiting = consent;
  if (waiting.answer === undefined) {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        waiting.wake.delete(done);
        resolve();
      };
      const timer = setTimeout(done, io.consentWaitMs ?? CONSENT_WAIT_MS);
      waiting.wake.add(done);
    });
  }
  if (waiting.answer === undefined) {
    return { ok: false, realm: Realm.COMPUTER, asked: true, error: ConsentText.WAITING(app) };
  }
  // An answer is used once: the next open of an app the person did not list asks again.
  consents.delete(key);
  if (CONSENT_OPTIONS.NO === waiting.answer) {
    return { ok: false, realm: Realm.COMPUTER, error: ConsentText.SAID_NO(app) };
  }
  return undefined;
}

/** Why an open did not join: the session of the app was ended with `disconnect: true`. */
function parkedText(sessionId: string, app: string): string {
  return `the session "${sessionId}" of ${app} was ended with disconnect: true, so the bridge refused it. It is allowed again now. Call reticle_open_realm again to open ${app}.`;
}

/** The process id in a computer session's id (`cu-<app>-<pid>`, `-w<window>` when pinned). */
function pidOf(sessionId: string): number | undefined {
  const found = /-(\d+)(?:-w\d+)?$/.exec(sessionId);
  return null === found ? undefined : Number(found[1]);
}

/** A process that runs answers signal 0; one that ended throws ESRCH. EPERM: it runs as another user. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return 'EPERM' === (err as NodeJS.ErrnoException).code;
  }
}

async function openComputer(
  deps: ToolDeps,
  args: Record<string, unknown>,
  io: RealmIo,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const app = 'string' === typeof args['app'] ? args['app'] : '';
  if ('' === app) {
    return {
      ok: false,
      error:
        'give `app`: the name of the desktop application, as the Dock or the task bar shows it.',
    };
  }
  const window = WindowPinSchema.safeParse(args['window']);
  if (!window.success) {
    return {
      ok: false,
      realm: Realm.COMPUTER,
      error:
        "give `window` as { url, title }: url is the address of the task's page, title the start of its window title. One of them at least.",
    };
  }
  const pinFlags = [
    ...(window.data?.url === undefined ? [] : ['--window-url', window.data.url]),
    ...(window.data?.title === undefined ? [] : ['--window-title', window.data.title]),
  ];
  const pin = window.data === undefined ? undefined : JSON.stringify(window.data);
  const listed = listedToOpen(app, (io.openList ?? readOpenList)());
  const askAgain = io.askAgain ?? homeAskAgain;
  if (!listed || askedAgain(app, askAgain.read())) {
    const refused = await askToOpen(deps, app, io, listed);
    if (refused !== undefined) {
      return refused;
    }
  }
  // A second open of the same app started a second process, with a second HUD and a second pointer
  // on the screen. The live one is reused: it is the same app, and its session already answers.
  // A realm with another pin is another window: it is not reused.
  const same = [...opened.values()].find(
    (o) =>
      o.realm === Realm.COMPUTER &&
      o.app?.toLowerCase() === app.toLowerCase() &&
      o.pin === pin &&
      deps.sessions.get(o.sessionId) !== undefined,
  );
  // The realm process keeps its session after its app ended (quit, or installed again). That one
  // is not live: close it and open the app that runs now.
  const pid = same === undefined ? undefined : pidOf(same.sessionId);
  const ended = pid !== undefined && !(io.alive ?? processAlive)(pid);
  if (same !== undefined && ended) {
    opened.delete(same.sessionId);
    await same.close();
  }
  const live = ended ? undefined : same;
  // A realm of this app whose session is gone (an end with `disconnect: true` parked it) is
  // stopped, and its id is allowed again: the new realm of the same process joins with that id.
  const gone = [...opened.values()].filter(
    (o) =>
      o.realm === Realm.COMPUTER &&
      o.app?.toLowerCase() === app.toLowerCase() &&
      deps.sessions.get(o.sessionId) === undefined,
  );
  for (const stale of gone) {
    opened.delete(stale.sessionId);
    deps.sessions.unpark(stale.sessionId);
    await stale.close();
  }
  if (live !== undefined) {
    // The agent that asks now holds it: the leave of the agent that opened it must not close it.
    opened.set(live.sessionId, { ...live, owner: deps.attachId });
    return {
      ok: true,
      realm: Realm.COMPUTER,
      sessionId: live.sessionId,
      app,
      reused: true,
      next: `${app} is already open as session "${live.sessionId}". Give that sessionId to every call on it.`,
    };
  }
  const { cmd, args: pre } = (io.computerCommand ?? defaultComputerCommand)();
  const child = (io.spawn ?? defaultSpawn)(cmd, [
    ...pre,
    '--app',
    app,
    ...(true === args['launch'] ? ['--open'] : []),
    ...pinFlags,
    // One panel on a screen: with one there already, this app's steps show in it.
    ...((io.panelOpen ?? panelConnected)() ? ['--no-hud'] : []),
    ...portOf(deps),
  ]);
  const joined = await waitForJoin(child, timeoutMs);
  if ('error' in joined) {
    await stopProcess(child);
    // The realm's error is written for a person at a command line ("add --open"). An agent read
    // it, sent `open: true`, and was refused: the tool's argument is `launch`.
    return {
      ok: false,
      realm: Realm.COMPUTER,
      error: joined.error.replace(CLI_OPEN_HINT, ''),
      ...(true !== args['launch'] && NOT_OPEN.test(joined.error) ? { next: LAUNCH_NEXT } : {}),
    };
  }
  if (deps.sessions.isParked(joined.sessionId)) {
    // The bridge refuses a parked id: an answer with it named a session that no call can reach.
    await stopProcess(child);
    deps.sessions.unpark(joined.sessionId);
    return { ok: false, realm: Realm.COMPUTER, error: parkedText(joined.sessionId, app) };
  }
  opened.set(joined.sessionId, {
    sessionId: joined.sessionId,
    realm: Realm.COMPUTER,
    app,
    ...(pin === undefined ? {} : { pin }),
    owner: deps.attachId,
    close: () => stopProcess(child),
  });
  watchIdle(deps.sessions);
  return {
    ok: true,
    realm: Realm.COMPUTER,
    sessionId: joined.sessionId,
    app,
    next: `Give sessionId "${joined.sessionId}" to every call on it. Close it with reticle_run { tool: "reticle_close_realm", args: { sessionId: "${joined.sessionId}" } } when the task is done.`,
  };
}

async function openBrowser(
  deps: ToolDeps,
  args: Record<string, unknown>,
  io: RealmIo,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const cdpUrl =
    ('string' === typeof args['cdpUrl'] ? args['cdpUrl'] : undefined) ??
    process.env[ReticleEnv.CDP_URL] ??
    DEFAULT_CDP_URL;
  const answer = await runAttachTab(
    deps,
    { match: args['match'], cdpUrl, waitMs: Math.min(timeoutMs, 60_000) },
    io.attach,
  );
  const sessionId = answer['sessionId'];
  if (true !== answer['ok'] || 'string' !== typeof sessionId) {
    return { ...answer, realm: Realm.BROWSER };
  }
  opened.set(sessionId, {
    sessionId,
    realm: Realm.BROWSER,
    owner: deps.attachId,
    close: async () => {
      const session = deps.sessions.get(sessionId);
      if (session !== undefined) {
        deps.sessions.park(session);
      }
      // The tab gets its page security back once no tab opened over that browser is left.
      const others = [...opened.values()].some(
        (o) => o.realm === Realm.BROWSER && o.sessionId !== sessionId,
      );
      if (!others) {
        await (io.detach ?? detachTabs)(cdpUrl);
      }
    },
  });
  return { ...answer, realm: Realm.BROWSER };
}

async function openTerminal(
  deps: ToolDeps,
  args: Record<string, unknown>,
  io: RealmIo,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const words = z.array(z.string().min(1)).min(1).safeParse(args['command']);
  if (!words.success) {
    return {
      ok: false,
      realm: Realm.TERMINAL,
      error: 'give `command` as a list of words: ["npm", "run", "migrate"].',
    };
  }
  const [program = ''] = words.data;
  if (!listedToRun(program, (io.openList ?? readOpenList)())) {
    return {
      ok: false,
      realm: Realm.TERMINAL,
      error: `the person has not allowed an agent to run ${program}. Ask the person if an agent may run ${program}. If they agree, add "${program}" to the "commands" list in ~/.reticle/computer-open.json (create the file as { "commands": ["${program}"] } when it is not there), then call this tool again. With Reticle Desktop, the person can allow it in Settings, Permissions, Apps and commands: choose Command, type ${program}, then Allow. Never change ~/.reticle/computer.json: it holds the person's limits.`,
    };
  }
  const cwd = 'string' === typeof args['cwd'] && '' !== args['cwd'] ? args['cwd'] : undefined;
  const { cmd, args: pre } = (io.computerCommand ?? defaultComputerCommand)();
  const child = (io.spawn ?? defaultSpawn)(cmd, [
    ...pre,
    '--command',
    JSON.stringify(words.data),
    ...(cwd === undefined ? [] : ['--cwd', cwd]),
    ...portOf(deps),
  ]);
  const joined = await waitForJoin(child, timeoutMs);
  if ('error' in joined) {
    await stopProcess(child);
    return { ok: false, realm: Realm.TERMINAL, error: joined.error };
  }
  opened.set(joined.sessionId, {
    sessionId: joined.sessionId,
    realm: Realm.TERMINAL,
    owner: deps.attachId,
    close: () => stopProcess(child),
  });
  watchIdle(deps.sessions);
  return {
    ok: true,
    realm: Realm.TERMINAL,
    sessionId: joined.sessionId,
    command: words.data,
    next: `Give sessionId "${joined.sessionId}" to every call on it: reticle_look shows its status, a stdin box and the lines it printed. Type a line with fill on stdin, then press Enter on stdin to send it: the program gets nothing before the Enter. Close it with reticle_run { tool: "reticle_close_realm", args: { sessionId: "${joined.sessionId}" } } when the task is done.`,
  };
}

export function openRealm(
  deps: ToolDeps,
  args: Record<string, unknown>,
  io: RealmIo = {},
): Promise<Record<string, unknown>> {
  const timeoutMs = Math.min(
    'number' === typeof args['timeoutMs'] ? args['timeoutMs'] : DEFAULT_OPEN_MS,
    MAX_OPEN_MS,
  );
  if (Realm.COMPUTER === args['realm']) {
    return openComputer(deps, args, io, timeoutMs);
  }
  if (Realm.BROWSER === args['realm']) {
    return openBrowser(deps, args, io, timeoutMs);
  }
  if (Realm.TERMINAL === args['realm']) {
    return openTerminal(deps, args, io, timeoutMs);
  }
  return Promise.resolve({
    ok: false,
    error: `realm is "computer" (a desktop application, with \`app\`), "browser" (a tab of the person's browser, with \`match\`) or "terminal" (a command-line program, with \`command\`).`,
  });
}

export async function closeRealm(
  deps: ToolDeps,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const sessionId = 'string' === typeof args['sessionId'] ? args['sessionId'] : '';
  const entry = opened.get(sessionId);
  if (entry === undefined) {
    return {
      ok: false,
      error: `session "${sessionId}" was not opened with reticle_open_realm, so close does not end it. To end a session for good, use reticle_session { action: "end" }.`,
    };
  }
  if (entry.owner !== deps.attachId) {
    return {
      ok: false,
      error: `session "${sessionId}" was opened by another agent; it closes it.`,
    };
  }
  opened.delete(sessionId);
  await entry.close();
  return { ok: true, closed: sessionId, realm: entry.realm };
}

/** Close every realm one agent opened. Answers with their session ids. */
export async function closeOpenedBy(owner: string | undefined): Promise<string[]> {
  const mine = [...opened.values()].filter((o) => o.owner === owner);
  for (const entry of mine) {
    opened.delete(entry.sessionId);
  }
  await Promise.all(mine.map((o) => o.close()));
  return mine.map((o) => o.sessionId);
}

/** How often the opened realms are checked for an agent that stopped using them. */
const IDLE_CHECK_MS = 60_000;
let idleWatch: NodeJS.Timeout | undefined;

interface IdleSessions {
  get(id: string): { agentIdleMs(): number; idleEndMs(): number } | undefined;
}

/**
 * Close every opened realm whose session no agent has used for the session's idle window.
 *
 * The close on the agent's leave needs the agent's connection to close. Claude Cowork keeps the
 * plugin's MCP connection open across tasks, so it never closed, and every app that an agent
 * opened stayed joined: its pointer and its overlay stayed on the screen after the task was done.
 * The idle window is the one the reaper ends a session with (`idleEndMs`). A session that is not
 * connected at this moment is left alone: its process joins again after a socket close.
 */
export async function closeIdleRealms(sessions: IdleSessions): Promise<string[]> {
  const idle = [...opened.values()].filter((o) => {
    const session = sessions.get(o.sessionId);
    return session !== undefined && session.agentIdleMs() > session.idleEndMs();
  });
  for (const entry of idle) {
    opened.delete(entry.sessionId);
  }
  await Promise.all(idle.map((o) => o.close()));
  if (0 === opened.size && idleWatch !== undefined) {
    clearInterval(idleWatch);
    idleWatch = undefined;
  }
  return idle.map((o) => o.sessionId);
}

/** One check for the whole daemon, from the first open until nothing opened is left. */
function watchIdle(sessions: IdleSessions): void {
  if (idleWatch !== undefined) {
    return;
  }
  idleWatch = setInterval(() => {
    void closeIdleRealms(sessions);
  }, IDLE_CHECK_MS);
  idleWatch.unref();
}

/** The agent left: close what it opened after the grace, unless it comes back first. */
export function closeOpenedAfterGrace(owner: string): void {
  keepOpenedOf(owner);
  const timer = setTimeout(() => {
    leaving.delete(owner);
    void closeOpenedBy(owner);
  }, LEAVE_GRACE_MS);
  timer.unref();
  leaving.set(owner, timer);
}

/** The agent came back within the grace: it keeps what it opened. */
export function keepOpenedOf(owner: string): void {
  const timer = leaving.get(owner);
  if (timer !== undefined) {
    clearTimeout(timer);
    leaving.delete(owner);
  }
}

/** The task's window, for realm "computer": the realm reads and acts on it alone. */
const WindowPinSchema = z
  .object({ url: z.string().url().optional(), title: z.string().min(1).optional() })
  .refine((pin) => pin.url !== undefined || pin.title !== undefined)
  .optional();

const RealmSchema = z.enum([Realm.COMPUTER, Realm.BROWSER, Realm.TERMINAL]);

export const OPEN_REALM_TOOL: ToolDef = {
  name: ReticleTool.OPEN_REALM,
  description:
    'Open a realm as a session, and answer with its sessionId. Choose by what you must prove: the page you build is the app\'s own browser session (it sees the network, the state and the source); another application, a system dialog or a file is "computer"; what a command-line program prints is "terminal". realm "computer" joins a desktop application by `app` (with `launch: true` it starts it first); realm "browser" joins the one tab of the person\'s browser whose address holds `match`; realm "terminal" runs `command` (a list of words) and joins it. Only an app the person listed in ~/.reticle/computer-open.json ("open": [...]) is opened, and only a program listed there ("commands": [...]) is run, and a password vault or a sign-in page is never joined. Close it with reticle_close_realm { sessionId } when the task is done; when you leave, what you opened is closed.',
  inputSchema: {
    realm: RealmSchema.describe(
      '"computer" (an app), "browser" (a tab) or "terminal" (a command).',
    ),
    app: z.string().min(1).optional().describe('computer: the app name.'),
    launch: z.boolean().optional().describe('computer: start it first.'),
    window: WindowPinSchema.describe(
      "computer: pin the task's window. url: same origin and path prefix; title: exact or start. Open fails when none matches.",
    ),
    match: z.string().min(1).optional().describe('browser: part of the tab address.'),
    command: z.array(z.string()).optional().describe('terminal: the command, as a list of words.'),
    cwd: z.string().optional().describe('terminal: the folder it runs in.'),
  },
  handler: (deps, args) => openRealm(deps, args),
};

export const CLOSE_REALM_TOOL: ToolDef = {
  name: ReticleTool.CLOSE_REALM,
  description:
    'Close a session that you opened with reticle_open_realm: a desktop application leaves Reticle (the application keeps running), and a tab gets its page security back. A session you did not open is refused; to end one for good, use reticle_session { action: "end" }.',
  // The shared shape: a sessionId of its own, with other bounds, made the merged field contested and
  // joined every member's text into it, 3.6 kB on every turn. close checks for an empty id itself.
  inputSchema: { ...sessionIdShape },
  handler: (deps, args) => closeRealm(deps, args),
};
