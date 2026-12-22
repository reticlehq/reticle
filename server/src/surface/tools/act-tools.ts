/**
 * Action tools — reticle_act and reticle_act_and_wait. Split out of tools.ts to keep that file under
 * the line cap and assembled back into the tool list there via ...ACT_TOOLS; the native-input attempt
 * itself lives in real-input-attempt.ts for the same reason.
 *
 * `reticle_act_sequence` is a sibling file and is assembled by `tools.ts` directly. It used to be
 * re-exported through this list, which made a cycle out of nothing: that file needs `actCommand` from
 * here, and a registry is the right place to collect a definition from.
 */
import { checkWords, runIdOfCall } from '@/judgement/runs/drive-run.js';
import { z } from 'zod';
import { aliasParam } from './args/alias-args.js';
import { resolveSessionWithin } from '@/portal/session/timing/resolve-within.js';
import { WALL_CLOCK } from '@/portal/session/timing/wall-clock.js';
import { timeoutMsSchema } from './args/numeric-bounds.js';
import { captureAct, captureProvedAct, pageOf, wroteSince } from '@/language/flows/replay.js';
import { durableArg, durableOutput, reloadAndRecheck, withDurability } from './act/durable.js';

import {
  ActionType,
  ActionWarning,
  ReticleCommand,
  CaptureLoss,
  DEFAULT_ASSERT_TIMEOUT_MS,
  InputMode,
  Verified,
  VerifiedReason,
  PredicateKind,
  type JournalVerdictEffect,
  checkIntent,
} from '@reticlehq/core';
import { leanActResult, mutatedWithin } from './act/act-view.js';
import { ReticleTool } from '@reticlehq/core';
import { buildReactionReport, summarizeReaction } from '@reticlehq/engine/question/reaction.js';
import { parsePredicate } from '@reticlehq/engine/question/predicate/predicate-parse.js';
import { bodyClauseRefusal } from '@reticlehq/engine/evidence/body-capture-remedy.js';
import { causalSummary } from '@/judgement/capsule/causal-summary.js';
import { findContradictions } from '@reticlehq/engine/disagreement/contradictions.js';
import { crashedRuleNotes } from '@reticlehq/engine/disagreement/contradiction-folds.js';
import { gapsForAction } from '@reticlehq/engine/evidence/instrumentation-gaps.js';
import { engineBlindSpotsOutput, withGapNovelty } from './gap-novelty.js';
import { noteSessionGaps } from '@reticlehq/engine/evidence/gap-ledger.js';
import { isChangeUndeclared } from '@reticlehq/engine/evidence/undeclared-change.js';
import { intentDebt, ledgerFor } from '@/memory/intent/open-intents.js';
import {
  dischargeInlineIntent,
  inlineVerdictId,
  linkInlineIntent,
} from '@/memory/intent/inline-intent.js';
import { declaresState } from '@reticlehq/engine/question/predicate/predicate-asks.js';
import { isStateUnwatched } from '@reticlehq/engine/evidence/blind-spots.js';
import { hiddenMatchNote } from '@reticlehq/engine/evidence/already-true.js';
import { inFlightRequestLabels, repeatedRequestLabels } from './act/settle-in-flight.js';
import { awaitShownMatch, evaluateAfterAct, finishAfterMatch } from './act/after-match.js';
import { noteProved } from './act/proved-controls.js';
import { decideVerified, withDeclinedDialog } from '@reticlehq/engine/evidence/verified.js';
import { buildHonestyBlock, honestyForVerdict } from '@reticlehq/engine/evidence/honesty.js';
import {
  declaredExpectations,
  declaresBodyIndependentChannel,
  namedReactions,
  provedConsequences,
} from '@reticlehq/engine/question/declared.js';
import { describeWaitTarget, namedNetIsInFlight } from '@reticlehq/engine/evidence/unsettled.js';
import { saveFailedAssertCapsule } from './act-capsule.js';
import { blastRadius, buildDivergenceCapsule, wireCapsule } from '@/judgement/capsule/capsule.js';
import { predicateToExpectedLinks } from '@reticlehq/engine/question/predicate/predicate-to-links.js';
import {
  absenceBlindSpotNote,
  buildCoverageStatement,
  canvasPaintSpots,
  blindSpotsFromState,
  failingClauseReadsLostChannel,
  restsOnCompleteWindow,
  transportGapNote,
  Coverage,
  impeachesCapture,
} from '@reticlehq/engine/evidence/blind-spots.js';
import { acceptedWriteLabels } from '@reticlehq/engine/evidence/accepted-write.js';
import { unreadWriteLabels, unreadWriteReason } from '@reticlehq/engine/evidence/unread-outcome.js';
import {
  waitForPredicate,
  provenExpectedLinks,
  PredicateSchema,
} from '@reticlehq/engine/question/predicate/predicate.js';
import { sessionVerdictFacts } from '@/portal/session/session-verdict-facts.js';
import { currentOf, healthEnvelope, refuseIfThrottled } from '@/portal/session/session-health.js';
import {
  pausedShortCircuit,
  pausedOutputShape,
  withControl,
  PAUSED_NO_VERDICT,
} from '@/portal/session/control-envelope.js';
import { asNumber, asRecord, asString } from '@reticlehq/core';
import { sourceOf } from './tools-helpers.js';
import { confirmedByDeclaration, ownConsent } from './act/act-danger.js';
import { dispatchAct, preflightAct } from './act/act-preflight.js';
import {
  actInconclusive,
  checkNet,
  followLostObservation,
  NAVIGATION_FOLLOW_GRACE_MS,
} from './act/act-observation.js';
import { type ToolDef, intentArg, sessionIdShape, whyShape } from './tool-kit.js';
import { actCommand, tryRealInput } from './act-command.js';
import { verdictIntentGap } from '@reticlehq/engine/evidence/verdict-intent-gap.js';
import { asActionType, gradeOf } from './act/act-helpers.js';
import { resolveActTargetFollowing } from './act/act-target.js';
import { hiddenTargetField } from './act/resolve-target.js';
import { screenRequestFindings, withAdvisories } from './act/screen-request.js';
import { gradeOfPredicate } from './assert/assert-grade.js';
import { readAlreadyTrueOrUnknown } from './act/already-true.js';
import { engineBlindSpotsField, noteSourceSeen, sdkView } from '@/portal/session/recorded-gaps.js';
/**
 * The action vocabulary, derived from ActionType — never retyped: a hand-copied list once omitted
 * blur, upload and drag. The schema refuses an unknown action before any session is resolved.
 */
const ACTION_TYPE_VALUES = Object.values(ActionType);
const actionTypeEnum = z.enum(ACTION_TYPE_VALUES as [string, ...string[]]);

