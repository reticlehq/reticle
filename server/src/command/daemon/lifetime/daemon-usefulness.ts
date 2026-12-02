/**
 * Whether this daemon has ever been useful to anyone.
 *
 * Reticle is usually registered as a GLOBAL MCP server, so every agent session in every directory
 * spawns it — including the many directories that are not web apps at all. Most profiled projects
 * had no detectable stack, a large share were not even git repositories, and most daemon sessions
 * never called a single tool. Their total uptime was orders of magnitude larger than the work they
 * did.
 *
 * The existing idle-shutdown could never fire on any of it, because its predicate is
 * `!agentConnected && …` and an attached agent keeps `agentConnected` true for the whole editor
 * session. So a daemon sat there, in a directory with no app, doing nothing, holding memory and a
 * port, for as long as the editor stayed open.
 *
 * The rule here is deliberately the most conservative one that still catches that population:
 * a daemon is USELESS only if it has never served a tool call AND no browser has ever connected to
 * it AND nothing is leased from the pool. All three are lifetime facts, not windows — so nothing
 * transient trips it, and a daemon in this state provably holds no recording, baseline or session
 * anybody could lose. When it does shut down, the MCP proxy reconnects and `ensureDaemon` spawns a
 * fresh one on the next call, which is a path already exercised hundreds of times a day.
 */

import { SESSION_LIFECYCLE, STATUS_HOLD_MS } from '@reticlehq/core';

/** Set the first time any tool is dispatched through runTool — the chokepoint every path shares. */
let servedToolCall = false;

export function noteToolCall(): void {
  servedToolCall = true;
}

export function everServedToolCall(): boolean {
  return servedToolCall;
}

/**
 * How long one hold from a setup run keeps the daemon from idling out. `init` renews it on a timer
 * well inside this window for as long as it runs, so a run that dies stops holding within it.
 */
export const SETUP_HOLD_MS = STATUS_HOLD_MS;

/**
 * When a setup run last said it is waiting on this daemon — see STATUS_HOLD_QUERY.
 *
 * `init` starts the daemon and can then wait on the app longer than the idle grace: a cold desktop
 * build, a slow first compile. The daemon counted none of that as activity, idled out
 * (`reticle_daemon_idle_exit`) while init was still waiting for the app to dial it, and the app came
 * up to a closed port.
 */
let setupHeldAt: number | undefined;

export function noteSetupHold(now: number): void {
  setupHeldAt = now;
}

function setupHolding(now: number): boolean {
  return undefined !== setupHeldAt && now - setupHeldAt < SETUP_HOLD_MS;
}

/** When an agent last attached or detached. Undefined until the first one. */
let agentSeenAt: number | undefined;

/** Call on each attach and each detach of an agent. */
export function noteAgentPresence(now: number): void {
  agentSeenAt = now;
}

function agentRecent(now: number): boolean {
  return undefined !== agentSeenAt && now - agentSeenAt < SESSION_LIFECYCLE.DAEMON_AGENT_RECENT_MS;
}

/** Tests only. */
export function resetDaemonUsefulness(): void {
  servedToolCall = false;
  setupHeldAt = undefined;
  agentSeenAt = undefined;
}

interface UsefulnessFacts {
  /** Has any tool been dispatched since this daemon booted? */
  servedToolCall: boolean;
  /** Has any browser session ever connected? */
  everConnected: boolean;
  /** Active pool leases — a lease means somebody is mid-flight even with no session yet. */
  activeLeases: number;
}

/**
 * True when the daemon has done nothing for anyone and has nothing to lose by exiting.
 *
 * Every clause is a LIFETIME fact. "No tool call in the last five minutes" would fire on a thinking
 * pause; "no tool call ever" cannot.
 */
export function isUselessDaemon(facts: UsefulnessFacts): boolean {
  return !facts.servedToolCall && !facts.everConnected && 0 === facts.activeLeases;
}

/** The little of SessionManager the idle predicate reads — structural, so a fake needs two methods. */
interface IdleSessions {
  count(): number;
  everConnected(): boolean;
}

/** The little of BrowserPool it reads. */
interface IdlePool {
  activeCount(): number;
}

/**
 * The daemon's whole "is anything happening" question.
 *
 * Two ways to be idle. The original — nobody attached, nothing connected. And the one that was
 * missing: an agent IS attached but this daemon has never served a tool call and no browser has ever
 * connected to it. `agentConnected` stays true for an entire editor session, so without the second
 * clause the shutdown watcher could never fire on the many daemons that spawn in a directory with
 * no app and sit there for the length of an editor session.
 */
export function buildIdlePredicate(
  agentConnected: () => boolean,
  sessions: IdleSessions,
  pool: IdlePool,
  now: () => number = () => Date.now(),
  /** A control panel reads the run: the person is watching, so the daemon stays (hook-stream.ts). */
  panelOpen: () => boolean = () => false,
): () => boolean {
  // An agent that attached recently counts as attached: see DAEMON_AGENT_RECENT_MS.
  return () =>
    !panelOpen() &&
    !setupHolding(now()) &&
    (!(agentConnected() || agentRecent(now())) ||
      isUselessDaemon({
        servedToolCall: everServedToolCall(),
        everConnected: sessions.everConnected(),
        activeLeases: pool.activeCount(),
      })) &&
    0 === sessions.count() &&
    0 === pool.activeCount();
}
