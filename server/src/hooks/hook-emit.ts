/**
 * Turning what just happened inside the daemon into what Reticle says happened.
 *
 * A separate file from the dispatcher on purpose. The mapping from an internal object to a public
 * payload is the part that has to stay stable while the internals move, and keeping it beside the
 * call sites would make every change to a result shape look like a change to the contract. Here,
 * a field disappearing from a result is a visible edit to a mapping rather than a silent one.
 *
 * Every function is fire-and-forget and returns `void`: these are called from the verdict path, and
 * the bus's promise — that a hook cannot break or slow a verification — is only true if the code
 * feeding it makes the same promise.
 */

import { HookEvent } from '@reticlehq/core/hooks';
import { AgentPlanSchema, AskSpecSchema, ReticleCommand } from '@reticlehq/core';
import { emitHook } from './hook-bus.js';

/** The fields of a tool result this mapping reads. Everything is optional; results vary by tool. */
interface ResultFacts {
  sessionId?: unknown;
  url?: unknown;
  verifiedReason?: unknown;
  because?: unknown;
}

const str = (value: unknown): string | undefined =>
  'string' === typeof value && value.length > 0 ? value : undefined;

/** Read once per emit so a payload's `at` is the moment it happened, not the moment it was written. */
const nowIso = (): string => new Date().toISOString();

/**
 * The project this happened in.
 *
 * Read from the daemon's own resolved project rather than passed down through every call site.
 * Absent is normal and correct: a session driven outside a wired project has no project id, and
 * inventing one would make a consumer's grouping wrong in a way they could not detect.
 */
let currentProjectId: string | undefined;

/** Told once at daemon start; there is no per-call plumbing for something that does not change. */
export function setHookProjectId(projectId: string | undefined): void {
  currentProjectId = projectId;
}

const withProject = <T extends object>(payload: T): T & { projectId?: string } =>
  currentProjectId === undefined ? payload : { ...payload, projectId: currentProjectId };

/** A verdict landed, in the protocol's own four-valued words. */
export function emitVerdictHook(
  toolName: string,
  result: Record<string, unknown>,
  verified: string,
  sessionId?: string,
): void {
  const facts = result as ResultFacts;
  // The RESOLVED session wins over anything the result happens to echo. The dispatcher knows which
  // session it actually drove; a result's own field is whatever that tool chose to include.
  const session = sessionId ?? str(facts.sessionId);
  emitHook(
    withProject({
      event: HookEvent.VERDICT,
      at: nowIso(),
      tool: toolName,
      verified,
      ...(str(facts.because) === undefined ? {} : { because: str(facts.because) }),
      ...(session === undefined ? {} : { sessionId: session }),
      ...(str(facts.url) === undefined ? {} : { url: str(facts.url) }),
    }),
  );
}

/** One defect. The caller has already decided this is a defect and whether it is a repeat. */
export function emitBugFoundHook(
  toolName: string,
  bug: { kind: string; source?: string | undefined },
  extra: {
    repeat: boolean;
    fingerprint?: string | undefined;
    route?: string | undefined;
    sessionId?: string | undefined;
  },
): void {
  emitHook(
    withProject({
      event: HookEvent.BUG_FOUND,
      at: nowIso(),
      kind: bug.kind,
      repeat: extra.repeat,
      tool: toolName,
      ...(bug.source === undefined ? {} : { source: bug.source }),
      ...(extra.fingerprint === undefined ? {} : { fingerprint: extra.fingerprint }),
      ...(extra.route === undefined ? {} : { route: extra.route }),
      ...(extra.sessionId === undefined ? {} : { sessionId: extra.sessionId }),
    }),
  );
}

/** A browser session attached or detached. */
export function emitSessionHook(
  kind: typeof HookEvent.SESSION_STARTED | typeof HookEvent.SESSION_ENDED,
  session: { id: string; url?: string | undefined; runtime?: string | undefined },
): void {
  emitHook(
    withProject({
      event: kind,
      at: nowIso(),
      sessionId: session.id,
      ...(session.url === undefined ? {} : { url: session.url }),
      ...(session.runtime === undefined ? {} : { runtime: session.runtime }),
    }),
  );
}

/**
 * A sync cycle finished, including the ones that moved nothing.
 *
 * `runsPushed: 0, ok: true` is the common and useful case: from outside, "nothing changed" and
 * "sync has been broken since Tuesday" are indistinguishable without it.
 */
