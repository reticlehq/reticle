/**
 * The native-input attempt — everything that decides whether a pointer action is driven through a
 * real input provider or falls back to the occlusion-honest synthetic path, and WHY.
 *
 * Split out of act-tools.ts along its natural seam: the act tools care only about the outcome
 * (`result` defined = it went native), never about provider availability, box resolution,
 * drag-target inspection or the reason taxonomy.
 *
 * Also hosts `rewriteUploadArgs` — the daemon-side path that lets an agent name a file on disk
 * and have its REAL bytes reach the browser's `<input type="file">`. The browser SDK cannot read
 * the filesystem; the daemon can. The rewrite happens here, before the ACT command crosses the
 * bridge, so the browser side sees a normal `{ content, name, type }` call and `assertUploadArgs`
 * keeps its invariant (no fabricated bytes, no silently-dropped keys).
 *
 * Trust boundary: scoped to the project root (one level above `deps.reticleRoot`) plus any
 * opt-in `uploadRoots` declared in `.reticle.json`, resolved through `realpath` so symlinks
 * cannot escape an allowed root. Sensitive files (.env*, .git/, *.pem, id_*, .npmrc) are denied
 * with a message that says why. The cap is derived from the bridge's own MAX_MESSAGE_BYTES with
 * the base64 4/3 inflation factor applied, so the encoded payload always fits in one WebSocket
 * frame.
 */
import {
  ACT_POINT_ARG,
  ActionType,
  actPointProblem,
  isPeerRealm,
  boxFractionFromArgs,
  clickInputProblem,
  DRAG_TO_POINT_ARG,
  DriveErrorCode,
  ElementState,
  INSPECT_IN_VIEWPORT_FIELD,
  INSPECT_REVEAL_ARG,
  InputMode,
  InputModeReason,
  ReticleCommand,
  UploadArg,
} from '@reticlehq/core';
import type { Session } from '@/portal/session/session.js';
import type { ElementBox, RealInputArgs } from '@/portal/input/real-input.js';
import {
  boxPoint,
  DriveError,
  isRealInputAction,
  unspellablePressReason,
} from '@/portal/input/real-input.js';
import { assertDragNotDestructive, assertNotDestructive } from './act/act-danger.js';
import { assertNativeAllowed } from '@/portal/production/production-drive.js';
import { DIALOG_CONSENT_ARG, NATIVE_INPUT_ARG, type CommandResult } from '@reticlehq/core';
import { asNumber, asRecord, asString } from '@reticlehq/core';
import { type ToolDeps, commandOrThrow } from './tool-kit.js';
import { asBox } from './act/act-helpers.js';
import { isStaleRefError } from './act/act-sequence-retry.js';
import { rewriteUploadArgs, uploadViaLease } from './upload-file.js';

export { rewriteUploadArgs };

interface RealActResult {
  /** Defined only on a successful native action; `undefined` means the synthetic path runs. */
  result: unknown;
  settled: boolean;
  /** Set when a provider was available but threw — surfaces the fallback to the agent. */
  fellBack?: boolean;
  /** Why we went synthetic despite a configured provider (field bug #2: never a silent fallback). */
  reason?: InputModeReason;
}

/** Synthetic outcome with a diagnostic reason (provider configured but native input skipped). */
function synthetic(reason?: InputModeReason): RealActResult {
  return reason === undefined
    ? { result: undefined, settled: false }
    : { result: undefined, settled: false, reason };
}

