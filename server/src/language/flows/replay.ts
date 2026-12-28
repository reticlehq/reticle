import {
  SECRET_FIELD_ARG,
  SECRET_NAME_ARG,
  secretKeyForFill,
  secretValue,
  typedTextKey,
} from './fields/flow-secret-field.js';
import {
  EventType,
  FlowPredicateSchema,
  MUTATING_METHODS,
  isDevToolingUrl,
  type Predicate,
  type ReticleEvent,
} from '@reticlehq/core';
import {
  DANGEROUS_ACTION_CONFIRM_ARG,
  DIALOG_CONSENT_ARG,
  DOCUMENT_ANCHOR_ROLE,
  ReticleCommand,
  QueryBy,
  isGlobalPressCall,
  type CommandResult,
} from '@reticlehq/core';
import { ReticleTool, invokedFlowMissing } from '@reticlehq/core';
import { firstDestructiveProgramStep } from './steps/destructive-up-front.js';
import { formatStepAddress } from 'open-verification';
import { refFor } from './flow-anchor.js';
import { navigablePath, routeOfUrl } from '@reticlehq/engine/question/predicate/predicate-route.js';
import type { RecordedStep, CompiledProgram, RecordingStore } from './recording/tape/recordings.js';
import { driveFlowsFrom } from '@/memory/journal/drive-flow.js';
import { JOURNEY_RECORDING, journeyOvertaken } from '@/surface/tools/act/sequence-grade.js';
import type { Session } from '@/portal/session/session.js';
import { DRAG_ANCHOR_ARG, DRAG_TO_REF_ARG, asRecord, asString } from '@reticlehq/core';
import { anchoredDragTarget, sourceFromResult } from './drag-anchor.js';

/**
 * The note attached when a testid resolves to multiple live elements (the first match is used).
 * Shared by BOTH replay engines (replayProgram + flow-replay's step runner) so the phrasing — which
 * an agent reads to judge a brittle locator — can never drift between them.
 */
export function ambiguousTestidNote(value: string): string {
  return `ambiguous testid '${value}', used first match`;
}

function ambiguousRoleNote(role: string, name: string): string {
  return `ambiguous ${role} named '${name}', used first match`;
}

/**
 * The live element refs a QUERY resolved to (empty when it failed or matched nothing). Shared by BOTH
 * replay engines (replayProgram + flow-replay's step runner) so element extraction — the core of anchor
 * resolution — can't drift between them.
 */
/**
 * The refs of a role query's matches that have NO accessible name, in page order.
 *
 * A role query without a name returns every control of the role, named ones included. A nameless
 * anchor's recorded position (`nth` of `of`) counts only the nameless ones — an icon-only edit
 * button is the 2nd nameless button of its row, not the 5th button — so the named ones are dropped
 * before the position is read.
 */
export function namelessRefs(result: CommandResult): string[] {
  if (!result.ok) {
    return [];
  }
  const elements = asRecord(result.result)['elements'];
  if (!Array.isArray(elements)) {
    return [];
  }
  const refs: string[] = [];
  for (const element of elements) {
    const e = asRecord(element);
    const ref = asString(e['ref']);
    if (0 === (asString(e['name']) ?? '').trim().length && ref !== undefined) {
      refs.push(ref);
    }
  }
  return refs;
}

export function queryRefs(result: CommandResult): string[] {
  if (!result.ok) {
    return [];
  }
  const payload = asRecord(result.result);
  const elements = Array.isArray(payload['elements']) ? payload['elements'] : [];
  return elements.map((e) => asString(asRecord(e)['ref']) ?? '').filter((r) => r.length > 0);
}

/**
 * A destructive-action confirmation is one-shot and must never persist into a recording.
 *
 * This is also where a REDACTED fill is supplied back. Stripping credentials out of a git-checked
 * flow is only half a fix: sign-in still has to replay, and a flow that drifts at step two forever
 * because its own password was removed is a flow nobody keeps — along with everything behind the
 * login it guards. The value comes from the environment, the one place a secret can live that is
 * neither the customer's repository nor our database.
 *
 * Left as the PLACEHOLDER when nothing supplies it, rather than blanked. The replay then fails at
 * the login form with `<redacted: supply at replay>` visible in the field, which names its own fix;
 * an empty box fails identically and tells the reader nothing.
 */
