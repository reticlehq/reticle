// What a tool call's arguments become before `runTool` dispatches them: checked for size, pinned to
// the session the call resolved, and the agent's `why` shown on the page.
import { NARRATION_WHY, TRANSPORT_LIMITS, asString } from '@reticlehq/core';
import type { Session } from '@/portal/session/session.js';
import { SESSION_ID_ARG } from './tools-helpers.js';
import type { ToolDeps } from './tool-kit.js';

/**
 * The name of the first argument whose string value exceeds the transport bound, if any.
 *
 * One level of nesting is searched because that is where callers put payloads — `reticle_act`'s
 * `args.value`, and the fuzz's own `huge-string` shape. Deeper recursion would cost more than it
 * buys: the failure is a single huge string, not a deeply nested structure of small ones.
 */
export function firstOversizedArg(args: Record<string, unknown>): string | undefined {
  const tooLong = (value: unknown): boolean =>
    'string' === typeof value && value.length > TRANSPORT_LIMITS.MAX_STRING_LENGTH;
  for (const [key, value] of Object.entries(args)) {
    if (tooLong(value)) {
      return key;
    }
    if ('object' === typeof value && null !== value && !Array.isArray(value)) {
      for (const [inner, nested] of Object.entries(value as Record<string, unknown>)) {
        if (tooLong(nested)) {
          return `${key}.${inner}`;
        }
      }
    }
  }
  return undefined;
}

/**
 * The args the handler is dispatched with, pinned to the session THIS call resolved.
 *
 * `runTool` resolves the session once and then attributes the whole call to it: the pool lease it
 * refreshes, the health envelope it splices, the tab a ref is recorded as minted in, the project
 * ledger the call lands in, the session a verdict is reported under. The handler was then handed
 * the caller's args untouched, so a call that named no `sessionId` resolved a SECOND time — and a
 * tab that connects in between can win auto-selection on its fresher heartbeat. The action goes to
 * one tab and the answer describes another, which is a verdict about a page that was never driven
 * and reads exactly like a correct one (#983).
 *
 * The wrong-tab ref guard is the sharpest case: it is asked whether the ref belongs to the tab
 * resolution picked, so its permission is only sound if that is also the tab the handler drives.
 *
 * A COPY, never a write into the caller's object. `reticle_run`, the merged families and the
 * programmatic invoker all pass the same record on, and a dispatch decision leaking back into it
 * would outlive this call.
 *
 * Only a GUESSED session is pinned. An explicit id — including one lifted off a sequence step — is
 * passed through exactly as written, so whether a stale id refuses or rebinds stays the resolver's
 * decision; and a tool no session was resolved for (disk-only tools, or nothing connected) is left
 * unscoped, so it answers as it always did.
 */
export function pinnedArgs(
  args: Record<string, unknown>,
  explicitSessionId: string | undefined,
  session: Session | undefined,
): Record<string, unknown> {
  if (explicitSessionId !== undefined || session === undefined) {
    return args;
  }
  return { ...args, [SESSION_ID_ARG]: session.id };
}

/**
 * The agent's `why` for this call, shown under the step beside its pointer before the step runs.
 * Sent as a narration so an older SDK still shows it, as a note. No session: nothing to show it on.
 */
export function announceWhy<Ext>(deps: ToolDeps<Ext>, args: Record<string, unknown>): void {
  const why = asString(args['why'])?.trim();
  if (why === undefined || 0 === why.length) {
    return;
  }
  try {
    deps.sessions
      .resolve(asString(args['sessionId']))
      .pushNarration(why, true, undefined, NARRATION_WHY);
  } catch {
    // no session to show it on; the step itself still runs and answers as usual
  }
}
