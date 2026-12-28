/**
 * Reticle's own tool surface, handed to the harness.
 *
 * The harness drives exactly what an agent drives — same definitions, same dispatcher, same session.
 * There is no private path into the engine, and that is a design rule rather than an implementation
 * detail: the moment the harness needs something the tool surface does not expose, the tool surface
 * is missing a tool and THAT is the bug. Every capability a harness run proves is one a user's own
 * agent can reach.
 */

import { z } from 'zod';
import {
  AppRuntime,
  ConsequenceKind,
  NetInitiator,
  PredicateKind,
  ReticleTool,
  type DrivenBy,
} from '@reticlehq/core';
import { TOOLS, type ToolDef, type ToolDeps } from './tools.js';
import { runTool } from './invoke-tool.js';
import { TOOL_SURFACE, filterTools } from './tool-surface.js';
import { withTimeout } from '@/features/harness/with-timeout.js';
import { runDrivenBy } from '@/hooks/driven-by.js';
import { noteDriveStep } from '@/features/harness/drive-runs.js';
import type { HarnessTool, HarnessToolset } from '@/features/harness/harness.js';

/**
 * The two tools the harness is given beyond the advertised surface.
 *
 * Recording is what makes a drive worth paying for twice: a journey the model drove and SAVED
 * replays deterministically for a few hundred tokens on every future run, and one it merely drove
 * has to be re-driven by a model every time. Both sit in the extended surface, reachable by an agent
 * only through a discovery hop — and a hop the model has to take on every journey is a hop it will
 * sometimes skip, which silently turns the cheap path off.
 */
/**
 * Beyond the default surface, the tools a drive cannot do its job without.
 *
 * RECORD and FLOW_SAVE are how a drive keeps what it drove. FLOW_REPLAY is how it avoids driving
 * the same thing twice — it was absent, so a driver handed a plan full of already-recorded journeys
 * had no way to run one, and every run paid a model to rediscover what was on disk.
 */
const HARNESS_EXTRA_TOOLS: readonly string[] = [
  ReticleTool.RECORD,
  ReticleTool.FLOW_SAVE,
  ReticleTool.FLOW_REPLAY,
  // A goal below the fold stayed `unknown` on a drive told to scroll to it: nothing it was offered
  // could scroll. This one brings an element into view by the same query a find uses.
  ReticleTool.SCROLL_TO,
];

/**
 * The one deliberate subtraction.
 *
 * `reticle_feedback` exists so a human's agent can tell us what is missing. A model driving in a loop
 * will report its own confusion as a product defect at a rate that would drown the channel it is
 * meant to protect.
 */
const HARNESS_EXCLUDED: ReadonlySet<string> = new Set([ReticleTool.FEEDBACK]);

/**
 * All a locked (remote) drive may run: reading and driving the one tab it was given, and keeping or
 * replaying what it drove there. Nothing that lists other tabs, opens a browser, spends the local
 * model, deletes saved work or sends a picture the person did not ask to send.
 */
const REMOTE_TOOLS: ReadonlySet<string> = new Set([
  ReticleTool.LOOK,
  ReticleTool.SNAPSHOT,
  ReticleTool.QUERY,
  ReticleTool.INSPECT,
  ReticleTool.NAVIGATE,
  ReticleTool.REFRESH,
  ReticleTool.ACT,
  ReticleTool.ACT_AND_WAIT,
  ReticleTool.ACT_SEQUENCE,
  ReticleTool.OBSERVE,
  ReticleTool.WAIT_FOR,
  ReticleTool.WAIT_READY,
  ReticleTool.SCROLL_TO,
  ReticleTool.ASSERT,
  ReticleTool.NETWORK,
  ReticleTool.CONSOLE,
  ReticleTool.STATE,
  ReticleTool.RECORD,
  ReticleTool.FLOW_SAVE,
  ReticleTool.FLOW_REPLAY,
  ReticleTool.RUN,
]);

/**
 * What a drive the platform plans in the person's apps may run: what a remote drive may, plus opening
 * and closing an app through the computer realm. The person's open list still decides which apps.
 */
const REALM_TOOLS: ReadonlySet<string> = new Set([
  ...REMOTE_TOOLS,
  ReticleTool.OPEN_REALM,
  ReticleTool.CLOSE_REALM,
]);

/** What such a drive is shown: open an app, read it, act in it, check it, close it. */
const REALM_ADVERTISED: readonly string[] = [
  ReticleTool.OPEN_REALM,
  ReticleTool.CLOSE_REALM,
  ReticleTool.SNAPSHOT,
  ReticleTool.QUERY,
  ReticleTool.ACT,
  ReticleTool.ACT_AND_WAIT,
  ReticleTool.ASSERT,
];