export function replayActionArgs(
  value: unknown,
  confirmDangerous = false,
  field?: string,
): Record<string, unknown> {
  const args = { ...asRecord(value) };
  delete args[DANGEROUS_ACTION_CONFIRM_ARG];
  // A replay never answers the app's confirm() yes, whatever the recording carried (#2167).
  delete args[DIALOG_CONSENT_ARG];
  const key = field === undefined ? undefined : secretKeyForFill(args, field);
  delete args[SECRET_NAME_ARG];
  delete args[SECRET_FIELD_ARG];
  if (confirmDangerous) {
    args[DANGEROUS_ACTION_CONFIRM_ARG] = true;
  }
  if (key !== undefined) {
    const supplied = secretValue(key, process.env);
    if (supplied !== undefined && supplied.length > 0) {
      // Into the arg that holds the placeholder: `value` for a fill, `text` for a type.
      args[typedTextKey(args) ?? 'value'] = supplied;
    }
  }
  return args;
}

/**
 * Replay args, with a drag's saved drop anchor turned back into a live `toRef`. An ambiguous match
 * appends its note to `notes` (rule 11). The ref from the recording page does not exist after a
 * reload, so only a drag carries `toAnchor`; a recorded `to` point is never read as an anchor.
 */
export async function resolveActionArgs(
  session: {
    command(
      name: string,
      args?: Record<string, unknown>,
      timeoutMs?: number,
    ): Promise<CommandResult>;
  },
  value: unknown,
  confirmDangerous = false,
  field?: string,
  notes?: string[],
): Promise<Record<string, unknown>> {
  const live = replayActionArgs(value, confirmDangerous, field);
  const anchor = live[DRAG_ANCHOR_ARG];
  if (null === anchor || 'object' !== typeof anchor || Array.isArray(anchor)) {
    return live;
  }
  const resolved = await resolveRef(session, asRecord(anchor));
  if (0 === resolved.ref.length) {
    throw new Error('drag target anchor did not resolve to an element');
  }
  if (resolved.note !== undefined) {
    notes?.push(resolved.note);
  }
  const { [DRAG_ANCHOR_ARG]: _anchor, ...next } = live;
  next[DRAG_TO_REF_ARG] = resolved.ref;
  return next;
}

/**
 * The field a compiled recording step names — the same mapping `anchorFieldName` uses on a
 * FlowAnchor, read off the `by`/`value`/`name` shape `compileAnchorArgs` emits.
 */
function recordedFieldName(step: Record<string, unknown>): string | undefined {
  const by = asString(step['by']);
  if (QueryBy.TESTID === by) {
    return asString(step['value']);
  }
  if (QueryBy.ROLE === by) {
    return asString(step['name']);
  }
  return undefined;
}

/**
 * The page a session's live url is on, as a NAVIGABLE path: pathname + query + hash, with
 * Reticle's own params dropped. Undefined when the session has no url yet.
 *
 * Every recorded page comes from here: a step's page, the route a tape is cut on, and the
 * `startPath` and route `requires` of a saved flow. The pathname alone dropped the query, so a
 * journey leased on `/?showModal=login` saved `startPath: "/"`, and its replay asserted "the modal
 * is absent" on a page where the modal never opens. Under a hash router it dropped the hash too,
 * which made every page `/` (#1411).
 */
export function pageOf(url: string | undefined): string | undefined {
  if (url === undefined) {
    return undefined;
  }
  const parts = routeOfUrl(url);
  return parts === undefined ? undefined : navigablePath(parts);
}

/**
 * What became of the write requests in an act's window.
 *
 * `blocked`: a write the page sent failed at the network level (`status: 0` with an error), which is
 * what an interception outside Reticle looks like from the page (#2321). The drive did not change
 * the data, and a flow saved from it would send the write for real on replay.
 */
export const WriteOutcome = { SENT: 'sent', BLOCKED: 'blocked' } as const;
export type WriteOutcome = (typeof WriteOutcome)[keyof typeof WriteOutcome];

/**
 * Did the app send a write request in this window? A step that did is saved `writes: true`, so a
 * replay does not repeat it unasked. The dev server's own traffic is not the app's. One blocked
 * write makes the window `blocked`: the agent kept a write from happening on purpose.
 */
export function wroteIn(events: readonly ReticleEvent[]): WriteOutcome | undefined {
  let outcome: WriteOutcome | undefined;
  for (const event of events) {
    if (EventType.NET_REQUEST !== event.type) {
      continue;
    }
    const method = asString(event.data['method'])?.toUpperCase() ?? '';
    if (!MUTATING_METHODS.includes(method) || isDevToolingUrl(asString(event.data['url']))) {
      continue;
    }
    if (0 === event.data['status'] && undefined !== asString(event.data['error'])) {
      return WriteOutcome.BLOCKED;
    }
    outcome = WriteOutcome.SENT;
  }
  return outcome;
}

/** `wroteIn` over a session's window, best-effort: the record must never fail the drive it records. */
export function wroteSince(
  session: { eventsSince(since: number): readonly ReticleEvent[] },
  since: number,
): WriteOutcome | undefined {
  try {
    return wroteIn(session.eventsSince(since));
  } catch {
    return undefined;
  }
}