/** The act's args, as the real-input driver reads them. */
function performArgsOf(inner: Record<string, unknown>): RealInputArgs {
  const performArgs: RealInputArgs = {};
  const value = asString(inner['value']);
  if (value !== undefined) {
    performArgs.value = value;
  }
  const text = asString(inner['text']);
  if (text !== undefined) {
    performArgs.text = text;
  }
  const key = asString(inner['key']);
  if (key !== undefined) {
    performArgs.key = key;
  }
  const modifiers = inner['modifiers'];
  if (Array.isArray(modifiers)) {
    performArgs.modifiers = modifiers.filter((m): m is string => 'string' === typeof m);
  }
  // A held key is the whole point of a hold-to-confirm control, and the synthetic path has honoured
  // `holdMs` all along. Not forwarding it made the real keyboard the WEAKER of the two paths: it
  // drove the key instantly and reported a hold that never held.
  const button = asString(inner['button']);
  if (button !== undefined) {
    performArgs.button = button;
  }
  const holdMs = asNumber(inner['holdMs']);
  if (holdMs !== undefined) {
    performArgs.holdMs = holdMs;
  }
  // A point inside the target: a canvas has no child elements, so its centre is not enough.
  const at = boxFractionFromArgs(inner, ACT_POINT_ARG);
  if (at !== undefined) {
    performArgs.at = at;
  }
  const to = boxFractionFromArgs(inner, DRAG_TO_POINT_ARG);
  if (to !== undefined) {
    performArgs.to = to;
  }
  // `keys` and `code` are read but not forwarded: both are routed away by the caller — a multi-key
  // sequence and an explicit physical code have no driver spelling — so carrying them into the
  // provider would only invite it to guess at a gesture the caller did not ask for.
  return performArgs;
}

/** The fields an act result names its element by, which the flow recorder anchors a step on. */
const ANCHOR_FIELDS = [
  'testid',
  'testidOf',
  'component',
  'source',
  'role',
  'name',
  'nth',
  'of',
  'componentNth',
  'componentOf',
  'ownText',
  'secret',
  'within',
];

/**
 * Press with a leased page's real keyboard, or undefined when this session is not such a lease.
 *
 * A lease is Reticle's own Playwright page, so it has a real keyboard with no `reticle drive`
 * provider configured. Without this, Tab moved no focus and Enter or Space on a focused button did
 * nothing, so a keyboard-only journey could be audited and never driven.
 *
 * A press that names an element focuses it first, inside the caller's `beginAction` window, the
 * way a person tabs to a control and then presses the key. An element that does not take focus
 * keeps the in-page press, with the reason: a person's keyboard could not reach it either.
 * ponytail: lease only; the drive provider keeps its documented element-press rule.
 */
/**
 * Put focus on a press's target, as a person does before they press a key in a field.
 *
 * A real keyboard cannot aim at an element, but focus can: focus the element, confirm it holds
 * focus, and the real key then lands there, with every default action a browser gives a trusted
 * key (an Enter in a text field submits its form). Returns what the focused element is called, so
 * the saved step can find it again (the real keyboard reports no element of its own), or
 * `undefined` when the element did not take focus. No ref: nothing to focus, nothing to name.
 */
async function focusForPress(
  deps: ToolDeps,
  session: Session,
  ref: string,
): Promise<Record<string, unknown> | undefined> {
  if (0 === ref.length) {
    return {};
  }
  const focus = asRecord(
    await commandOrThrow(deps, session.id, ReticleCommand.ACT, {
      ref,
      action: ActionType.FOCUS,
      args: {},
    }),
  );
  const inspected = asRecord(
    await commandOrThrow(deps, session.id, ReticleCommand.INSPECT, { ref }),
  );
  const states = Array.isArray(inspected['states']) ? inspected['states'] : [];
  if (!states.includes(ElementState.FOCUSED)) {
    return undefined;
  }
  return Object.fromEntries(ANCHOR_FIELDS.flatMap((k) => (k in focus ? [[k, focus[k]]] : [])));
}

async function pressOnLease(
  deps: ToolDeps,
  session: Session,
  ref: string,
  inner: Record<string, unknown>,
): Promise<RealActResult | undefined> {
  const pool = deps.pool;
  if (pool === undefined || !pool.hasKeyboard(session.id)) {
    return undefined;
  }
  const unspellable = unspellablePressReason('', inner);
  if (unspellable !== undefined) {
    return synthetic(unspellable);
  }
  const anchor = await focusForPress(deps, session, ref);
  if (anchor === undefined) {
    return synthetic(InputModeReason.TARGET_NOT_FOCUSABLE);
  }
  // The positive yes to a `confirm()` this press opens, set only from the caller's own flag (#2167).
  const acceptConfirm = true === inner[DIALOG_CONSENT_ARG];
  const performed = await pool.pressLease(session.id, performArgsOf(inner), acceptConfirm);
  if (performed?.performed !== true) {
    return undefined;
  }
  return {
    result: {
      ...anchor,
      performed: true,
      action: ActionType.PRESS,
      inputMode: InputMode.REAL,
      ...(performed.heldMs !== undefined ? { heldMs: performed.heldMs } : {}),
    },
    settled: true,
  };
}