/**
 * Parameters the model is never asked for, because the harness supplies them.
 *
 * `sessionId` is pinned by the run: `invoke` stamps it on every call so a drive that leased one tab
 * cannot have a tool resolve a different one. Advertising it therefore buys nothing and costs twice —
 * the same paragraph of prose on every tool on EVERY turn, and a parameter the model can get wrong
 * in the one place where being wrong means a verdict about the wrong tab.
 */
const INJECTED_PARAMS: ReadonlySet<string> = new Set(['sessionId']);

/**
 * How long one tool call may take before the drive gives up on it.
 *
 * The engine puts no bound on tool execution and it is right not to: it does not know what its caller
 * can afford. The harness does. A wedged browser — a Chromium that stops answering CDP, a page in an
 * infinite layout loop — hangs the call that touches it, and a hung call holds the leased context
 * exactly like a stalled model turn does.
 *
 * A BACKSTOP, not a policy, and deliberately far above any real call: a crawl drives every control on
 * a page and legitimately takes minutes on a large app, so a tight bound here would not catch a
 * wedge, it would manufacture one.
 */
const TOOL_TIMEOUT_MS = 300_000;

/** What the MCP SDK passes zod's own converter, restated so the two surfaces cannot drift apart. */
const MCP_SCHEMA_OPTIONS = { target: 'draft-7', io: 'input' } as const;

/** Convert one tool's zod shape into the JSON Schema the model wire wants. */
function toHarnessTool(tool: ToolDef, namesSession = false): HarnessTool {
  // A drive in the person's apps names the app session of each call: no tab is pinned for it.
  const asked = Object.fromEntries(
    Object.entries(tool.inputSchema).filter(([name]) => namesSession || !INJECTED_PARAMS.has(name)),
  );
  return {
    name: tool.name,
    description: tool.description,
    /*
     * The SAME conversion the MCP layer hands an agent — options included.
     *
     * Not a detail: `reticle_act_and_wait`'s `until` is a RECURSIVE predicate (and/or/not nest), and
     * inlining a recursive schema is impossible, so a converter told not to emit `$ref` quietly
     * degrades that one parameter to `any`. The model would then be guessing the shape of the single
     * argument that decides whether a drive proves anything. Definitions and refs are what every
     * agent driving Reticle over MCP already reads.
     */
    inputSchema: z.toJSONSchema(z.object(asked), MCP_SCHEMA_OPTIONS),
  };
}

export interface ReticleToolsetOptions {
  /** Pinned session, so a drive works the tab it opened rather than whichever one resolves. */
  sessionId?: string;
  /** Restrict to these names. Defaults to the advertised surface plus the recording pair. */
  only?: readonly string[];
  /** Stamped on every action this drive journals, so its verdicts fold into a run of their own. */
  drivenBy?: DrivenBy;
  /** The person's own request: the only text that lets the drive press an outward control. */
  asked?: string;
  /** The pinned session wins over any a call names: a remote caller never reaches another tab. */
  locked?: boolean;
  /**
   * A drive the platform plans in the person's apps: the remote tools plus opening and closing an
   * app, with no tab pinned, so each call names the app session it opened.
   */
  realms?: boolean;
}

/**
 * Bind the live tool surface to a set of dependencies.
 *
 * `deps` is the daemon's own dependency bag — the same one the MCP layer dispatches with — so a
 * harness drive and an agent drive are indistinguishable from inside the engine. That is what makes
 * a harness run a measurement of the product rather than of a test harness.
 */