/** What a saved flow could not keep, and the fix. See RecordedStep.unkeptExpect. */
export const UNKEPT_EXPECT =
  'its proved `until` names something a saved flow cannot replay (a session ref such as e12): ' +
  'name the element by testid, role and name, or text, and the check is kept';

/**
 * Capture an act into every in-flight recording, or do nothing when none is running.
 *
 * Every tool that drives the page must call this. reticle_act_and_wait did not, which is the tool
 * the documented agent recipe drives with — so "record start -> drive -> record stop -> flow_save"
 * saved a flow with zero steps.
 */
export function captureAct(
  recordings: {
    active: () => string[];
    capture: (
      step: RecordedStep,
      route?: string,
      session?: string,
      forAmbient?: RecordedStep,
    ) => void;
  },
  args: Record<string, unknown>,
  res: unknown,
  /** Where this step ran, so the ambient tape can be cut into journeys. See RecordedStep.route. */
  route?: string,
  /** The session that acted: only recordings it started take the step. */
  session?: string,
  /** The act's window sent a write request; see `wroteIn`. */
  wrote?: WriteOutcome,
  /** The act as the ambient tape keeps it, when that differs. See RecordingStore.capture. */
  ambientArgs?: Record<string, unknown>,
): void {
  // NO `active()` gate. `RecordingStore.capture` opens the AMBIENT tape on its first step, and that
  // branch was unreachable from here: this returned early whenever nothing was open, and the only
  // thing that opened anything was `reticle_record { action: "start" }`. So the comment on `capture`
  // — "recording is a property of the system rather than a rule an agent has to remember" — was true
  // about the intent and false about the code, and every drive nobody wrapped by hand was discarded.
  //
  // That is the whole supply of regression tests this product could have had for free: few saved
  // flows are mutation-testable and few steps declare a consequence, and a drive that is never
  // recorded cannot contribute to either.
  // A click on Reticle's own panel (the HUD exposed) is not a step of the app's journey: saved, the
  // app's flow pressed Run Harness on replay, a paid drive, under an intent that never named it.
  if (true === asRecord(res)['reticleUi']) {
    return;
  }
  const step = capturedStep(args, res, route, wrote);
  const ambient =
    ambientArgs === undefined ? undefined : capturedStep(ambientArgs, res, route, wrote);
  recordings.capture(step, route, session, ambient);
}

/**
 * A step whose write was blocked is marked like one run against mocks, so its journey is not
 * auto-saved at session end (#2321). The mark is recorder-internal: a saved flow never keeps it.
 */
export function markBlockedWrite(step: RecordedStep, wrote: WriteOutcome | undefined): void {
  if (WriteOutcome.BLOCKED === wrote) {
    step.mocked = true;
  }
}

/** One act as a recorded step, with the claim the agent declared on it. */
function capturedStep(
  args: Record<string, unknown>,
  res: unknown,
  route: string | undefined,
  wrote: WriteOutcome | undefined,
): RecordedStep {
  const step = compileActStep(args, res);
  // Keep the assertion the agent actually made. `act_and_wait { until }` IS the agent saying what
  // success means — the large majority of calls carry one — and dropping it produced a flow graded
  // "assertion-free: it will pass even if the feature is broken", which is the regression-suite
  // story failing at its last step. See enforceableExpect below.
  const declared = args['until'] ?? args['predicate'];
  const expect = enforceableExpect(declared);
  if (expect !== undefined) {
    step.expect = expect;
  } else if (declared !== undefined) {
    step.unkeptExpect = UNKEPT_EXPECT;
  }
  if (route !== undefined) {
    step.page = route;
  }
  const intent = asString(args['intent'])?.trim();
  if (intent !== undefined && intent.length > 0) {
    step.intent = intent;
  }
  if (wrote !== undefined) {
    step.writes = true;
  }
  markBlockedWrite(step, wrote);
  return step;
}

/**
 * Capture an act_and_wait once its verdict is known.
 *
 * The rule act_sequence keeps (#988). A recording somebody opened keeps every claim the agent
 * declared, held or not: dropping a refuted one saved a flow that replayed green on the defect it
 * had caught. The ambient tape keeps a claim only if the action made it hold (`held`), so a flow cut
 * from it never replays a claim that was never once true because of the action. The action is
 * always recorded: replay needs it to reach the next step.
 *
 * Keyed on `held`, not on `verified: yes`. A claim the action made hold under an `unknown` or a
 * contradicted verdict is still what the agent proved about the page, and dropping it left the
 * replay with no check at all. One function decides both tapes: a second rule that took the claim off the tape
 * after the fact ran before this capture, so it took the PREVIOUS step's claim, which had passed.
 */