/**
 * Filler for the provider signature, which demands a box on every action.
 *
 * No coordinate is derived from it and none is reported back: `performGesture` returns before it
 * reads the box on a press, because a key addresses focus rather than a point.
 */
const PRESS_HAS_NO_BOX: ElementBox = { x: 0, y: 0, width: 0, height: 0 };

/**
 * Hover without a native pointer is a false success: synthetic mouseover reports dispatched and
 * settled while CSS `:hover` never applies. Same refusal shape as contenteditable — name the gap
 * rather than pretend the action ran.
 */
export const HOVER_NEEDS_POINTER_MSG =
  'cannot hover without a real pointer — CSS :hover only applies to a native mouse move, never to a synthetic mouseover';

/** A hover target the page could not bring into the viewport. The pointer would miss it. */
export const HOVER_OFF_VIEWPORT_MSG =
  'cannot hover: the target is outside the viewport and could not be scrolled into view, so a real pointer would miss it';

/** What a real gesture knows about its element after the page was asked to show it. */
interface RevealedTarget {
  inspected: unknown;
  /** False only when the page said so. An SDK that does not report the field is unknown, not out. */
  inView: boolean;
  scrolled: boolean;
}

/**
 * INSPECT a ref for a real gesture, asking the page to scroll it into view first (#1711).
 *
 * A real gesture aims at coordinates. An element above or below the viewport has a box off the page,
 * so the pointer lands on nothing while the provider reports `performed: true`. The synthetic path
 * scrolls the target in first; this gives the real path the same step in the same round trip.
 */
async function inspectRevealed(
  deps: ToolDeps,
  session: Session,
  ref: string,
): Promise<RevealedTarget> {
  const inspected = await commandOrThrow(deps, session.id, ReticleCommand.INSPECT, {
    ref,
    [INSPECT_REVEAL_ARG]: true,
  });
  const record = asRecord(inspected);
  // Read the page's own measurement, taken after the scroll. `states` is no substitute: INSPECT
  // builds it with `describe()`, which never adds `inViewport`, so every element read as out.
  const inView = false !== record[INSPECT_IN_VIEWPORT_FIELD];
  return { inspected, inView, scrolled: true === record['scrolledIntoView'] };
}

/**
 * The role and accessible name INSPECT read for a hovered element (#2431).
 *
 * A real pointer reports no element, so a hover result had no field to anchor the saved step on,
 * and the step was saved as degraded. A click result carries these fields from the page.
 */
function hoverTarget(inspected: unknown): Record<string, string> {
  const record = asRecord(inspected);
  const role = asString(record['role']);
  const name = asString(record['name']);
  if (role === undefined || 0 === role.length || name === undefined || 0 === name.length) {
    return {};
  }
  return { role, name };
}

function hoverSucceeded(
  center: { cx: number; cy: number },
  scrolled: boolean,
  target: Record<string, string>,
): RealActResult {
  return {
    result: {
      performed: true,
      center,
      action: ActionType.HOVER,
      ...(scrolled ? { scrolledIntoView: true } : {}),
      ...target,
    },
    settled: true,
  };
}

/**
 * Drive hover through a real pointer (CDP provider, then a leased Playwright page), or refuse.
 *
 * A leased tab already owns Chromium — the pool can move the mouse even when `reticle drive` /
 * `RETICLE_CDP_URL` never configured a provider. Falling through to synthetic dispatch is the
 * bug: the tool reports done and the styles never ran.
 */