export function reticleToolset(
  deps: ToolDeps,
  options: ReticleToolsetOptions = {},
): HarnessToolset {
  const usable = TOOLS.filter(
    (tool) =>
      !HARNESS_EXCLUDED.has(tool.name) &&
      (true !== options.locked || REMOTE_TOOLS.has(tool.name)) &&
      (true !== options.realms || REALM_TOOLS.has(tool.name)),
  );
  /**
   * Everything callable, whether or not it is advertised. `reticle_run` dispatches against this, so
   * trimming the ADVERTISED list never trims what a drive can reach.
   */
  const byName = new Map(usable.map((tool) => [tool.name, tool]));

  const only = options.only ?? (true === options.realms ? REALM_ADVERTISED : undefined);
  const advertised =
    only === undefined
      ? [
          ...filterTools([...usable], TOOL_SURFACE.DEFAULT),
          ...usable.filter((tool) => HARNESS_EXTRA_TOOLS.includes(tool.name)),
        ]
      : usable.filter((tool) => only.includes(tool.name));

  return {
    tools: advertised.map((tool) => toHarnessTool(tool, true === options.realms)),
    async invoke(name, args) {
      const [target, targetArgs] =
        ReticleTool.RUN === name ? [asName(args['tool']), asArgs(args['args'])] : [name, args];
      const tool = target === undefined ? undefined : byName.get(target);
      if (tool === undefined) {
        // Answered rather than thrown: a model that asked for a name it cannot call needs the live
        // list, and this is the same recovery the MCP surface gives an agent that does the same.
        return { error: `unknown tool ${target ?? name}`, available: [...byName.keys()] };
      }
      const pinned = pinSession(
        options.drivenBy === undefined ? targetArgs : requestMustSucceed(targetArgs),
        options.sessionId,
        true === options.locked,
      );
      const scoped = isDesktopSession(deps, pinned['sessionId'])
        ? desktopBackendClaims(pinned)
        : pinned;
      const drivenBy = options.drivenBy;
      if (drivenBy !== undefined) {
        noteDriveStep(drivenBy.harness, tool.name);
      }
      return withTimeout(
        drivenBy === undefined
          ? runTool(tool, deps, scoped)
          : runDrivenBy(drivenBy, () => runTool(tool, deps, scoped), options.asked),
        TOOL_TIMEOUT_MS,
        `${tool.name} never returned`,
      );
    },
  };
}

/**
 * A request the Harness declares must succeed (`ok: true`) unless its claim names a status or a cancellation. A net
 * claim with no status is met by any answer, so a sign-in whose `POST /api/login` came back 401 was
 * counted as a check that held. Applied to the top-level claim of a wait or an assert.
 */
export function requestMustSucceed(args: Record<string, unknown>): Record<string, unknown> {
  const out = { ...args };
  for (const key of ['until', 'predicate']) {
    const claim = args[key];
    if ('object' !== typeof claim || null === claim) {
      continue;
    }
    const p = claim as Record<string, unknown>;
    const namesOutcome =
      undefined !== p['status'] || undefined !== p['ok'] || true === p['cancelled'];
    if (PredicateKind.NET === p['kind'] && !namesOutcome) {
      out[key] = { ...p, ok: true };
    }
  }
  return out;
}

/**
 * Stamp the drive's own session onto a call.
 *
 * Without it a drive that opened one tab can have a tool resolve a DIFFERENT one — and a verdict
 * about the wrong tab is the false green this product exists to prevent, arriving through our own
 * front door. An explicit `sessionId` in the arguments wins: `reticle_sessions` hands the model real
 * ids, and silently overwriting one would make a deliberate cross-tab call lie about which tab it
 * read.
 */
export function pinSession(
  args: Record<string, unknown>,
  sessionId: string | undefined,
  locked = false,
): Record<string, unknown> {
  if (sessionId === undefined || (!locked && 'sessionId' in args)) {
    return args;
  }
  return { ...args, sessionId };
}

/** The HTTP methods a "saves" or "updates" claim names: a write to the app's backend. */
const MUTATING_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isDesktopSession(deps: ToolDeps, sessionId: unknown): boolean {
  try {
    const runtime = deps.sessions.resolve(
      'string' === typeof sessionId ? sessionId : undefined,
    ).runtime;
    return AppRuntime.ELECTRON === runtime || AppRuntime.TAURI === runtime;
  } catch {
    return false;
  }
}

/**
 * A desktop app's backend is its IPC: a claim that the app writes to its backend means that call.
 *
 * Reported from a chat-requested drive of a Tauri app: the platform claimed a POST for Add, the app
 * made the same write as `ipc://add_todo` (200), and the step was graded `no`. Only a MUTATING method
 * is read this way; a read, an unbound request and every other kind keep their meaning.
 */
export function desktopBackendClaims(args: Record<string, unknown>): Record<string, unknown> {
  const rewrite = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(rewrite);
    }
    if ('object' !== typeof value || null === value) {
      return value;
    }
    const record = value as Record<string, unknown>;
    const method = record['method'];
    const ipc =
      ConsequenceKind.NET === record['kind'] &&
      'string' === typeof method &&
      MUTATING_METHODS.has(method.toUpperCase());
    return Object.fromEntries(
      Object.entries(record).map(([key, inner]) => [
        key,
        ipc && 'method' === key ? NetInitiator.IPC : rewrite(inner),
      ]),
    );
  };
  return rewrite(args) as Record<string, unknown>;
}

function asName(value: unknown): string | undefined {
  return 'string' === typeof value && value.length > 0 ? value : undefined;
}

function asArgs(value: unknown): Record<string, unknown> {
  return 'object' === typeof value && null !== value && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