export function emitSyncHook(report: {
  runsPushed: number;
  ok: boolean;
  error?: string | undefined;
}): void {
  emitHook(
    withProject({
      event: HookEvent.SYNC_COMPLETED,
      at: nowIso(),
      runsPushed: report.runsPushed,
      ok: report.ok,
      ...(report.error === undefined ? {} : { error: report.error }),
    }),
  );
}

/** A step's text is at most this long: it is one line on the control panel. */
const STEP_TEXT_MAX = 120;
/** Actions whose `args.text` is a key name, safe to show. Every other action's text may be typed input. */
const KEY_ACTIONS: ReadonlySet<string> = new Set(['press']);

const clip = (text: string): string =>
  text.length <= STEP_TEXT_MAX ? text : `${text.slice(0, STEP_TEXT_MAX - 1)}…`;

/**
 * What a step does, in a few words, from the tool's arguments: the action and the target's own name.
 *
 * NEVER a typed value: `fill`, `type` and `insertText` carry what the person or the agent typed,
 * which can be a password, so their `args` are not read. A pressed key's name is safe and is shown.
 */
export function stepText(tool: string, args: Record<string, unknown>): string {
  const steps = args['steps'];
  if (Array.isArray(steps)) {
    return `${String(steps.length)} steps`;
  }
  const action = str(args['action']) ?? tool;
  const target = args['target'];
  let what: string | undefined;
  if ('object' === typeof target && target !== null) {
    const t = target as Record<string, unknown>;
    what = str(t['text']) ?? str(t['name']) ?? str(t['label']) ?? str(t['testid']);
  }
  const inner = args['args'];
  const key =
    KEY_ACTIONS.has(action) && 'object' === typeof inner && inner !== null
      ? str((inner as Record<string, unknown>)['text'])
      : undefined;
  if (what !== undefined) {
    return clip(`${action} "${what}"`);
  }
  if (key !== undefined) {
    return clip(`${action} ${key}`);
  }
  const ref = str(args['ref']);
  return clip(ref === undefined ? action : `${action} ${ref}`);
}

/** The agent takes a step (an action tool), with the why it gave. */
export function emitStepHook(
  tool: string,
  args: Record<string, unknown>,
  session: { id?: string | undefined; url?: string | undefined },
  agent?: string,
): void {
  const why = str(args['why']);
  emitHook(
    withProject({
      event: HookEvent.STEP,
      at: nowIso(),
      tool,
      text: stepText(tool, args),
      ...(why === undefined ? {} : { why: clip(why) }),
      ...(session.id === undefined ? {} : { sessionId: session.id }),
      ...(session.url === undefined ? {} : { url: session.url }),
      ...(agent === undefined ? {} : { agent }),
    }),
  );
}

/** The agent asked the person something. */
export function emitAskHook(
  ask: { askId: string; question: string; kind: string; options: readonly string[] },
  sessionId?: string,
): void {
  emitHook(
    withProject({
      event: HookEvent.ASK,
      at: nowIso(),
      askId: ask.askId,
      question: ask.question,
      kind: ask.kind,
      options: [...ask.options],
      ...(sessionId === undefined ? {} : { sessionId }),
    }),
  );
}

/** The agent said the steps of its plan. */
export function emitPlanHook(steps: readonly string[], sessionId?: string): void {
  emitHook(
    withProject({
      event: HookEvent.PLAN,
      at: nowIso(),
      steps: steps.map(clip),
      ...(sessionId === undefined ? {} : { sessionId }),
    }),
  );
}

/** Whose turn it is changed. */
export function emitTurnHook(state: string, text?: string, sessionId?: string): void {
  emitHook(
    withProject({
      event: HookEvent.TURN,
      at: nowIso(),
      state,
      ...(text === undefined ? {} : { text: clip(text) }),
      ...(sessionId === undefined ? {} : { sessionId }),
    }),
  );
}

/**
 * A HUD view the session pushed, said on the bus when it is an ask or a plan: the control panel
 * shows both from there, whatever realm the session is in. Anything else is a picture for one tab.
 */
export function hudViewHook(name: string, args: object, sessionId: string): void {
  if (ReticleCommand.ASK === name) {
    const askId = (args as Record<string, unknown>)['askId'];
    const spec = AskSpecSchema.safeParse(args);
    if ('string' === typeof askId && spec.success) {
      emitAskHook(
        {
          askId,
          question: spec.data.question,
          kind: spec.data.kind,
          options: spec.data.options ?? [],
        },
        sessionId,
      );
    }
    return;
  }
  if (ReticleCommand.AGENT_PLAN === name) {
    const plan = AgentPlanSchema.safeParse(args);
    if (plan.success) {
      emitPlanHook(plan.data.steps, sessionId);
    }
  }
}