async function hoverForReal(
  deps: ToolDeps,
  session: Session,
  ref: string,
  inner: Record<string, unknown>,
  provider: ToolDeps['realInput'],
): Promise<RealActResult> {
  const providerReady = provider !== undefined && (await provider.isAvailableFor(session.url));
  if (!providerReady && deps.pool === undefined) {
    throw new Error(HOVER_NEEDS_POINTER_MSG);
  }

  const { inspected, inView, scrolled } = await inspectRevealed(deps, session, ref);
  assertNotDestructive(ActionType.HOVER, inner, inspected);
  const box = asBox(inspected);
  if (box === undefined) {
    throw new Error(HOVER_NEEDS_POINTER_MSG);
  }
  if (!inView) {
    throw new Error(HOVER_OFF_VIEWPORT_MSG);
  }

  const at = boxFractionFromArgs(inner, ACT_POINT_ARG);
  if (providerReady && provider !== undefined) {
    try {
      const performed = await provider.perform(
        session.url,
        ActionType.HOVER,
        box,
        at === undefined ? {} : { at },
      );
      // Hover always has a resolved box, so there is always a center to report: the provider's own
      // reading, or the box's if it reported none. Both are the same point, not a fabricated one.
      if (performed.performed) {
        return hoverSucceeded(
          performed.center ?? boxPoint(box, at),
          scrolled,
          hoverTarget(inspected),
        );
      }
    } catch {
      // A provider error used to fall back to synthetic dispatch. For hover that is a lie.
    }
  }

  const { cx, cy } = boxPoint(box, at);
  if (true === (await deps.pool?.hoverLease(session.id, cx, cy))) {
    return hoverSucceeded({ cx, cy }, scrolled, hoverTarget(inspected));
  }

  throw new Error(HOVER_NEEDS_POINTER_MSG);
}

/**
 * Attempt to drive a pointer action via native input. Returns a synthetic outcome (with a
 * `reason` when a provider is configured) whenever the synthetic path should run — no matching
 * page, unresolvable box, declined, etc. A throw inside the provider becomes a synthetic fallback
 * flagged with `fellBack`. `result` is defined only on a real success.
 *
 * Hover is the exception: it never returns synthetic. CSS `:hover` is not applied by
 * `dispatchEvent`, so a synthetic success is the defect. The call either drives a real pointer
 * or throws.
 */
