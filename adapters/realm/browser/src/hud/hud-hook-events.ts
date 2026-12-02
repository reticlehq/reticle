/**
 * The daemon's hook events (`@reticlehq/core/hooks`) as the control panel's events. Pure.
 *
 * The panel follows a run in every realm from the same public stream anything else may read: a
 * step names where it happens by its session's address, so one panel shows a browser step, a step
 * in an application and a command, each with its place.
 */
import { HookEvent, HookPayloadSchema } from '@reticlehq/core/hooks';
import { HudSession, StepRealm, StepResult, type HudEvent, type StepPlace } from './hud-state.js';

/** The protocol's four verdict words, as a step's result. */
const VERDICT_RESULT: Record<string, StepResult> = {
  yes: StepResult.PASS,
  no: StepResult.FAIL,
  unknown: StepResult.NONE,
  'no-fault': StepResult.NONE,
};

const SESSION_STATES: ReadonlySet<string> = new Set(Object.values(HudSession));

const str = (value: unknown): string | undefined =>
  'string' === typeof value && 0 < value.length ? value : undefined;

/** The schemes of a session's address that are not a page: an application, a command line. */
const APP_SCHEME = 'app:';
const TERMINAL_SCHEME = 'terminal:';

/** Where a session is, from its address: "Notes" for `app://Notes/`, "localhost:3000/checkout" for a page. */
export function placeOf(url: string | undefined): StepPlace | undefined {
  if (url === undefined) {
    return undefined;
  }
  try {
    const parsed = new URL(url);
    if (APP_SCHEME === parsed.protocol) {
      return {
        realm: StepRealm.COMPUTER,
        where: decodeURIComponent(parsed.hostname || parsed.pathname),
      };
    }
    if (TERMINAL_SCHEME === parsed.protocol) {
      return {
        realm: StepRealm.TERMINAL,
        where: decodeURIComponent(parsed.pathname || parsed.hostname),
      };
    }
    const path = '/' === parsed.pathname ? '' : parsed.pathname;
    return { realm: StepRealm.BROWSER, where: `${parsed.host}${path}` };
  } catch {
    return undefined;
  }
}

/**
 * One hook payload as the panel's events: none for an event the panel does not show.
 *
 * Read through the contract (`HookPayloadSchema`), not by key: the panel once read raw keys, so a
 * field the server renamed would have emptied the panel while every test, each with its own
 * hand-written payload, stayed green. A payload that is not the contract shows nothing.
 */
export function hudEventsFromHook(payload: unknown, now: number): HudEvent[] {
  const parsed = HookPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    return [];
  }
  const p = parsed.data;
  switch (p.event) {
    case HookEvent.STEP: {
      const place = placeOf(p.url);
      return [
        {
          type: 'step',
          text: p.text,
          now,
          ...(p.why === undefined ? {} : { why: p.why }),
          ...(place === undefined ? {} : { place }),
          ...(p.sessionId === undefined ? {} : { sessionId: p.sessionId }),
        },
      ];
    }
    case HookEvent.VERDICT: {
      const result = VERDICT_RESULT[p.verified];
      return result === undefined ? [] : [{ type: 'effect', text: p.because ?? '', result }];
    }
    case HookEvent.ASK:
      return [
        {
          type: 'ask',
          ask: { askId: p.askId, question: p.question, kind: p.kind, options: p.options },
        },
      ];
    case HookEvent.PLAN:
      return 0 === p.steps.length ? [] : [{ type: 'plan', steps: p.steps, now }];
    case HookEvent.TURN:
      return SESSION_STATES.has(p.state)
        ? [{ type: 'session', state: p.state as HudSession, now }]
        : [];
    default:
      return [];
  }
}

/** The hook payloads, routed to the agent each belongs to. */
export interface RoutedEvents {
  /** The agent's run the events belong to; undefined when the stream names no agent. */
  key: string | undefined;
  events: HudEvent[];
}

/**
 * Which agent a payload belongs to. A step and a verdict name their agent; an ask, a plan and a turn
 * name only their session, so the router learns each session's agent from its steps. One agent's
 * run can cross sessions (a page, then an application): it is keyed by the agent, not the session.
 */
export class HookRouter {
  readonly #agentOf = new Map<string, string>();

  route(payload: unknown, now: number): RoutedEvents {
    const events = hudEventsFromHook(payload, now);
    if ('object' !== typeof payload || null === payload) {
      return { key: undefined, events };
    }
    const p = payload as Record<string, unknown>;
    const agent = str(p['agent']);
    const session = str(p['sessionId']);
    if (agent !== undefined && session !== undefined) {
      this.#agentOf.set(session, agent);
    }
    return {
      key: agent ?? (session === undefined ? undefined : this.#agentOf.get(session)),
      events,
    };
  }
}