export function captureVerdictedAct(
  recordings: Parameters<typeof captureAct>[0],
  args: Record<string, unknown>,
  res: unknown,
  route: string | undefined,
  held: boolean,
  session?: string,
  /** The act's window sent a write request; see `wroteIn`. */
  wrote?: WriteOutcome,
): void {
  const { until: _until, predicate: _predicate, ...unproved } = args;
  captureAct(recordings, args, res, route, session, wrote, held ? undefined : unproved);
}

/** Fold a PASSING standalone assertion into the step it proved. See RecordingStore.attachExpect. */
export function captureAssertion(
  recordings: { attachExpect: (expect: Predicate, session?: string) => void },
  raw: unknown,
  session?: string,
): void {
  const expect = enforceableExpect(raw);
  if (expect !== undefined) {
    recordings.attachExpect(expect, session);
  }
}

/**
 * A declared predicate, as a recorded expectation — or nothing.
 *
 * It is now the SAME OBJECT. A step's `expect` is a `Predicate`, so what the agent declared in
 * `until` is what the flow file stores, and there is no conversion left to lose anything in.
 *
 * What was here before was a lossy round trip through a flat struct with one slot per kind. An
 * `allOf[netA, netB]` saved as one of the two with nothing said; anything the struct could not
 * express was dropped, and a filter then removed the kinds replay would not have checked anyway.
 * Every one of those was a claim the agent made and the file did not keep.
 */