export async function tryRealInput(
  deps: ToolDeps,
  session: Session,
  ref: string,
  action: ActionType,
  args: Record<string, unknown>,
): Promise<RealActResult> {
  const provider = deps.realInput;
  const inner = asRecord(args['args']);
  const askedForNative = true === inner[NATIVE_INPUT_ARG];
  // The page refuses the same point on the synthetic path, with the same sentence.
  // A desktop session takes the window action and the points of a picture; a page refuses them.
  const pointProblem = actPointProblem(action, inner, isPeerRealm(session.runtime));
  if (pointProblem !== undefined) {
    throw new Error(`cannot ${action}: ${pointProblem}`);
  }
  // A desktop realm moves its own pointer and keys (`foreground`). The route below is a page's: a
  // hover was refused there with "cannot hover without a real pointer", and never reached the realm.
  if (isPeerRealm(session.runtime)) {
    return synthetic(InputModeReason.REALM_OWN_INPUT);
  }
  if (action === ActionType.HOVER) {
    return hoverForReal(deps, session, ref, inner, provider);
  }
  // The production policy judges a command by the control it names, when the daemon dispatches
  // it. A native key goes to whatever holds focus, so the policy cannot see what it presses. On a
  // production drive a press runs in the page, where the daemon judges it.
  if (action === ActionType.PRESS && session.production !== undefined) {
    return synthetic(InputModeReason.PRODUCTION_PRESS_IN_PAGE);
  }
  if (provider === undefined) {
    if (action === ActionType.PRESS) {
      const leased = await pressOnLease(deps, session, ref, inner);
      if (leased !== undefined) {
        return leased;
      }
    }
    // Silent by default: with no provider EVERY action is synthetic, and a reason on all of them is
    // noise on the most-used tool in the product. But an agent that passed native:true asked a
    // question and got the opposite answer — reported from the field as a silent downgrade that cost
    // real debugging time, because the tool description promises a reason is "never silent".
    return askedForNative ? synthetic(InputModeReason.NOT_CONFIGURED) : synthetic();
  }
  // Two `press`es this module will NOT drive, and neither is a fallback — the reason says which
  // one was asked for, instead of a different gesture being sent. See `unspellablePressReason`.
  // A press aimed at an element is focused first (focusForPress), as on a lease; only a chord and
  // an explicit key code stay in the page.
  if (action === ActionType.PRESS) {
    const unspellable = unspellablePressReason('', inner);
    if (unspellable !== undefined) {
      return synthetic(unspellable);
    }
  }

  if (!isRealInputAction(action)) {
    return synthetic(InputModeReason.NOT_POINTER);
  } // fill/type stay synthetic

  // "Don't click, run the code": a click/dblclick runs the occlusion-honest SYNTHETIC path by default
  // even with a provider configured — no coordinate gesture to be intercepted by the HUD or missed
  // off-screen. Opt into a trusted native click with args.native:true (file pickers, clipboard,
  // isTrusted-gated handlers). hover/drag genuinely need native pointer state, so they stay real.
  if ((action === ActionType.CLICK || action === ActionType.DBLCLICK) && !askedForNative) {
    return synthetic(InputModeReason.SYNTHETIC_CLICK_PREFERRED);
  }
  // The page refuses the same arguments on the synthetic path. A native click must not drop one.
  if (action === ActionType.CLICK || action === ActionType.DBLCLICK) {
    const problem = clickInputProblem(action, inner);
    if (problem !== undefined) {
      throw new Error(`cannot ${action}: ${problem}`);
    }
  }

  // Under version skew CDP is unusable while DOM tools still work (#688). Surface the skew sentence
  // rather than "page not correlated" / a silent provider-error fallback — those send the agent
  // hunting a dead context that is not dead.
  //
  // `press` is exempt, and it is the one action where throwing would take something away: a
  // document key is dispatched entirely in the page, so it does not need CDP at all and has always
  // worked under skew. Routing it into real input made it reach this line for the first time, and
  // throwing here would turn a working synthetic press into a hard failure. It falls through to
  // `isAvailableFor` instead, and a driver that really is dead answers PROVIDER_ERROR with the
  // usual `fellBack` — still a signal, just not a refusal.
  if (action !== ActionType.PRESS && session.versionSkew !== undefined) {
    throw new Error(session.versionSkew);
  }

  if (!(await provider.isAvailableFor(session.url))) {
    return synthetic(InputModeReason.PAGE_NOT_CORRELATED);
  }

  const performArgs = performArgsOf(inner);

  // A key addresses focus, not a point: focus the target (if any), then skip INSPECT and the box.
  if (action === ActionType.PRESS) {
    const anchor = await focusForPress(deps, session, ref);
    if (anchor === undefined) {
      return synthetic(InputModeReason.TARGET_NOT_FOCUSABLE);
    }
    try {
      const performed = await provider.perform(session.url, action, PRESS_HAS_NO_BOX, performArgs);
      if (!performed.performed) {
        return synthetic(InputModeReason.PROVIDER_DECLINED);
      }
      // No `center`: a key addresses focus, not a point. The placeholder's zero happened nowhere.
      //
      // `heldMs` IS forwarded, and it is the whole reason this object is not just the three fields
      // above: `reticle_act`'s description promises `effect.heldMs` reports the hold actually
      // achieved, and on the real path the act result IS the `effect` block. Dropping it here made
      // that promise true on the synthetic path and silently false on the one this release added
      // `holdMs` to — an agent checking for an armed hold-to-confirm control read `undefined`.
      return {
        result: {
          ...anchor,
          performed: true,
          action,
          inputMode: performed.inputMode,
          ...(performed.heldMs !== undefined ? { heldMs: performed.heldMs } : {}),
        },
        settled: true,
      };
    } catch (error) {
      // The ONE failure that must not fall back. Every other throw means the gesture did not
      // happen, and the synthetic path is the honest answer. A release that failed means the
      // gesture DID happen and the key may still be down — replaying it synthetically presses the
      // same key a second time on top of a keyboard that is already holding something, which is
      // the corruption the release exists to prevent. Refusing is the only answer that cannot
      // make it worse.
      if (error instanceof DriveError && error.code === DriveErrorCode.RELEASE_FAILED) {
        throw error;
      }
      // No skew re-throw here, unlike the pointer path below: this action has a working synthetic
      // route (see the skew check above), so the honest answer to a driver that threw is the
      // fallback, not a refusal.
      return {
        result: undefined,
        settled: false,
        fellBack: true,
        reason: InputModeReason.PROVIDER_ERROR,
      };
    }
  }

  const source = await inspectRevealed(deps, session, ref);
  const { inspected } = source;
  let { scrolled } = source;
  assertNotDestructive(action, inner, inspected);
  await assertNativeAllowed(session.production, action, inspected);
  let box = asBox(inspected);
  // A box outside the viewport after the reveal is a gesture that would land on nothing. The
  // synthetic path scrolls and hit-tests on its own, so it is the honest answer.
  if (box === undefined || !source.inView) {
    return synthetic(InputModeReason.ELEMENT_NOT_LOCATABLE);
  }

  let toBox: ElementBox | undefined;
  const toRef = asString(inner['toRef']);
  // A drag that names only its end point moves inside the source, such as a stroke on one canvas.
  if (action === ActionType.DRAG && toRef === undefined && performArgs.to !== undefined) {
    toBox = box;
  } else if (action === ActionType.DRAG) {
    if (toRef === undefined) {
      return synthetic(InputModeReason.DRAG_TARGET_UNRESOLVED);
    }
    const target = await inspectRevealed(deps, session, toRef);
    const targetInspected = target.inspected;
    // A drag is judged on BOTH ends: dropping onto "Trash" is destructive however innocent the
    // thing being dragged looks.
    assertDragNotDestructive(inner, inspected, targetInspected);
    toBox = asBox(targetInspected);
    if (toBox === undefined || !target.inView) {
      return synthetic(InputModeReason.DRAG_TARGET_UNRESOLVED);
    }
    // Scrolling the drop target in can carry the source out, so read the source again. Only when
    // the page moved. If the page has to scroll AGAIN to show the source, the two ends do not fit on
    // one screen, and a real drag between them cannot land.
    if (target.scrolled) {
      scrolled = true;
      const again = await inspectRevealed(deps, session, ref);
      box = asBox(again.inspected);
      if (box === undefined || !again.inView || again.scrolled) {
        return synthetic(InputModeReason.ELEMENT_NOT_LOCATABLE);
      }
    }
  }

  if (toBox !== undefined) {
    performArgs.toBox = toBox;
  }

  try {
    const performed = await provider.perform(session.url, action, box, performArgs);
    if (!performed.performed) {
      return synthetic(InputModeReason.PROVIDER_DECLINED);
    }
    return {
      result: {
        performed: true,
        center: performed.center,
        action,
        ...(scrolled ? { scrolledIntoView: true } : {}),
      },
      settled: true,
    };
  } catch {
    if (session.versionSkew !== undefined) {
      throw new Error(session.versionSkew);
    }
    return {
      result: undefined,
      settled: false,
      fellBack: true,
      reason: InputModeReason.PROVIDER_ERROR,
    };
  }
}

