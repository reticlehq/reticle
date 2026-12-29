/**
 * Turn what the caller named into a ref: `ref` outright, or `target` via one page query.
 *
 * Split out of act-tools.ts when it crossed the 1000-line cap. Chosen deliberately over the ACT
 * dispatcher, which looks like the more obvious seam and is not: `dispatch-attribution` asserts
 * file-by-file that anything sending an ACT also opens an attribution window, so moving the
 * dispatch out of the file that opens the window would have weakened a real invariant to satisfy a
 * line count. This resolves a TARGET and dispatches only QUERY, so that guard is untouched.
 */
import {
  ReticleCommand,
  SESSION_REF,
  isGlobalPressCall,
  unissuedRefRefusal,
} from '@reticlehq/core';
import type { Session } from '@/portal/session/session.js';
import { SessionReplacedError } from '@/portal/session/page-commands/pending-commands.js';
import { isDocumentGoneError } from '@/portal/session/facts/session-replaced.js';
import {
  awaitDocumentSuccessor,
  type SuccessorClock,
  type SuccessorRegistry,
} from '@/portal/session/session-successor.js';
import { NAVIGATION_FOLLOW_GRACE_MS } from './act-observation.js';
import {
  emptyQueryRefusal,
  normalizeQueryArgs,
  roleTextRefusal,
  targetFieldTypeRefusal,
} from '@/surface/tools/read/query-shape.js';
import { resolveTargetRef, type TargetResolution } from './resolve-target.js';
import { asRecord, asString, asNumber } from '@reticlehq/core';
import { appearanceDecision } from '@reticlehq/engine/window/appearance-budget.js';

/**
 * A press of Escape, Tab, or a modifier shortcut is a document key. Requiring a locator for it
 * forced a snapshot just to name an element the keystroke is not about.
 */
const MISSING_ACT_TARGET =
  'pass `ref` (from reticle_query/reticle_snapshot) or `target` (e.g. { testid } or { role, name }). ' +
  'A press of Escape, Tab, or a modifier shortcut is a document key and needs neither. In a ' +
  'desktop app, any other key goes to a window: pass the ref of the window from ' +
  'reticle_look { action: "page" }.';

/**
 * Resolve an action's element: an explicit `ref`, or a `target` query resolved in the SAME call.
 *
 * Requiring a ref meant every verification paid a `reticle_query` turn first just to learn one
 * string, and the advertised tool surface is re-sent on every turn — measured on the wire, a
 * two-turn verification spent 10,756 of 11,235 tokens on schema and 479 on the actual answers. The
 * lookup still happens; it just stops costing a round trip through the model.
 *
 * `ref` wins when both are given, because it is the more specific instruction and silently
 * preferring the query would act on something the caller did not name.
 *
 * A document-key press (Escape, Tab, a modifier shortcut) is the one action that is not aimed at
 * an element. It resolves to `{ kind: 'global' }` rather than refusing, so dismissing a dialog
 * does not cost a snapshot.
 */
/**
 * How long a named element may take to appear before the step gives up.
 *
 * Matches `act_and_wait`'s own settle budget: a step that waits for its element and then waits for
 * its consequence should not be slow twice for two different reasons.
 */
const DEFAULT_APPEARANCE_MS = 8_000;