function enforceableExpect(raw: unknown): Predicate | undefined {
  if (raw === undefined) {
    return undefined;
  }
  // The flow file's own schema, so capture keeps exactly what a load would accept — a predicate
  // holding a session ref is refused by both, rather than recorded here and rejected on read.
  const parsed = FlowPredicateSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Compile a single reticle_act invocation into a normalized RecordedStep using the action result. Anchor
 * priority mirrors synthesizeAnchor: a data-testid is the gold standard; failing that, the element's
 * component identity / source location (the AUTO-ANCHOR) keeps the step STABLE instead of degrading to
 * a volatile ref. Only when neither is available is the step ref-bound (in-session only).
 */
export function compileActStep(args: Record<string, unknown>, res: unknown): RecordedStep {
  const { args: compiled, stable } = compileAnchorArgs(
    asRecord(res),
    asString(args['ref']) ?? '',
    asString(args['action']) ?? '',
    replayActionArgs(args['args']),
  );
  const timeoutMs = explicitTimeoutMs(args);
  return {
    tool: ReticleTool.ACT,
    stable,
    args: compiled,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

/** Keep only the timeout shape accepted by the public tool, including an intentional zero. */
function explicitTimeoutMs(args: Record<string, unknown>): number | undefined {
  const timeoutMs = args['timeout_ms'];
  return 'number' === typeof timeoutMs &&
    Number.isFinite(timeoutMs) &&
    Number.isInteger(timeoutMs) &&
    0 <= timeoutMs
    ? timeoutMs
    : undefined;
}

/**
 * The ONE anchor chooser: testid (gold) > role+name (identifies an instance) > component/source
 * (the JSX site) > a volatile ref (in-session only).
 *
 * It is shared because it was not: `compileSequenceStep` understood only a testid, so every
 * act_sequence sub-step on a testid-less app compiled to a ref, saved as the degraded `unresolved`
 * sentinel, and drifted on every replay — while a single act on the very same element compiled a
 * perfectly stable anchor.
 */
function compileAnchorArgs(
  r: Record<string, unknown>,
  ref: string,
  action: string,
  actArgs: Record<string, unknown>,
): { args: Record<string, unknown>; stable: boolean } {
  const compiled = anchorArgs(r, ref, action, actArgs);
  // The SDK says the target holds a secret (a password input, whatever its label). Carried beside
  // the anchor so the saved flow redacts the fill by what the field IS, not by what it is called.
  if (true === r['secret']) {
    compiled.args[SECRET_FIELD_ARG] = true;
  }
  return compiled;
}

function anchorArgs(
  r: Record<string, unknown>,
  ref: string,
  action: string,
  rawArgs: Record<string, unknown>,
): { args: Record<string, unknown>; stable: boolean } {
  const actArgs = anchoredDragTarget(action, r, rawArgs);
  // A document-key press with no ref ran live against no element (act-target resolves it to the
  // document), so there is nothing to anchor and nothing missing. It used to fall through to the
  // ref-bound branch with an empty ref, which saved as the degraded placeholder and drifted on every
  // replay with "add a data-testid", on a step that has no element to add one to (#1559).
  if (0 === ref.length && isGlobalPressCall({ action, args: actArgs })) {
    return {
      args: { by: QueryBy.ROLE, value: DOCUMENT_ANCHOR_ROLE, action, args: actArgs },
      stable: true,
    };
  }
  const testid = asString(r['testid']);
  const source = sourceFromResult(r);
  // Several elements carry this test id, so a replay would take the first: anchor on role and name
  // when the element has them, else keep the test id and say how many share it.
  const testidOf =
    'number' === typeof r['testidOf'] && 1 < r['testidOf'] ? r['testidOf'] : undefined;
  const named = asString(r['role']) !== undefined && asString(r['name']) !== undefined;
  if (testid !== undefined && !(testidOf !== undefined && named)) {
    // The testid anchors the step; source rides along purely so a failure can name a file. Carrying
    // both was the point of separating anchor from provenance at capture time.
    const testidArgs: Record<string, unknown> = {
      by: QueryBy.TESTID,
      value: testid,
      action,
      args: actArgs,
    };
    if (source !== undefined) {
      testidArgs['source'] = source;
    }
    if (testidOf !== undefined) {
      testidArgs['of'] = testidOf;
      if ('number' === typeof r['testidNth'] && 0 <= r['testidNth']) {
        testidArgs['nth'] = r['testidNth'];
      }
    }
    return { args: testidArgs, stable: true };
  }
  // Role + NAME before component: a component/source anchor names the JSX site, so every row's copy
  // of the same control collapses onto it. The accessible name separates them, and it is also the
  // only stable anchor an app with no testids has. Measured: three rows' checkboxes compiled to one
  // identical component anchor and replayed onto a single element.
  const role = asString(r['role']);
  const name = asString(r['name']);
  if (role !== undefined && name !== undefined) {
    const roleArgs: Record<string, unknown> = {
      by: QueryBy.ROLE,
      value: role,
      name,
      action,
      args: actArgs,
    };
    if (source !== undefined) {
      roleArgs['source'] = source;
    }
    if ('number' === typeof r['nth'] && 'number' === typeof r['of']) {
      roleArgs['nth'] = r['nth'];
      roleArgs['of'] = r['of'];
    }
    if (Array.isArray(r['within'])) {
      roleArgs['within'] = r['within'];
    }
    return { args: roleArgs, stable: true };
  }
  // A role and NO accessible name (an icon-only button): the role plus the control's position among
  // the nameless controls of that role. Without this branch the step fell to a component anchor or
  // to the stale ref, and a replay on a fresh page could not find the control again.
  if (
    role !== undefined &&
    role !== 'generic' &&
    name === undefined &&
    asString(r['component']) === undefined
  ) {
    const namelessArgs: Record<string, unknown> = {
      by: QueryBy.ROLE,
      value: role,
      action,
      args: actArgs,
    };
    if (source !== undefined) {
      namelessArgs['source'] = source;
    }
    if ('number' === typeof r['nth'] && 'number' === typeof r['of']) {
      namelessArgs['nth'] = r['nth'];
      namelessArgs['of'] = r['of'];
    }
    return { args: namelessArgs, stable: true };
  }
  const component = asString(r['component']);
  if (component !== undefined || source !== undefined) {
    const componentArgs: Record<string, unknown> = { by: QueryBy.COMPONENT, action, args: actArgs };
    if (component !== undefined) {
      componentArgs['component'] = component;
    }
    if (source !== undefined) {
      componentArgs['source'] = source;
    }
    // Which of the elements this anchor matches was acted on: a list renders every item from one site.
    // The element's own words, when it has no accessible name: they survive a change of layout.
    const ownText = asString(r['ownText']);
    if (ownText !== undefined && ownText.length > 0) {
      componentArgs['text'] = ownText;
    }
    // The role, too: a nameless control with no own words has no other identity a layout keeps.
    const role = asString(r['role']);
    if (role !== undefined && role.length > 0) {
      componentArgs['role'] = role;
    }
    if ('number' === typeof r['componentNth'] && 'number' === typeof r['componentOf']) {
      componentArgs['nth'] = r['componentNth'];
      componentArgs['of'] = r['componentOf'];
    }
    return { args: componentArgs, stable: true };
  }
  return { args: { ref, action, args: actArgs }, stable: false };
}

/**
 * Compile an reticle_act_sequence invocation, normalizing each sub-step through the SAME anchor
 * priority a single act uses (see compileAnchorArgs) — not testid-or-nothing, which is what made
 * every sequence unreplayable on an app without testids.
 */
export function compileSequenceStep(args: Record<string, unknown>, res: unknown): RecordedStep {
  const inputSteps = Array.isArray(args['steps']) ? args['steps'] : [];
  const resolved = Array.isArray(asRecord(res)['steps'])
    ? (asRecord(res)['steps'] as unknown[])
    : [];
  let stable = inputSteps.length > 0;
  // A declared `expect` that a flow cannot keep (a session ref), said on save as for a single act (#2188).
  let unkept = false;
  const subSteps = inputSteps.flatMap((raw, i) => {
    // A step on Reticle's own panel is not a step of the app's journey, as for a single act.
    if (true === asRecord(resolved[i])['reticleUi']) {
      return [];
    }
    const step = asRecord(raw);
    const compiled = compileAnchorArgs(
      asRecord(resolved[i]),
      asString(step['ref']) ?? '',
      asString(step['action']) ?? '',
      replayActionArgs(step['args']),
    );
    if (!compiled.stable) {
      stable = false;
    }
    // Each sub-step keeps its OWN declared consequence. A sequence records one step and replays as
    // one batch, but what each step CLAIMED is per step -- folding them together would let one
    // signal answer for every click in the journey.
    const expect = enforceableExpect(step['expect']);
    if (expect === undefined && step['expect'] !== undefined) {
      unkept = true;
    }
    return [expect === undefined ? compiled.args : { ...compiled.args, expect }];
  });
  const timeoutMs = explicitTimeoutMs(args);
  // The pace is part of what the sequence did: replay at the default settle answered differently (#2130).
  const burst = args['burst'];
  const burstMs =
    'number' === typeof burst && Number.isFinite(burst) && 0 <= burst ? burst : undefined;
  return {
    tool: ReticleTool.ACT_SEQUENCE,
    stable,
    args: { steps: subSteps },
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(burstMs === undefined ? {} : { burstMs }),
    ...(unkept ? { unkeptExpect: UNKEPT_EXPECT } : {}),
  };
}

/**
 * Resolve a recorded step's element to a live ref, by whichever anchor the compiler chose.
 *
 * Every anchor the compiler can EMIT must be resolvable here. It could not be: `compileActStep`
 * emits `by: component` steps (and marks them `stable: true`), and this function only understood
 * `testid` — so every component-anchored step failed with "no testid or ref to resolve", and the
 * `stable` flag on it was a claim the replayer could not honour. Measured on a console with 5 steps:
 * the 2 with testids replayed, the 3 without were unreplayable, and the flow reported ok:false at
 * the first of them.
 */
/**
 * A recorded anchor that matched nothing on the page as it is now. A sequence tells it apart from a
 * failed query: an earlier sub-step can still render the control.
 */
class AnchorNotOnPage extends Error {}

async function resolveRef(
  session: {
    command(
      name: string,
      args?: Record<string, unknown>,
      timeoutMs?: number,
    ): Promise<CommandResult>;
  },
  step: Record<string, unknown>,
): Promise<{ ref: string; note?: string }> {
  // Dispatched the way it ran live: at the document, with no ref. See compileAnchorArgs.
  if (isDocumentPress(step)) {
    return { ref: '' };
  }
  const by = asString(step['by']);
  const value = asString(step['value']);
  if (by === QueryBy.TESTID && value !== undefined) {
    const result = await session.command(ReticleCommand.QUERY, { by, value });
    if (!result.ok) {
      throw new Error(result.error ?? 'query failed');
    }
    const refs = queryRefs(result);
    const ref = refs[0];
    if (ref === undefined) {
      throw new AnchorNotOnPage(`testid '${value}' did not resolve in current page`);
    }
    return refs.length > 1 ? { ref, note: ambiguousTestidNote(value) } : { ref };
  }
  // Role + accessible NAME: the anchor that distinguishes one row's control from another's, which
  // neither a testid-less app nor a shared JSX source location can do.
  if (by === QueryBy.ROLE && value !== undefined) {
    const name = asString(step['name']);
    const query: Record<string, unknown> = { by, value, ...(name === undefined ? {} : { name }) };
    const result = await session.command(ReticleCommand.QUERY, query);
    if (!result.ok) {
      throw new Error(result.error ?? 'query failed');
    }
    const refs = name === undefined ? namelessRefs(result) : queryRefs(result);
    const meant = refFor(step, refs);
    const ref = meant ?? refs[0];
    if (ref === undefined) {
      throw new AnchorNotOnPage(
        name === undefined
          ? `no ${value} with no accessible name resolved in current page`
          : `${value} named '${String(name)}' did not resolve in current page`,
      );
    }
    return meant === undefined ? { ref, note: ambiguousRoleNote(value, String(name)) } : { ref };
  }
  if (by === QueryBy.COMPONENT) {
    const component = asString(step['component']);
    const source = step['source'];
    const query: Record<string, unknown> = {
      by,
      ...(component === undefined ? {} : { component, value: component }),
      ...(source === undefined ? {} : { source }),
    };
    const result = await session.command(ReticleCommand.QUERY, query);
    if (!result.ok) {
      throw new Error(result.error ?? 'query failed');
    }
    const refs = queryRefs(result);
    const ref = refs[0];
    if (ref === undefined) {
      throw new AnchorNotOnPage(`component '${String(component)}' did not resolve in current page`);
    }
    // A source location identifies a JSX SITE, not an instance: one `<input>` inside a row renders
    // once per row and every one of them shares this anchor. Saying so is the difference between a
    // replay that repeated itself and a replay that reports it might have.
    return refs.length > 1
      ? {
          ref,
          note: `component anchor matched ${String(refs.length)} elements — replayed the first`,
        }
      : { ref };
  }
  const ref = asString(step['ref']);
  if (ref === undefined || 0 === ref.length) {
    throw new Error('step has no resolvable anchor (testid, role+name, component) and no ref');
  }
  return { ref, note: 'replayed by stale ref (not portable across sessions)' };
}

/**
 * A compiled step that presses a document key at no element (#1559).
 *
 * Both halves are required. The anchor alone is not enough, because a hand-edited `role: document`
 * on a click would then dispatch that click at nothing; and the press alone is not enough, because a
 * recorded Escape aimed at a named element keeps that element.
 */
export function isDocumentPress(step: Record<string, unknown>): boolean {
  return (
    QueryBy.ROLE === step['by'] &&
    DOCUMENT_ANCHOR_ROLE === step['value'] &&
    undefined === step['name'] &&
    isGlobalPressCall({ action: step['action'], args: step['args'] })
  );
}

interface ReplayStepResult {
  tool: string;
  ok: boolean;
  error?: string;
  note?: string;
  /**
   * Where this step lives, rendered, when the program is a composite.
   *
   * `mid#0 (invoked from top#0)`. Absent for a flat program, where the position in this array is
   * already the answer and an address would be noise on every step of every replay.
   */
  at?: string;
}

/** Re-execute every step of a compiled program in order, stopping at the first failure. */
export async function replayProgram(
  session: Session,
  program: CompiledProgram,
  confirmDangerous = false,
  /**
   * How to find an invoked document. Absent means this replayer cannot follow one — and an
   * unfollowable invocation FAILS rather than being skipped, because a composite that reports green
   * having silently not run a sub-journey is the false green this layer exists to prevent, arriving
   * through the feature meant to strengthen it.
   */
  resolve?: (name: string) => CompiledProgram | undefined,
  /** The invocation chain that reached this program, nearest caller first. Empty at the top. */
  via: readonly { flow: string; step: number }[] = [],
): Promise<ReplayStepResult[]> {
  const results: ReplayStepResult[] = [];
  const refused =
    confirmDangerous || via.length > 0 ? undefined : firstDestructiveProgramStep(program, resolve);
  if (refused !== undefined) {
    return [
      {
        tool: program.steps[refused.step]?.tool ?? ReticleTool.ACT,
        ok: false,
        error: refused.error,
      },
    ];
  }
  let index = -1;
  for (const step of program.steps) {
    index += 1;
    if (step.invoke !== undefined) {
      const site = { flow: program.name, step: index, via };
      const address = formatStepAddress(site);
      const chain = [...via.map((v) => v.flow), program.name];
      if (chain.includes(step.invoke)) {
        // Typecheck catches this at rest and the replayer does not trust it: the document set can
        // change between the check and the run, and an infinite replay is not a thing to find out
        // about live.
        results.push({
          tool: step.tool,
          ok: false,
          at: address,
          error: `invocation returns to a document already running: ${[...chain, step.invoke].join(' → ')}`,
        });
        break;
      }
      const sub = resolve?.(step.invoke);
      if (sub === undefined) {
        results.push({
          tool: step.tool,
          ok: false,
          at: address,
          error: invokedFlowMissing(step.invoke),
        });
        break;
      }
      results.push({ tool: step.tool, ok: true, at: address, note: `entered ${step.invoke}` });
      const nested = await replayProgram(session, sub, confirmDangerous, resolve, [
        { flow: program.name, step: index },
        ...via,
      ]);
      results.push(...nested);
      if (nested.some((r) => !r.ok)) {
        break;
      }
      continue;
    }
    try {
      if (step.tool === ReticleTool.ACT_SEQUENCE) {
        const subs = Array.isArray(step.args['steps']) ? step.args['steps'] : [];
        const notes: string[] = [];
        let batch: LiveSubStep[] = [];
        let r: CommandResult | undefined;
        for (const raw of subs) {
          const sub = asRecord(raw);
          let found: { ref: string; note?: string };
          try {
            found = await resolveRef(session, sub);
          } catch (error: unknown) {
            if (!(error instanceof AnchorNotOnPage) || 0 === batch.length) {
              throw error;
            }
            // An earlier sub-step can render this one: a select mounts the field for its choice
            // (#2279). Run the sub-steps found so far, then look again, as the live drive does.
            r = await sendSequence(session, batch);
            batch = [];
            if (!r.ok) {
              break;
            }
            found = await resolveAfterBatch(session, sub);
          }
          if (found.note !== undefined) {
            notes.push(found.note);
          }
          batch.push({
            ref: found.ref,
            action: asString(sub['action']) ?? '',
            args: await resolveActionArgs(
              session,
              sub['args'],
              confirmDangerous,
              recordedFieldName(sub),
              notes,
            ),
          });
        }
        if (r === undefined || (r.ok && batch.length > 0)) {
          r = await sendSequence(session, batch);
        }
        results.push(buildResult(step.tool, r.ok, r.error, notes));
        if (!r.ok) {
          break;
        }
      } else {
        const { ref, note } = await resolveRef(session, step.args);
        const notes = note === undefined ? [] : [note];
        session.beginAction(ReticleTool.REPLAY, { ref });
        let r;
        try {
          r = await session.command(ReticleCommand.ACT, {
            ref,
            action: asString(step.args['action']) ?? '',
            args: await resolveActionArgs(
              session,
              step.args['args'],
              confirmDangerous,
              recordedFieldName(step.args),
              notes,
            ),
          });
        } finally {
          session.finishAction();
        }
        results.push(buildResult(step.tool, r.ok, r.error, notes));
        if (!r.ok) {
          break;
        }
      }
    } catch (e) {
      results.push({
        tool: step.tool,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
      break;
    }
  }
  return results;
}

/** One sub-step of a recorded sequence, bound to a live ref. */
type LiveSubStep = { ref: string; action: string; args: Record<string, unknown> };

/**
 * How many more looks a sub-step gets after the sub-steps before it ran, and the wait between them.
 * The page renders what an action mounts after the action returns, so the first look can be early.
 */
const LATE_ANCHOR_ATTEMPTS = 8;
const LATE_ANCHOR_DELAY_MS = 150;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Send sub-steps to the page as one ACT_SEQUENCE. */
async function sendSequence(
  session: Session,
  steps: readonly LiveSubStep[],
): Promise<CommandResult> {
  // Attribute the step's effects to the step: unattributed effects are learned as ambient
  // churn on the regions the flow exercises, which teaches the settle oracle to ignore them.
  session.beginAction(ReticleTool.REPLAY, { steps: steps.length });
  try {
    // DIVERGENCE: replay sends batched ACT_SEQUENCE commands to the browser;
    // live (tools/act-tools.ts) sends N individual ACT commands for per-step timeout +
    // progress. A bug in either is invisible from the other.
    return await session.command(ReticleCommand.ACT_SEQUENCE, { steps });
  } finally {
    session.finishAction();
  }
}

/** Find a sub-step that an earlier sub-step can render. Give the page time to mount it. */
async function resolveAfterBatch(
  session: Session,
  sub: Record<string, unknown>,
): Promise<{ ref: string; note?: string }> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await resolveRef(session, sub);
    } catch (error: unknown) {
      if (!(error instanceof AnchorNotOnPage) || attempt >= LATE_ANCHOR_ATTEMPTS) {
        throw error;
      }
    }
    await sleep(LATE_ANCHOR_DELAY_MS);
  }
}

function buildResult(
  tool: string,
  ok: boolean,
  error: string | undefined,
  notes: string[],
): ReplayStepResult {
  const base: ReplayStepResult = { tool, ok };
  if (!ok) {
    base.error = error ?? 'command failed';
  }
  if (notes.length > 0) {
    base.note = notes.join('; ');
  }
  return base;
}

/**
 * Capture an act_and_wait once its verdict is known, and retire an older `last-journey`.
 *
 * `last-journey` is the last reticle_act { steps }. When an act_and_wait proved something after
 * it, a save of that name kept the older journey as if it were the action just proved (#2637). The
 * save now refuses and names the flow that session end saves the act_and_wait as.
 */
export function captureProvedAct(
  recordings: RecordingStore,
  args: Record<string, unknown>,
  res: unknown,
  route: string | undefined,
  held: boolean,
  session?: string,
  wrote?: WriteOutcome,
): void {
  const before = recordings.peekAmbient(session)?.steps.length ?? 0;
  captureVerdictedAct(recordings, args, res, route, held, session, wrote);
  const tape = recordings.peekAmbient(session);
  if (!held || tape === undefined || tape.steps.length <= before) {
    return;
  }
  // The tape as it is now. The drive flow name is compiled from it only when a save refuses.
  const now = { ...tape, steps: tape.steps.slice() };
  recordings.discardCompiled(JOURNEY_RECORDING, () =>
    journeyOvertaken(driveFlowsFrom(now).programs.at(-1)?.name),
  );
}