/**
 * The session a flow replay runs on, with a press sent to the real keyboard, as `reticle_act` does.
 *
 * Replay dispatches its steps itself, not through `reticle_act`, so a recorded Tab replayed as a
 * synthetic keydown that moves no focus, and a keyboard flow that passed live drifted on replay.
 * The real keyboard is a lease's, or the driven browser's when a real-input provider is configured:
 * that is `reticle verify`'s own page, where a synthetic Enter submitted no form, so a recorded
 * "fill, press Enter" journey failed on a working app. Every other command, and a press that cannot
 * be driven for real, goes to the page as before. A Proxy, not a copy: the session keeps private
 * state its own methods read.
 */
/**
 * A sequence with a press in it, run as the page and the keyboard would run it.
 *
 * Replay sends a recorded sequence as one in-page command, so a press inside it stayed a synthetic
 * key event: a recorded "fill, press Enter" sequence submitted no form and failed on a working app.
 * The other sub-steps still go to the page together, in order; each press goes to the real keyboard
 * (focus, then the key), and to the page as before when the real keyboard cannot take it. The
 * first failure is returned as the page returned it, so a stale-ref retry still finds its step.
 */
async function sequenceWithRealPresses(
  deps: ToolDeps,
  session: Session,
  steps: readonly unknown[],
  timeoutMs: number | undefined,
): Promise<CommandResult> {
  const share = (n: number): number | undefined =>
    timeoutMs === undefined ? undefined : Math.ceil((timeoutMs * n) / Math.max(1, steps.length));
  let last: CommandResult = {
    kind: 'command_result',
    id: ReticleCommand.ACT_SEQUENCE,
    ok: true,
    result: {},
  };
  let chunk: unknown[] = [];
  const flush = async (): Promise<boolean> => {
    if (0 === chunk.length) {
      return true;
    }
    last = await session.command(
      ReticleCommand.ACT_SEQUENCE,
      { steps: chunk },
      share(chunk.length),
    );
    chunk = [];
    return last.ok;
  };
  for (const sub of steps) {
    const step = asRecord(sub);
    const isLeaseUpload =
      ActionType.UPLOAD === step['action'] &&
      asString(asRecord(step['args'])[UploadArg.PATH]) !== undefined &&
      true === deps.pool?.hasFileUpload?.(session.id);
    if (isLeaseUpload) {
      if (!(await flush())) {
        return last;
      }
      last = await uploadViaLease(deps, session, ReticleCommand.ACT, step, share(1));
      if (!last.ok) {
        return last;
      }
      continue;
    }
    if (ActionType.PRESS !== step['action']) {
      chunk.push(sub);
      continue;
    }
    if (!(await flush())) {
      return last;
    }
    // A click before this press can load a new page, and then the press's ref is stale. Answered as
    // the page answers a stale ref, so the caller's retry finds the press again on the new page.
    let real: Awaited<ReturnType<typeof tryRealInput>>;
    try {
      real = await tryRealInput(deps, session, asString(step['ref']) ?? '', ActionType.PRESS, step);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (!isStaleRefError(message)) {
        throw error;
      }
      return { kind: 'command_result', id: ActionType.PRESS, ok: false, error: message };
    }
    if (real.result === undefined) {
      chunk.push(sub);
      continue;
    }
    last = {
      kind: 'command_result',
      id: ActionType.PRESS,
      ok: true,
      result: { dispatched: true, settled: real.settled, ...asRecord(real.result) },
    };
  }
  await flush();
  return last;
}