export async function resolveActTarget(
  session: Session,
  args: Record<string, unknown>,
  /**
   * How long a named element may take to appear. Passed in rather than read from `args`, because
   * the budget belongs to the CALL and the args here are one STEP of it — reading it from the step
   * silently defaulted every batched step to the full budget while the caller's `timeout_ms: 0`
   * was ignored.
   */
  appearanceMs?: number,
): Promise<TargetResolution> {
  // A ref inside the target object (`target: { ref }`) is the same instruction as a top-level ref.
  // Read as a query it named nothing, and the step failed with "Nothing was searched".
  const ref = asString(args['ref']) ?? asString(asRecord(args['target'])['ref']);
  if (ref !== undefined && ref.length > 0) {
    // Refused here, at the boundary, and never re-read as a `target`: guessing what an arbitrary
    // string meant is the silent re-resolution the stale-ref refusal exists to prevent.
    if (!SESSION_REF.test(ref)) {
      return { kind: 'error', message: unissuedRefRefusal(ref) };
    }
    return { kind: 'ref', ref };
  }
  const target = args['target'];
  if (target === undefined) {
    if (isGlobalPressCall(args)) {
      return { kind: 'global', ref: '' };
    }
    return { kind: 'error', message: MISSING_ACT_TARGET };
  }
  // A ref from a look, given as the target. It is the agent's own explicit ref, not a guess.
  if ('string' === typeof target && SESSION_REF.test(target)) {
    return { kind: 'ref', ref: target };
  }
  // Every query field on `target` must be a string; a serialized regex (`{}`) or number would be
  // dropped by the query and match more elements than the caller asked for (#1777).
  const nonStringField = targetFieldTypeRefusal(target);
  if (nonStringField !== undefined) {
    return { kind: 'error', message: nonStringField.message };
  }
  // Checked before normalizing, which turns `{ role, text }` into a text search (#2326).
  const roleText = roleTextRefusal(asRecord(target));
  if (roleText !== undefined) {
    return { kind: 'error', message: roleText.message };
  }
  const q = normalizeQueryArgs(asRecord(target));
  // A target that names nothing (a CSS string, an empty object) is not sent to the page: there it
  // read as "matched no element", which says the element is gone when nothing was searched.
  const empty = emptyQueryRefusal(q);
  if (empty !== undefined) {
    return { kind: 'error', message: empty.message };
  }
  /*
   * Look again while the step's own budget lasts, instead of once.
   *
   * A batched journey names every step's element up front, and the element a later step acts on
   * often does not exist when the batch is submitted — the modal step 1 opens, the row step 2
   * creates. One query fails those instantly, and that single behaviour is why an agent gives up on
   * batching and pays a model turn per step: snapshot, act, snapshot, act.
   *
   * `appearanceDecision` holds the safety rule and holds it FIRST: zero matches may be waited for,
   * because nothing else could be acted on meanwhile, but MORE THAN ONE is refused immediately and
   * is never waited out. Given time an ambiguous name can resolve to whichever element the race
   * settled on, and that is a coin toss the caller never saw.
   *
   * `budgetMs` of 0 means the caller asked never to wait, and that still holds.
   */
  const budgetMs = Math.max(
    0,
    appearanceMs ?? asNumber(args['timeout_ms']) ?? DEFAULT_APPEARANCE_MS,
  );
  const startedAt = Date.now();
  for (;;) {
    const out = await session.command(ReticleCommand.QUERY, {
      by: q['by'],
      value: q['value'],
      name: q['name'],
      scope: q['scope'],
    });
    if (!out.ok) {
      return { kind: 'error', message: out.error ?? 'target query failed' };
    }
    const elements = asRecord(out.result)['elements'];
    const found = Array.isArray(elements) ? elements : [];
    const decision = appearanceDecision({
      matches: found.length,
      elapsedMs: Date.now() - startedAt,
      budgetMs,
    });
    // One match, or an ambiguity: both are answered by the existing resolver, which already ranks
    // candidates inside its refusal so the next turn needs no snapshot.
    if ('wait' !== decision.do) {
      return resolveTargetRef(found, asRecord(out.result)['hint']);
    }
    await new Promise((resolve) => setTimeout(resolve, decision.waitMs));
  }
}

/** A target resolution, and the session it was answered on. */
export type FollowedTarget = TargetResolution & { session: Session };

/**
 * `resolveActTarget`, following the page when its document is replaced mid-lookup.
 *
 * The lookup is a QUERY, a read, so unlike the act it precedes it is safe to ask again on the
 * session that took over. The act dispatch already follows a replaced session (`dispatchAct`); the
 * lookup did not, and a reconnect landing in that window (seen right after `reticle_navigate` on
 * Next + Turbopack) reached the agent as a bare "session disconnected" (#1245).
 *
 * The ref that comes back belongs to the session that answered, so callers must act on the
 * returned session, never the one they passed in. When no successor can be named within the grace,
 * the original transport error is rethrown: refusing to guess is what `awaitDocumentSuccessor`
 * exists for.
 */
export async function resolveActTargetFollowing(
  sessions: SuccessorRegistry,
  session: Session,
  args: Record<string, unknown>,
  appearanceMs?: number,
  graceMs: number = NAVIGATION_FOLLOW_GRACE_MS,
  clock?: SuccessorClock,
): Promise<FollowedTarget> {
  const now = (): number => (clock ?? { now: () => Date.now() }).now();
  const deadline = now() + graceMs;
  let current = session;
  for (;;) {
    try {
      return { ...(await resolveActTarget(current, args, appearanceMs)), session: current };
    } catch (error: unknown) {
      if (!(error instanceof SessionReplacedError) && !isDocumentGoneError(error)) {
        throw error;
      }
      const next = await awaitDocumentSuccessor(
        sessions,
        current,
        Math.max(0, deadline - now()),
        clock,
      );
      if (null === next) {
        throw error;
      }
      current = next;
    }
  }
}