export const ACT_TOOLS: ToolDef[] = [
  {
    name: ReticleTool.ACT,
    example: { ref: 'e42', action: 'fill', args: { value: 'hello' } },
    description:
      'Act WITHOUT checking the result — if the action is supposed to cause something, use reticle_act_and_wait { until } and get the verdict in the same call. This tool returns immediately with a `since` cursor; observe the reaction yourself with reticle_observe. Use it for actions with no observable consequence to assert (focus, hover, scrollIntoView, a fill you are about to submit). One action against a ref: click|dblclick|hover|focus|fill|type|clear|select|check|uncheck|submit|press|scrollIntoView|insertText|paste|window. Carries effect:{dispatched,targetMatched,visible,enabled,focusMoved,valueChanged,domMutatedWithin,occluded,occludedBy,scrolledIntoView} to tell "action missed" from "app didn\'t react"; dispatched=landed, settled=a real frame flushed, and a settle timeout never fails the tool. Fields at their uninformative default are OMITTED so a clean action collapses to its consequence: an absent dispatched/targetMatched/visible/enabled means true, an absent occluded/scrolledIntoView/valueChanged/defaultPrevented means false, an absent focusMoved/occludedBy means null. occluded=true means the click point is covered by another element (a real user could not click it) — synthetic dispatch still delivered the event; scrolledIntoView=true means an off-viewport target was scrolled in first. effect.alreadyAtValue=true (check/uncheck only) means the box already read as the requested state, so NOTHING was dispatched and the app was never told — the DOM property is not evidence the application holds that value, so assert the app\'s own state (a signal, a request, a derived control), not the box. inputMode is "real" (native CDP, no synthetic effect block) or "synthetic"; clicks default to the occlusion-honest synthetic path even when CDP is configured — pass args.native:true to force a trusted native click (file pickers, clipboard). args.holdMs keeps the pointer DOWN for that long between mousedown and mouseup — the only way to drive a hold-to-confirm control (hold-to-delete, hold-to-record, long-press); effect.heldMs reports the hold actually achieved, which a throttled background tab can stretch. args.confirmDangerous is a permission gate and NOT a duration: it allows a destructive control, it does not hold one. inputModeReason explains any real→synthetic choice so it is never silent. For insertText, defaultPrevented=true with valueChanged=true is the success path on an editor that owns its input: it cancelled beforeinput and applied the text, so it is NOT a refusal. insertText refuses with an error when the surface is not contenteditable — an EditContext editor (Monaco, CodeMirror 6) is refused too, because a scripted update fires no textupdate for its model — or when the native command exists and fails. On a leased tab a press uses the real keyboard: Tab moves focus, and a press with a ref focuses that element first, so Enter or Space presses it as a person would. Full model (real-input, throttled tabs, `reticle drive`): node_modules/@reticlehq/server/docs/usage.md §18.',
    inputSchema: {
      ...whyShape,
      ref: z
        .string()
        .optional()
        .describe(
          `Element ref (e.g. 'e42') from reticle_snapshot/reticle_query — stable until the element leaves the DOM, so no re-snapshot between actions. Give this OR \`target\`. A press of Escape, Tab, or a modifier shortcut (Cmd+K) is a document key and needs neither.`,
        ),
      target: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          'Find the element and act on it in ONE call, with no reticle_query first: { testid } | { text } | { role, name } | { label }. Refuses if it matches more than one, rather than guessing.',
        ),
      action: actionTypeEnum.describe('Action to perform.'),
      args: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          'Action-specific arguments: { value } for fill/select (select also drives an ARIA combobox: it opens it and clicks the option by its label), { text } for type/press/insertText/paste (the key NAME, e.g. Escape or Tab, for press/type — or the text to insert for insertText/paste), { type } for the paste MIME type, { modifiers: ["Meta","Shift"] } for a press shortcut (Meta/Control/Shift/Alt — a Cmd+K) or a click/dblclick (Shift+click range select), { button: "right" | "middle" } for a click (right sends contextmenu), { toRef } for drag (the ref to drop ON — without it the drag lands nowhere), { by: { x, y } } for drag to move by that pixel offset from the source point (a swipe or a slider), { at: { x, y } } for click/dblclick/hover/tap/drag to act at a point of the element as fractions 0..1 of its box (a canvas has no child elements), { to: { x, y } } for drag to end at a point of the drop target (or of the source), on a desktop session only { point: { x, y } } in the pixels of the last reticle_screenshot (an app that gives no element) and { toPoint: { x, y } } for where a drag ends in those pixels, { path: [{ x, y }, ...] } for a drag through points of those pixels (a brush stroke), { clickCount: 3 } for a triple-click, { dx } for a scroll to the side, each with { foreground: true } (the real pointer), { arrange: "left"|"right"|"zoom"|"minimize"|"fullscreen"|"restore" } or { frame: { x, y, width, height } } for window (a desktop window; the answer gives the window after it), { native: true } to force a trusted native click, { holdMs: N } to keep the pointer or the key DOWN for N ms (hold-to-confirm controls; effect.heldMs reports what was achieved), { confirmDangerous: true } to allow a potentially destructive control and, when the caller passes it, answer yes to the one confirm() its handler opens synchronously (without it, and on a crawl, a flow replay or a compare, a confirm() is answered no; in the page, one opened after an await or a timer is not answered yes; on a leased tab, any one confirm() that opens while the flagged key press is in flight is) — a permission gate, NOT a duration. For press: { keys: ["Control","k"] } holds several keys down TOGETHER (pressed in order, released in reverse) and { code } names the physical key — both stay on the in-page dispatcher, the only path that can express them. For upload: { path } is a path on disk (absolute or relative to the project root; the daemon reads the file and delivers real bytes to the file picker — this is the way to verify document-ingestion flows); or { name, content?, type? } to supply inline bytes directly.',
        ),
      refuseWhenThrottled: z
        .boolean()
        .optional()
        .describe(
          'Throw if the tab is throttled. Default: false (synthetic events are still sent).',
        ),
      ...sessionIdShape,
    },
    outputSchema: {
      since: z
        .number()
        .describe(
          'Cursor — pass to reticle_observe/reticle_wait_for/reticle_assert to scope reaction queries to this act.',
        ),
      dispatched: z.boolean(),
      settled: z.boolean().nullable(),
      inputMode: z.string(),
      // Diagnostic fields the handler splices — declared so schema-strict clients keep them.
      effect: z.unknown().optional(),
      settleReason: z.unknown().nullable().optional(),
      inputModeReason: z.string().optional(),
      warning: z.string().optional(),
      result: z.unknown().optional(),
      session: z
        .object({ lastSeenMs: z.number(), throttled: z.boolean(), focused: z.boolean() })
        .optional(),
      // This tool short-circuits to pausedShortCircuit while the human has paused; declare its fields
      // or the whole pause payload — including drained-once guidance — is stripped on validating clients.
      ...pausedOutputShape,
    },
    handler: async (deps, args) => {
      // Validate the REQUEST before touching a session: a malformed action is the caller's error and
      // should be reported as such, not after resolving a session and marking an act cursor.
      const action = asActionType(args['action']);
      if (action === undefined) {
        throw new Error(
          `unknown action '${String(args['action'])}' — expected one of: ${Object.values(ActionType).join(', ')}`,
        );
      }
      let session = deps.sessions.resolve(asString(args['sessionId']));
      // Live-control: refuse to drive the page while the human has paused us (before any work).
      const paused = pausedShortCircuit(session);
      if (paused !== undefined) {
        return paused;
      }
      refuseIfThrottled(session, args['refuseWhenThrottled']);
      // Where this step RUNS, read before the action — not after.
      //
      // A navigating click moves the app, so `session.url` read afterwards is the DESTINATION. The
      // ambient tape cuts journeys on this value, and stamping the destination put the sign-in click
      // at the head of the page it navigated TO: 4 of 11 auto-captured flows began with
      // `login-submit` on `/deployments`, which is the exact flow the segmentation exists to prevent.
      const routeBefore = pageOf(session.url);
      // Resolve `target` to a ref BEFORE the action window opens, so the lookup is not attributed to
      // the act and cannot be mistaken for something the action caused.
      const targetRef = await resolveActTargetFollowing(deps.sessions, session, args);
      session = targetRef.session;
      if ('error' === targetRef.kind) {
        throw new Error(targetRef.message);
      }

      const since = session.elapsed();
      // The act cursor + effect are marked only once the action has actually DISPATCHED (below, on
      // each success path) — a refused act must leave nothing behind for the next observe to judge.
      const ref = targetRef.ref;

      // Open the journal's action-attribution window BEFORE dispatching, so it covers the native path
      // too. It used to open only on the synthetic path, and the native path returned above it — so a
      // hover, a drag or any native:true click produced events with no actionId. Session.pushEvent
      // treats an unattributed ref-bearing event as ambient background churn, so an action's OWN
      // effects were learned as noise; past the ambient threshold the settle oracle then filtered that
      // region out entirely and reported settled while the app was still working. A false green
      // manufactured by the machinery that exists to prevent false greens.
      session.beginAction(ReticleTool.ACT, asRecord(args));
      let settledOutcome: boolean | undefined;
      try {
        // drive native pointer input when a provider is available; otherwise fall back.
        const real = await tryRealInput(deps, session, ref, action, ownConsent(args));
        if (real.result !== undefined) {
          captureAct(deps.recordings, args, real.result, routeBefore, session.id);
          settledOutcome = real.settled ?? undefined;
          // Native input reports no synthetic effect block, so nothing measured in-target: undefined
          // (the weaker empty-window test), never a fabricated zero.
          session.lastAct.markActed(since, action, undefined, asString(args['ref']));
          return withControl(session, {
            since,
            inputMode: InputMode.REAL,
            dispatched: true,
            settled: real.settled,
            settleReason: null,
            result: leanActResult(real.result),
            ...hiddenTargetField(targetRef),
            ...healthEnvelope(session),
          });
        }

        // actCommand is the single interception point: it rewrites upload+path args to real bytes
        // before any ACT command crosses the bridge, covering this call site and all others.
        const plain = { ref: targetRef.ref, action: args['action'], args: ownConsent(args).args };
        const result = await actCommand(deps, session, ReticleCommand.ACT, plain, undefined, true);
        if (!result.ok) {
          throw new Error(result.error ?? 'act failed');
        }
        captureAct(deps.recordings, args, result.result, routeBefore, session.id);
        // lift dispatch/settle status to the envelope (a settle timeout is NOT a failure).
        const r = asRecord(result.result);
        if ('boolean' === typeof r['settled']) {
          settledOutcome = r['settled'];
        }
        // Keep what only this call measured, so the observe that judges this window can ask whether
        // anything happened INSIDE the target — the one fact that separates a dead control from a
        // page that was merely busy with something else.
        session.lastAct.markActed(since, action, mutatedWithin(r), targetRef.ref);
        return withControl(session, {
          since,
          inputMode: InputMode.SYNTHETIC,
          // #2: never a silent real→synthetic fallback — say WHY (unless real input isn't configured).
          ...(real.reason !== undefined ? { inputModeReason: real.reason } : {}),
          dispatched: r['dispatched'] ?? true,
          settled: r['settled'] ?? null,
          settleReason: r['settleReason'] ?? null,
          result: leanActResult(result.result),
          ...hiddenTargetField(targetRef),
          ...(true === real.fellBack ? { warning: ActionWarning.REAL_INPUT_FELL_BACK } : {}),
          ...healthEnvelope(session),
        });
      } finally {
        deps.recordings.markEnded(pageOf(session.url), session.id);
        // Close the window on every exit (settle or throw), recording the action + settle outcome.
        session.finishAction(
          undefined,
          settledOutcome,
          true === settledOutcome ? session.elapsed() - since : undefined,
        );
      }
    },
  },
  {
    name: ReticleTool.ACT_AND_WAIT,
    example: {
      ref: 'e42',
      action: 'click',
      until: { kind: PredicateKind.SIGNAL, name: 'todos:loaded' },
    },
    description:
      'Act on a ref, then wait for a predicate to hold — one hop for the act->observe->assert loop. ' +
      'Omit `until` to wait for the page to settle (network + DOM idle) — use this instead of a fixed sleep. ' +
      'Returns { effect } (the action result), { verdict } (predicate pass/evidence/near-miss), ' +
      '{ trace } (a digest — window_ms + summary counts of what the app did), and { since } (the act ' +
      'cursor; pass it to reticle_observe for the full per-event timeline when the counts are not enough). ' +
      'timeout_ms 0 evaluates the predicate once without waiting.',
    inputSchema: {
      ...whyShape,
      ref: z
        .string()
        .optional()
        .describe(
          `Element ref (e.g. 'e42') from reticle_snapshot/reticle_query — stable until the element leaves the DOM, so no re-snapshot between actions. Give this OR \`target\`. A press of Escape, Tab, or a modifier shortcut (Cmd+K) is a document key and needs neither.`,
        ),
      target: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          'Find the element and act on it in ONE call, with no reticle_query first: { testid } | { text } | { role, name } | { label }. Refuses if it matches more than one, rather than guessing.',
        ),
      action: actionTypeEnum.describe('Action to perform.'),
      args: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          'Action-specific arguments: { value } for fill/select (select also drives an ARIA combobox: it opens it and clicks the option by its label), { text } for type/press/insertText/paste (the key NAME, e.g. Escape or Tab, for press/type — or the text to insert for insertText/paste), { type } for the paste MIME type, { modifiers: ["Meta","Shift"] } for a press shortcut or a click (Meta/Control/Shift/Alt), { button: "right" | "middle" } for a click, { toRef } for drag (the ref to drop ON — without it the drag lands nowhere), { by: { x, y } } for drag to move by that pixel offset from the source point (a swipe or a slider), { at: { x, y } } for click/dblclick/hover/tap/drag to act at a point of the element as fractions 0..1 of its box (a canvas has no child elements), { to: { x, y } } for drag to end at a point of the drop target (or of the source), { confirmDangerous: true } for a potentially destructive control, and, only when you pass it yourself, to answer yes to the one confirm() its handler opens synchronously (not one opened after an await or a timer). A flag set because the named target reads as destructive, and a crawl, a flow replay or a compare, do not answer a confirm() yes. For upload: { path } is a path on disk (absolute or relative to project root; daemon reads real bytes) or { name, content?, type? } for inline bytes.',
        ),
      predicate: PredicateSchema.optional().describe('Alias for `until`.'),
      until: PredicateSchema.optional().describe(
        'Predicate to wait for after the action completes (same shape as reticle_assert). OMIT to wait for the page to SETTLE — network + DOM idle — the deterministic default instead of a sleep. To assert a consequence AND settle, allOf them: { kind: "allOf", predicates: [<your predicate>, { kind: "settled" }] }.',
      ),
      timeout_ms: timeoutMsSchema
        .optional()
        .describe(
          'Maximum wait time in milliseconds. 0 = evaluate once without waiting. Default: 4000.',
        ),
      refuseWhenThrottled: z
        .boolean()
        .optional()
        .describe('Throw if the tab is throttled. Default: false.'),
      intent: intentArg,
      durable: durableArg,
      ...sessionIdShape,
    },
    outputSchema: {
      durable: durableOutput,
      budgetExtendedMs: z
        .number()
        .optional()
        .describe(
          "The re-ask on the successor ran on the caller's grace: a budget extension ON PURPOSE, taken only when the departure evidence showed the page navigating. Absent for every verdict that needed no follow.",
        ),
      effect: z
        .unknown()
        .optional()
        .describe('The reticle_act result (dispatched, settled, inputMode, etc.).'),
      verdict: z.object({
        pass: z.boolean(),
        evidence: z.unknown().optional(),
        failureReason: z.string().optional(),
        observationLost: z
          .boolean()
          .optional()
          .describe(
            'The tab disconnected mid-wait, so this was never observed — the verdict is UNKNOWN, not a failure of the app.',
          ),
        inconclusive: z
          .string()
          .optional()
          .describe(
            'The wait could not be graded as a product failure — e.g. the tab is throttled and may never have rendered. The verdict is UNKNOWN, not "the UI is absent".',
          ),
        // The STRUCTURED cause — observed / expected / assertion — is what the repair literature ranks
        // above the prose failureReason (structured feedback beat narrative by 10.5pp) and above a bare
        // pointer. `verdict` is `await waitForPredicate(...)`, whose EvalResult carries these on a
        // failure; without declaring them here the strict object schema silently dropped them from
        // structuredContent on the validating `full` profile — reticle_assert declares them (it spreads
        // the verdict at top level), so act_and_wait was losing the highest-value signal that assert kept.
        observed: z.string().optional(),
        expected: z.string().optional(),
        assertion: z.string().optional(),
        caseOnlyMiss: z.boolean().optional(),
        wouldHold: z.string().optional(),
      }),
      trace: z
        .unknown()
        .optional()
        .describe(
          'Reaction digest: { window_ms, summary } of what the app did (DOM/network/route/console/signal counts). The full per-event timeline is one reticle_observe { since } away.',
        ),
      summary: z
        .unknown()
        .optional()
        .describe(
          'Bounded causal summary: net {total,errors,headline}, consoleErrors, statePathsChanged, storageKeysChanged, stateDiffs [{path,from,to}], storageDiffs [{key,from,to}], route, signals, layoutShift, longTasks — real before→after diffs (capped), not just readings. THIS IS THE ANSWER TO "what did that click do": console, network, storage and state for this action are all here, so do NOT follow an act with reticle_console + reticle_network + reticle_state to find out — call them only to go deeper into something this block already pointed at. Every list is length-capped so the verdict can never be the field a client truncates; `elided` says which lists lost entries and how many. `stateUnwatched: true` means NO subscribable store is registered, so an empty stateDiffs means unwatched, NOT unchanged — no state conclusion is available until one is registered.',
        ),
      // Promoted out of `effect` on RED only — the file:line the failure came from, the first thing a
      // repair wants. Undeclared, it was stripped on the validating profile exactly like the structured
      // cause above was, losing the highest-value pointer on the one path (a failed verdict) that has it.
      source: z
        .string()
        .optional()
        .describe('Present only on a FAILED verdict: `file:line` of the acted element.'),
      capsule: z
        .unknown()
        .optional()
        .describe(
          'Present only on a FAILED verdict: the divergence capsule { firstDivergence (declared vs observed), blastRadius (undeclared side effects) } — the fault, located, no re-exploration needed. Its causal summary is not repeated here; it is `summary` on this same response.',
        ),
      blastRadius: z
        .array(z.string())
        .optional()
        .describe(
          'Truth that changed OUTSIDE what this action declared — an undeclared signal, store change or REQUEST fired in the same window. Present on a PASS, where it is news: the declared consequence held and the action also did this. Omitted when nothing outside the declaration moved.',
        ),
      capsuleSaved: z
        .string()
        .optional()
        .describe(
          'Present only on a FAILED verdict when the fail-to-pass capsule was persisted: its id, replayable as a regression flow once the bug goes green.',
        ),
      verified: z
        .string()
        .describe(
          'THE field to gate on: "yes" | "no" | "unknown". Read this first and read `because` for the reason. "unknown" is NOT failure — it means the evidence could not decide (dirty capture, nothing asserted at a real grade, or the page never settled), which calls for a better check rather than a code change. Everything else on this result is the evidence this was derived from.',
        ),
      because: z.string().describe('One sentence naming the deciding evidence behind `verified`.'),
      contradictions: z
        .array(z.unknown())
        .optional()
        .describe(
          'Channels that DISAGREE about this action — the UI advanced while its write failed, a success signal fired over a failed request, a response changed nothing, a duplicate fired, a request never settled. OMITTED when clean. Treat any entry as a finding even when the verdict is green: a passing assertion and a contradicted channel is exactly the false green this exists to catch.',
        ),
      instrumentationGaps: z
        .array(z.unknown())
        .optional()
        .describe(
          'What the APP did not tell Reticle, and the one change that would fix it — each entry is { kind, missing, cost, fix, source?, ref? }. Reported ONLY where an absence made THIS verdict weaker (a red that cannot name a file:line, a state assertion with no registered store, a DOM change no signal announced, a route change nothing signalled); never a survey of the page, so an entry is always work worth doing now. OMITTED when the app told Reticle everything it needed. Applying `fix` makes every later verdict on this app stronger, not just this one.',
        ),
      engineBlindSpots: engineBlindSpotsOutput,
      honesty: z
        .unknown()
        .optional()
        .describe(
          'The verdict trust block { grade, attribution, coverage, integrity, envelope? } — a green never looks stronger than this. Gate on grade ≥ net AND integrity.clean. Fields that were not measured are OMITTED rather than reported as zero, so treat an absent `envelope` as "not sampled", never as a failure.',
        ),
      since: z
        .number()
        .describe(
          'Cursor for this act — pass to reticle_observe/reticle_assert for the full timeline.',
        ),
      sessionId: z
        .string()
        .optional()
        .describe(
          'The session that answered, when a full-document navigation replaced the one that was acted on. Absent when the original session survived.',
        ),
      session: z
        .object({ lastSeenMs: z.number(), throttled: z.boolean(), focused: z.boolean() })
        .optional(),
      // Short-circuits to pausedShortCircuit while paused — declare its fields (drained-once guidance).
      ...pausedOutputShape,
    },
    handler: async (deps, args) => {
      // Spend the caller's budget waiting for the APP too, not only for the consequence. This tool
      // is the one an agent reaches for straight after `init` and a dev-server restart, which is
      // exactly when there is no session yet and one is seconds away. See resolve-within.
      let session = await resolveSessionWithin(
        deps.sessions,
        asString(args['sessionId']),
        asNumber(args['timeout_ms']) ?? DEFAULT_ASSERT_TIMEOUT_MS,
        WALL_CLOCK,
      );
      const acted = session;
      const actedSessionId = session.id;
      // Live-control: refuse to drive the page (no act, no predicate eval) while paused.
      //
      // A VERDICT rides out with the refusal. This is the one tool here that promises `verified`,
      // and the bare pause payload omitted it — so an agent reading `result.verified` got undefined
      // from a call that carried no error, which is neither yes, no, nor unknown. It also broke this
      // tool's own outputSchema, where `because` is required.
      const paused = pausedShortCircuit(session);
      if (paused !== undefined) {
        return { ...paused, verified: Verified.UNKNOWN, because: PAUSED_NO_VERDICT };
      }
      refuseIfThrottled(session, args['refuseWhenThrottled']);
      // Omitting `until` waits for the page to settle (idle) — the deterministic default vs a sleep.
      // `predicate` is what reticle_assert / reticle_wait_for call this — see alias-args.ts.
      const withUntil = aliasParam(args, 'until', ['predicate']);
      // Declared: the consequence is named, which also confirms a named dangerous control.
      const untilNamed = withUntil['until'] !== undefined;
      const until = untilNamed
        ? parsePredicate(withUntil['until'])
        : ({ kind: PredicateKind.SETTLED } as const);
      // BEFORE the action. A body clause this session cannot answer would fail whatever the app
      // did, and on a drive that mutates state the action is not always repeatable. See #801(C).
      const bodyRefusal = bodyClauseRefusal(until, session);
      if (bodyRefusal !== undefined) {
        throw new Error(bodyRefusal);
      }
      const timeout = asNumber(args['timeout_ms']) ?? DEFAULT_ASSERT_TIMEOUT_MS;
      // An intent declared here lands in the ledger BEFORE the verdict is drawn, which is what makes
      // the undeclared-change gap silent on THIS verdict rather than the next one: it reads the
      // ledger below and finds something open. The discharge comes after that read.
      const intentId = await linkInlineIntent(
        deps,
        asString(args['sessionId']),
        asString(args['intent']),
        PredicateKind.SETTLED === until.kind ? undefined : until,
      );
      // Bound while the session is live: the action may take the tab off the app's origin.
      const readLedger = ledgerFor(deps, asString(args['sessionId']));
      // Everything refusable without touching the page — see act-preflight.ts.
      preflightAct(asRecord(args['args']), until);
      // Resolve `target` to a ref BEFORE the action window opens, so the lookup is not attributed to
      // the act and cannot be mistaken for something the action caused.
      const resolved = await resolveActTargetFollowing(deps.sessions, session, args);
      session = resolved.session;
      if ('error' === resolved.kind) {
        throw new Error(resolved.message);
      }

      let since = session.elapsed();
      const actedSince = since;
      // The cursor + effect are marked after the act dispatches (below) — a refused act leaves none.
      // The attribution window stays open across the settle wait below, so post-dispatch async events
      // (the whole point of act_and_wait) attribute to this action. finishAction fires after the wait.
      session.beginAction(ReticleTool.ACT_AND_WAIT, asRecord(args));
      let settledOutcome: boolean | undefined;
      // The verdict, written into the action record so a LATER turn can read what this one proved:
      // one only in the response lives in the agent's context, the copy a compaction destroys.
      let verdictEffect: JournalVerdictEffect | undefined;
      // Same as the ACT handler: the route this step RAN on, before the action can move the app.
      const routeBeforeWait = pageOf(session.url);
      // Recorded in `finally` once the verdict is known; `held`: the action made the claim hold.
      let dispatched: { result: unknown } | undefined;
      let held = false;
      try {
        const read = await readAlreadyTrueOrUnknown(session, until, since);
        if ('unknown' in read) {
          return withControl(session, read.unknown);
        }
        const { alreadyTrue, alreadyTrueHiddenMatch, alreadyTrueEvidence, baselines } = read;
        // actCommand is the single interception point for upload+path rewrite.
        //
        // A replacement can land BETWEEN resolving the target and dispatching, and the tool used to
        // throw that transport fact at the agent verbatim: no verdict at all, from the layer whose
        // whole job is to answer in verdicts, worded as though the app were at fault. `dispatchAct`
        // returns null instead (see act-preflight.ts for why a write is never re-sent), and the
        // successor block below then asks whether the consequence held on the NEW document — a
        // green if it did, an honest observation_lost if it did not.
        const actResult = await dispatchAct(() =>
          actCommand(deps, session, ReticleCommand.ACT, {
            ref: resolved.ref,
            action: args['action'],
            args: confirmedByDeclaration(asRecord(args['args']), args['target'], untilNamed),
          }),
        );
        if (actResult !== null) {
          if (!actResult.ok) {
            throw new Error(actResult.error ?? 'act failed');
          }
          dispatched = { result: actResult.result };
          // Dispatched — now this act owns the cursor and the effect. Marking its OWN measurement
          // also stops the spread below from inheriting an earlier reticle_act's action and
          // mutation count.
          session.lastAct.markActed(
            since,
            asString(args['action']),
            mutatedWithin(asRecord(actResult.result)),
            resolved.ref,
          );
        }

        // Honesty: floor the predicate at this act's cursor so a stale buffered event can't satisfy it.
        const predicateStarted = session.elapsed();
        let verdict =
          null === actResult
            ? { pass: false, observationLost: true }
            : await evaluateAfterAct(session, until, timeout, since, baselines);

        // The SDK may have gone away mid-act — see act-observation.ts.
        const followed = await followLostObservation({
          sessions: deps.sessions,
          session,
          verdict,
          timeout,
          predicateStarted,
          since,
          failedFollowGraceMs: NAVIGATION_FOLLOW_GRACE_MS,
          reevaluate: (next, budget) => waitForPredicate(next, until, budget, 0, baselines),
        });
        if (followed.followed) {
          since = 0;
        }
        session = followed.session;
        verdict = followed.verdict;

        // After a match, let the app finish before the window closes — see act/after-match.ts.
        if (verdict.pass && timeout > 0) {
          const left = (): number => timeout - (session.elapsed() - predicateStarted);
          const reverted = await finishAfterMatch(session, until, since, baselines, left);
          if (reverted !== undefined) {
            verdict = { pass: false, failureReason: reverted, observed: reverted };
          }
          verdict = await awaitShownMatch(session, until, since, baselines, verdict, left);
        }

        const r = asRecord(actResult?.result);
        if ('boolean' === typeof r['settled']) {
          settledOutcome = r['settled'];
        }
        // Where the acted element is written, captured at act time even if the action unmounted it.
        const actedSource = sourceOf(r['source']);
        // Remembered so a LATER assertion can name a file with no element to point at, and so the
        // app's coverage counts source mapping as seen.
        const actedSourceLabel =
          actedSource === undefined ? undefined : `${actedSource.file}:${String(actedSource.line)}`;
        session.lastAct.markSource(actedSourceLabel);
        noteSourceSeen(session, actedSourceLabel);
        const windowEvents = session.eventsSince(since);
        const trace = summarizeReaction(
          buildReactionReport(windowEvents, session.elapsed() - since),
        );
        // The bounded Tier-1 causal summary — net/console/state/storage diffs the trace's counts miss.
        // ponytail: Layer B validation of this result-shape change is pending — additive + bounded.
        // On RED only, attach the Tier-2 divergence capsule (first-divergence + blast radius). Red-only,
        // so the common green path — what the loop optimizes — is unchanged; on red, diagnosis is the point.
        const links = predicateToExpectedLinks(until);
        // Read before the capsule, which needs it: a window the buffer trimmed cannot state an
        // absolute about what did NOT happen. See CausalSummary.truncated.
        const bufferLost = session.lostSince(since);
        const impeachForLoss =
          bufferLost &&
          (restsOnCompleteWindow(until) ||
            (false === verdict.pass && failingClauseReadsLostChannel(until, windowEvents)));
        const capsule = verdict.pass
          ? undefined
          : buildDivergenceCapsule(links, windowEvents, bufferLost);
        /*
         * The blast radius goes on a GREEN too. On a red the capsule carries it. On a green, a click
         * that works and also sends a DELETE did extra damage, and no other field shows that.
         * It is attached only when it is not empty, because its presence is the signal. The full
         * capsule stays red-only: its divergence walk and causal summary answer a red's question.
         *
         * One pass over a window that is already in hand.
         */
        const greenRadius = verdict.pass ? blastRadius(links, windowEvents) : [];
        // Grade from what the verdict PROVED, not what it declared. A green anyOf holds on one branch, so
        // grading off `links` (every branch) would let a presence-only OR report grade `signal` — a false
        // green in the gate itself. `provenExpectedLinks` narrows a green to the branch that actually held;
        // on red we keep the declared links (the capsule wants the full expected surface).
        const gradedLinks = verdict.pass ? await provenExpectedLinks(session, until, since) : links;
        // Honesty: the grade this verdict actually proved + capture integrity — a green never looks
        // stronger than this block. Grade from the strongest asserted consequence; integrity from evictions.
        // Coverage: cross-origin frames / other blind spots the SDK reported during this window mean the
        // verdict didn't see everything — say so, never imply full coverage.
        const prior =
          since > 0 ? (await session.queryEvents({ since: 0 })).filter((e) => e.t < since) : [];
        const canvas = canvasPaintSpots(windowEvents, { actionSince: since, prior });
        const spots = [...blindSpotsFromState(session.blindSpots(), session.runtime), ...canvas];
        // The window's own counts, so sampling before it is not described as this window's (#1414).
        const windowSpots = blindSpotsFromState(session.blindSpots(since), session.runtime);
        const deployedOrigin = true === sdkView(session).facts.deployedOrigin;
        const coverage = buildCoverageStatement(spots, windowSpots, { deployedOrigin });
        const absenceBlindSpot = absenceBlindSpotNote(until, spots, windowEvents, verdict.evidence);
        // A green resting on hidden matches says the node exists, not that it shows (#1408).
        const hiddenMatch = hiddenMatchNote(until, verdict.evidence);
        // Nothing subscribed ⇒ the state channel is dark, and the summary must say so rather than
        // report an empty diff list that reads like a fact about the app. See CausalSummary.
        const stateUnwatched = isStateUnwatched(spots);
        // Only a spot that IMPEACHES the capture belongs in integrity — see impeachesCapture. A
        // structural boundary (virtualized rows, a cross-origin frame) is reported as coverage and
        // must not downgrade a verdict about what WAS observed.
        const impeaching = buildCoverageStatement(
          // The WINDOW's blind spots: sampling before it is a coverage fact, not this verdict's gap (#1414).
          windowSpots.filter((s) => impeachesCapture(s.kind)),
        );
        // Same rule as reticle_assert: a browser-side transport gap means part of this window was
        // never seen, which is what `blindSpots` exists to say. `truncated` above covers the SERVER
        // ring buffer evicting; this covers the BROWSER queue overflowing, and they are not the same
        // loss — an act_and_wait that graded `proved` over 34 dropped events said so in a sentence
        // whose own words were "over a clean capture".
        const gapNote = transportGapNote(windowEvents);
        // Same rule as the assert path: a crashed consumer rule means the engine looked with fewer
        // rules than it has, which is a blind spot and not a clean look.
        const impeachingNotes = [impeaching.note, gapNote, ...crashedRuleNotes()].filter(
          (n): n is string => n !== undefined,
        );
        // Which loss, as an enum, beside the prose that describes it. Classified here because this is
        // the only place that knows the three apart: our buffer, our transport, and the page's own
        // boundaries. See `CaptureLoss`.
        const losses = [
          ...(bufferLost ? [CaptureLoss.BUFFER_LOSS] : []),
          ...(gapNote === undefined ? [] : [CaptureLoss.TRANSPORT_GAP]),
          ...(impeaching.note === undefined ? [] : [CaptureLoss.BLIND_SPOT]),
        ];
        // Named because the discharge below records the same grade the verdict reports, rather than a
        // second reading of the same evidence that could drift from it.
        const grade = gradeOf(gradedLinks);
        const honesty = buildHonestyBlock({
          grade,
          attribution: 'window',
          truncated: impeachForLoss,
          coveragePartial: Coverage.PARTIAL === coverage.coverage,
          ...(coverage.note === undefined ? {} : { coverageNote: coverage.note }),
          // Settlement no longer vetoes a declared consequence that held, so the fact is carried
          // here instead of only in the verdict it used to decide. Omitted when never measured.
          ...(settledOutcome === undefined ? {} : { settled: settledOutcome }),
          ...(0 === impeachingNotes.length ? {} : { blindSpots: impeachingNotes }),
          losses,
        });
        // A refuted or already-true claim stays off the ambient tape (the capsule below keeps a
        // refuted one). See captureVerdictedAct.
        held = verdict.pass && !alreadyTrue;
        const capsuleSaved = await saveFailedAssertCapsule({
          deps,
          verdict,
          capsule,
          links,
          args,
          // The session actually driven — after any navigation follow — so the capsule is filed
          // against the codebase that produced the failure, not wherever the daemon stands.
          root: session.artifactRoot,
          // No dispatch result to capture when the transport was displaced mid-write.
          actResult: actResult ?? {},
          ...(actedSource === undefined ? {} : { actedSource }),
        });
        // Pass the action: an EMPTY window then reads as "the target does not react" rather than as a
        // clean run — `settled` is satisfied by a page that did nothing, i.e. by a click that missed.
        const acted = asString(args['action']);
        // `prior` matters here for the same reason it matters on the assert path: a SCALE error
        // disagrees with a value the API stated EARLIER in the session, which an action-scoped
        // window can never contain. Without it `unit-mismatch` — the money false green, where a
        // total renders 100x off — is structurally unreachable from `act_and_wait`, which is the
        // tool the product tells agents to reach for first. Our best detector could not fire on our
        // flagship path, and nothing said so: the finding was simply never produced.
        //
        // Learning material only. Attribution is unchanged — findings still come exclusively from
        // `windowEvents`, exactly as on the assert path. It is read above, before coverage, because the
        // canvas-paint spot (#1525) learns the last canvas digest from it too.
        //
        // `actionSince` and one `actionStarts` entry make this window exactly one user action.
        // What the caller DECLARED before acting, handed to the detector that would otherwise judge
        // the window as if nobody had said what they expected. See events/declared.ts.
        const declared = declaredExpectations(until);
        const contradictions = findContradictions(windowEvents, {
          action: acted,
          prior,
          actionSince: since,
          expectedFailures: declared.netFailures,
          namedNetUrls: declared.netUrls,
          repeatableNetUrls: declared.repeatableNetUrls,
          // A consequence that was already true before the action proves nothing about it, so it is
          // not evidence the destination rendered or the route moved — `alreadyTrue` decides that, once.
          ...provedConsequences(declared, verdict.pass && !alreadyTrue),
          ...session.lastAct.effect(),
          actionStarts: [since],
          ...sdkView(session).signals,
          ...namedReactions(declared),
          currentDocumentId: session.currentDocumentId,
          currentEditEpoch: session.currentEditEpoch,
          appOrigin: session.url,
          background: session.background,
        });
        // The single field an agent reads. Everything below it is the evidence it was derived from;
        // this is the only one that has to be interpreted, and now it interprets itself.
        // Same routing as the assert path (#1120), fed by the links this verdict PROVED. On red,
        // `gradedLinks` is the declared surface (every anyOf branch), which must not exempt a 202
        // the verdict never rested on — so only a green passes it through.
        const outcomePending = acceptedWriteLabels(windowEvents, {
          appUrl: session.url,
          background: session.background,
          asserted: verdict.pass ? gradedLinks : [],
        });
        const outcomeUnread = unreadWriteLabels(windowEvents);
        const stillInFlight = inFlightRequestLabels(windowEvents, session.url, session.background);
        // A timed-out read says why; a disabled or unreachable target cannot cause anything.
        const inconclusive = actInconclusive(verdict, actResult?.result, session);
        const { decision, durable } = await withDurability(
          args['durable'],
          until,
          decideVerified({
            pass: verdict.pass,
            // Threaded rather than looked up: decideVerified is pure and has no session.
            ...sessionVerdictFacts(session),
            // The caller NAMED the consequence rather than defaulting to "wait for idle". A
            // declaration made before the action is what this tool sells, and idle-settlement was
            // overriding it — see `declaredConsequence`. An explicit `{ kind: "settled" }` is not a
            // declaration about the app's behaviour, it IS the idle wait, so it does not count.
            declaredConsequence: until.kind !== PredicateKind.SETTLED,
            // A body-independent declaration that held is a channel the unread payload does not own.
            // Omit when false: a net-only `until` must still hit `outcome_unread`.
            ...(declaresBodyIndependentChannel(until) ? { independentOfBody: true } : {}),
            ...(alreadyTrue ? { alreadyTrue } : {}),
            ...(alreadyTrueHiddenMatch ? { alreadyTrueHiddenMatch } : {}),
            // An assertion nobody could evaluate must not be reported as one the app failed.
            ...(inconclusive === undefined ? {} : { inconclusive }),
            // Nor must one nobody could OBSERVE. This is the act path, so it is the one that produced
            // the measured false red: a reload mid-wait, graded assertion_failed at the clicked
            // component's own file and line.
            ...(true === verdict.observationLost
              ? { observationLost: true, lastUrl: session.url }
              : {}),
            ...(absenceBlindSpot === undefined ? {} : { absenceBlindSpot }),
            ...(hiddenMatch === undefined ? {} : { hiddenMatch }),
            honesty,
            contradictions,
            ...(0 === outcomePending.length ? {} : { outcomePending }),
            ...(outcomeUnread.length > 0
              ? { outcomeUnread, outcomeUnreadReason: unreadWriteReason(windowEvents) }
              : {}),
            // `settled` is genuinely optional: a wait that declared no predicate never measured it, and
            // passing `false` there would report "never settled" about something never asked to settle.
            ...(settledOutcome === undefined ? {} : { settled: settledOutcome }),
            // What the wait was for and what was still outstanding when it ended. Read only by the
            // UNSETTLED clauses; supplied always because both of them are reachable from here and the
            // window is already in hand.
            unsettled: {
              waitedFor: describeWaitTarget(until),
              stillInFlight,
              repeated: repeatedRequestLabels(windowEvents),
            },
            ...(namedNetIsInFlight(until, stillInFlight) ? { namedRequestInFlight: true } : {}),
            ...(impeachForLoss && false === verdict.pass ? { bufferLostEvidence: true } : {}),
            ...withDeclinedDialog(windowEvents),
          }),
          (part) => reloadAndRecheck(deps, session, part, timeout),
        );
        noteProved(session, String(decision.verified), actResult?.result);
        // Computed once: the verdict block reports it, and the instrumentation gaps are a second
        // reading of the same evidence rather than a new observation.
        const actionSummary = causalSummary(windowEvents, {
          stateUnwatched,
          truncated: bufferLost,
        });
        // Asked of every verdict drawn after an observed edit, not once per edit — see
        // isChangeUndeclared for why repeating it is disclosure rather than nagging.
        // Read ONCE and used twice: `changeUndeclared` asks whether the ledger is empty, and the
        // undischarged-intent gap asks how much it still holds. Two reads would be two chances for
        // them to disagree about the same file.
        const openIntents = await readLedger();
        const changeUndeclared = await isChangeUndeclared(session.currentEditEpoch, () =>
          Promise.resolve(openIntents),
        );
        const intentGap = verdictIntentGap({
          verified: decision.verified,
          intent: asString(args['intent']),
        });
        const gaps = gapsForAction({
          pass: verdict.pass,
          proved: decision.verifiedReason === VerifiedReason.PROVED,
          changeUndeclared,
          source: actedSourceLabel,
          ref: asString(args['ref']),
          stateAsked: declaresState(until),
          stateUnwatched,
          ...sdkView(session).facts,
          // What the run still owes. A green that leaves this above zero is not the same as done.
          // MINUS the one this verdict is about to discharge.
          //
          // The discharge happens below, after the gaps are built, so a straight `openIntents.length`
          // counts the intent this very call proves. Measured live on the first drive: an inline
          // intent was declared, asserted and PROVED by the same verdict, and the result still said
          // "1 declared intent(s) are still unproved" while the ledger recorded it `proved`. A gap
          // that fires on the one path doing everything right is noise, and noise is what gets
          // filtered out — taking the honest gaps with it.
          ...intentDebt(
            openIntents,
            intentId !== undefined && Verified.YES === decision.verified ? intentId : undefined,
            deps.now(),
          ),
          domMutated: (session.lastAct.effect().mutatedWithin ?? 0) > 0,
          signalsFired: actionSummary.signals.length,
        });
        // The verdict IS the proof attempt, so a green one discharges the intent it was drawn for.
        // Only a green: a red proved nothing, and `dischargeIntent` refuses an unbound intent anyway,
        // so a bare settle leaves it open rather than collecting a proof nothing earned. The id is
        // checked here rather than only inside the helper so a caller that declared no intent touches
        // nothing at all, not even the clock.
        if (intentId !== undefined && Verified.YES === decision.verified) {
          await dischargeInlineIntent(
            deps,
            asString(args['sessionId']),
            intentId,
            {
              verdictId: inlineVerdictId(ReticleTool.ACT_AND_WAIT, deps.now()),
              grade,
              at: deps.now(),
              runId: runIdOfCall(session.id), // the run it lands in: linked by id, never by time
            },
            // Where the acted element is written, so the record can name a file somebody would open
            // to change the thing it describes.
            actedSourceLabel,
          );
        }
        verdictEffect = {
          claim: describeWaitTarget(until),
          verified: decision.verified,
          ...checkIntent(until, verdict, asString(args['intent'])),
          ...(actedSourceLabel === undefined ? {} : { source: actedSourceLabel }),
          ...checkWords(verdict),
          // TRUE here, and false on the `assert` path, and the difference is the point. This tool
          // takes `until` BEFORE it acts: the consequence is named in advance and can then only be
          // met or missed. A claim written after the fact can be shaped to fit whatever happened,
          // which is why the two are recorded apart rather than assumed alike.
          declaredBeforeActing: true,
          ...checkNet(verdict, windowEvents), // the calls that explain a miss, or the one that held
          grade: gradeOfPredicate(until),
          // What the declared consequence READ: a kind absent here was invented by the run fold.
          kind: until.kind,
          // The deciding clause, kept — and it was NOT, on this path, the commonest one. `unknown`
          // alone cannot tell an outcome that has not arrived from a capture that could not be
          // read, so a fold over the journal saw a verdict it could not attribute, and the
          // attribution is the only part of an `unknown` a reader can act on. The comment above
          // says "same field, same reason, on the assert path" and was half true. Found by the
          // session gap summary, whose `undecidedBy` was empty for every unknown this tool made.
          reason: decision.verifiedReason,
        };
        // Recorded on the session, so a later "am I done?" can answer with what is STILL missing
        // rather than with everything that was ever missing. An empty list closes a gap, which is
        // why it is noted rather than skipped.
        noteSessionGaps(session, gaps);
        return withControl(session, {
          ...decision,
          // WHAT was already true, not only that something was (4.1) — see act/already-true.ts.
          ...(alreadyTrueEvidence === undefined ? {} : { alreadyTrueEvidence }),
          // An unobserved act has no effect to report, and inventing an empty one would read as
          // "the page did nothing" — a claim about the app, from a call that never saw it.
          ...(null === actResult ? {} : { effect: leanActResult(actResult.result) }),
          ...hiddenTargetField(resolved),
          verdict,
          // Promoted out of `effect` on red only. On green nobody needs it and it is noise; on red it
          // is the first thing the agent wants, and burying a file:line inside the effect block is
          // most of the way to not reporting it at all.
          ...(verdict.pass || actedSourceLabel === undefined ? {} : { source: actedSourceLabel }),
          trace,
          ...(capsuleSaved === undefined ? {} : { capsuleSaved }),
          // The window cannot say whether anything was WATCHING state — that is a level fact the
          // session holds. Without it an empty `stateDiffs` reads as "the app changed nothing".
          summary: actionSummary,
          // What the APP did not tell Reticle, and the one change that would fix it. Reported only
          // where an absence made this very verdict weaker — never as a survey of the page.
          /*
           * …and, on a pass, whether anybody said what this verdict was FOR.
           * Intent capture was reachable and unasked-for: the argument sits on this very tool, and
           * the only nudge lived on `flow_save` — which a build-mode agent may never reach. An
           * optional capability nobody is told about is one nobody uses, measured on `bodies` this
           * same week.
           */
          // Remedy once per session, facts every time: see gap-novelty.ts for the measurement.
          ...(gaps.length > 0 || intentGap !== undefined
            ? {
                instrumentationGaps: withGapNovelty(
                  session.id,
                  intentGap === undefined ? gaps : [...gaps, intentGap],
                ),
              }
            : {}),
          ...engineBlindSpotsField(session.id, until, args['intent'], openIntents),
          // Cross-channel disagreement, reported WITH the action that caused it.
          //
          // This is the one finding here a human structurally cannot make — they watch one channel,
          // the screen, so a UI that advanced while its write failed looks like success to them and
          // always will. It ran only inside reticle_observe, which means it was found only when the
          // agent already suspected something and thought to go looking. That inverts the value: the
          // whole point is catching what NOBODY suspected. It now travels with the action, so an
          // agent cannot miss it by not asking. Omitted entirely when clean, so a healthy action
          // pays nothing.
          // + the opt-in, advisory screen/request check, appended AFTER the verdict (act/screen-request.ts).
          ...withAdvisories(contradictions, await screenRequestFindings(session, windowEvents)),
          ...(durable === undefined ? {} : { durable }),
          honesty: honestyForVerdict(String(decision.verified), honesty),
          // Without its summary: it is byte-identical to `summary` two fields up. See wireCapsule.
          ...(capsule === undefined ? {} : { capsule: wireCapsule(capsule) }),
          ...(0 === greenRadius.length ? {} : { blastRadius: greenRadius }),
          // The re-ask on the successor ran on the caller's grace — a budget extension on purpose,
          // declared so the agent can see the extra time it was given (#2009).
          ...(followed.budgetExtendedMs === undefined
            ? {}
            : { budgetExtendedMs: followed.budgetExtendedMs }),
          since,
          ...(session.id === actedSessionId ? {} : { sessionId: session.id }),
          ...healthEnvelope(currentOf(deps.sessions, session)),
        });
      } finally {
        if (dispatched !== undefined) {
          captureProvedAct(
            deps.recordings,
            args,
            dispatched.result,
            routeBeforeWait,
            held,
            session.id,
            wroteSince(acted, actedSince),
          );
        }
        deps.recordings.markEnded(pageOf(currentOf(deps.sessions, session).url), session.id);
        acted.finishAction(
          verdictEffect,
          settledOutcome,
          true === settledOutcome ? acted.elapsed() - actedSince : undefined,
        );
      }
    },
  },
  // Split into its own module for size; still shipped as one of the acting tools.
];