export function withLeaseKeyboard(deps: ToolDeps, session: Session): Session {
  const canUpload = true === deps.pool?.hasFileUpload?.(session.id);
  if (deps.realInput === undefined && deps.pool?.hasKeyboard?.(session.id) !== true && !canUpload) {
    return session;
  }
  const isLeaseStep = (sub: unknown): boolean => {
    const s = asRecord(sub);
    if (ActionType.PRESS === s['action']) {
      return true;
    }
    return (
      canUpload &&
      ActionType.UPLOAD === s['action'] &&
      asString(asRecord(s['args'])[UploadArg.PATH]) !== undefined
    );
  };
  const command: Session['command'] = async (name, args = {}, timeoutMs) => {
    const steps = args['steps'];
    if (ReticleCommand.ACT_SEQUENCE === name && Array.isArray(steps) && steps.some(isLeaseStep)) {
      return await sequenceWithRealPresses(deps, session, steps, timeoutMs);
    }
    if (
      canUpload &&
      ReticleCommand.ACT === name &&
      ActionType.UPLOAD === args['action'] &&
      asString(asRecord(args['args'])[UploadArg.PATH]) !== undefined
    ) {
      return await uploadViaLease(deps, session, ReticleCommand.ACT, args, timeoutMs);
    }
    if (ReticleCommand.ACT === name && ActionType.PRESS === args['action']) {
      const ref = asString(args['ref']) ?? '';
      const real = await tryRealInput(deps, session, ref, ActionType.PRESS, args);
      if (real.result !== undefined) {
        const result = { dispatched: true, settled: real.settled, ...asRecord(real.result) };
        return { kind: 'command_result', id: ActionType.PRESS, ok: true, result };
      }
    }
    return session.command(name, args, timeoutMs);
  };
  return new Proxy(session, {
    get(target, key) {
      if ('command' === key) {
        return command;
      }
      const value: unknown = Reflect.get(target, key, target);
      return 'function' === typeof value
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}
