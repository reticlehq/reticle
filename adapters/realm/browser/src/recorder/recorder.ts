import { readTestId } from '@/dom/addressing/testid-attr.js';
import { type FlowAnchor, type FlowFile, type FlowStep, type Predicate } from '@reticlehq/core';
import {
  ActionType,
  AnchorKind,
  AnnotationKind,
  DEGRADED_ANCHOR_ROLE,
  EventType,
  FLOW_FILE_VERSION,
  ACT_STEP_TOOL,
  RecorderPhase,
  PredicateKind,
  SELECT_VALUES_ARG,
  isCredentialFieldName,
} from '@reticlehq/core/page';
import { REDACTED_VALUE } from '@reticlehq/core/page';
import { sourceFromDom } from '@/dom/addressing/source.js';
import { getAccessibleName, getRole, isSensitiveField } from '@/dom/a11y.js';
import { positionAmongNamesakes } from '@/actions/action-report.js';
import { isReticleOverlay } from '@/dom/dom-ignore.js';
import { INTERACTIVE } from '@/dom/snapshot.js';
import { getCapabilities } from '@/registry/capabilities.js';
import { pageLang } from '@/registry/declared-platform.js';
import { parentAcrossShadowBoundary } from '@/dom/shadow-registry.js';
import { TOOLBAR_CSS, BTN_CSS, NAME_CSS, STATUS_CSS, MENU_CSS } from './recorder-styles.js';

/**
 * The human recorder. A floating toolbar (Record / Stop / Annotate) lets a
 * human click the golden path; capture-phase listeners map each real interaction to a SEMANTIC
 * anchor (testid → role+name → degraded placeholder, NEVER a volatile ref — invariant #1) and
 * append a FlowStep. Stop compiles a FlowFile in-page and emits ONE EventType.FLOW_RECORDED event
 * the server persists. Four structured annotation kinds compile into expect/dynamic/success.
 *
 * FIRST CUT scope: structured annotations only (the 4 AnnotationKind values via a menu + a signal
 * <select> drawn from registered capabilities). Explicitly FUTURE, not faked here:
 * - NL annotation → predicate compiler (CO-OWNED-FLOWS invariant #2 best-UX path).
 * - fixtures/preconditions (FlowFile.fixture stays a schema slot, never written).
 * - wait-for / ignore-region annotation kinds (only the 4 requested ship).
 */

/** Browser-local UI text — never crosses the wire, mirrors presenter.ts CHIP_LABEL precedent. */
export const RECORDER_EMPTY_MSG = 'recorded 0 steps';
const STATUS_RECORDING = 'recording…';
const STATUS_IDLE = 'ready';
const STATUS_ANNOTATE = 'pick an annotation';
const TOOL = ACT_STEP_TOOL;

const BUTTON_LABEL = {
  record: 'Record',
  stop: 'Stop',
  annotate: 'Annotate',
} as const;

const ANNOTATION_LABEL: Record<AnnotationKind, string> = {
  [AnnotationKind.ASSERT_SIGNAL]: 'assert signal',
  [AnnotationKind.ASSERT_VISIBLE]: 'assert visible',
  [AnnotationKind.ASSERT_STATE]: 'assert state',
  [AnnotationKind.ASSERT_NET]: 'assert request',
  [AnnotationKind.MARK_DYNAMIC]: 'mark dynamic',
  [AnnotationKind.SUCCESS_STATE]: 'success state',
  [AnnotationKind.INTENT]: 'intent',
};

/** Annotation kinds whose compilation needs a signal name (from the capabilities <select>). */
const NEEDS_SIGNAL = new Set<AnnotationKind>([
  AnnotationKind.ASSERT_SIGNAL,
  AnnotationKind.SUCCESS_STATE,
]);

interface RecorderDeps {
  /** Emit a wire event (Reticle.#emit bound). */
  emit: (type: EventType, data: Record<string, unknown>) => void;
  /** Injected clock for FlowFile.createdAt — never Date.now in pure logic (rule 7). */
  now: () => number;
  /** Default flow name when the toolbar field is blank. */
  defaultName?: string;
}

export interface RecorderHandle {
  mount(): void;
  destroy(): void;
  /** Test seam: current phase. */
  phase(): RecorderPhase;
  /** Test seam: steps captured so far in the active span. */
  steps(): FlowStep[];
}

/** A structured annotation captured while recording (compiled into flow fields at Stop). */
export interface Annotation {
  kind: AnnotationKind;
  anchor: FlowAnchor;
  /** Required for ASSERT_SIGNAL / SUCCESS_STATE; the chosen capability signal name. */
  signal?: string;
}

const DEFAULT_NAME = 'recorded-flow';

/**
 * Pure: map a clicked/typed element → semantic FlowAnchor. testid wins; else role+accessible-name;
 * else the DEGRADED_ANCHOR_ROLE placeholder + degraded:true (never a ref — invariant #1).
 */
export function anchorFor(el: Element): { anchor: FlowAnchor; degraded: boolean } {
  const testid = readTestId(el);
  if (testid !== null && testid.length > 0) {
    return { anchor: { kind: AnchorKind.TESTID, value: testid }, degraded: false };
  }
  const role = getRole(el);
  const name = getAccessibleName(el);
  if (role !== 'generic' && (role.length > 0 || name.length > 0)) {
    // The position among namesakes (or among nameless controls of the role) is what lets replay find
    // this exact control again when a row or a page repeats it.
    const position = positionAmongNamesakes(el, role, name);
    const anchor: FlowAnchor = {
      kind: AnchorKind.ROLE,
      role,
      ...(name.length > 0 ? { name } : {}),
      ...(null === position ? {} : position),
    };
    return { anchor, degraded: false };
  }
  // No resolvable testid/role/name — keep the step with a legible placeholder, never a ref.
  return { anchor: { kind: AnchorKind.ROLE, role: DEGRADED_ANCHOR_ROLE }, degraded: true };
}

/** A click anywhere inside one of these is a click on it. */
const NATIVE_CONTROLS = 'button, a[href], summary';
/** Fields. A click on one is not a click on what is around it. */
const FIELDS = 'input, select, textarea';
/** ARIA controls that hold only their own label. A container role (tab, combobox) is not here. */
const ARIA_CONTROL_ROLES: ReadonlySet<string> = new Set([
  'button',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'switch',
  'checkbox',
  'radio',
  'option',
]);
const PHRASING_TAGS: ReadonlySet<string> = new Set([
  'span',
  'i',
  'b',
  'em',
  'strong',
  'small',
  'img',
]);
const DECORATIVE_ROLES: ReadonlySet<string> = new Set(['', 'img', 'none', 'presentation']);
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
/** A label does not forward a click on these, or in these, to its control. */
const NOT_FORWARDED = [
  NATIVE_CONTROLS,
  FIELDS,
  ...Array.from(ARIA_CONTROL_ROLES, (role) => `[role="${role}"]`),
].join(', ');

/** Text or an icon: part of a control's label, not a thing of its own. */
function isLabelContent(el: Element): boolean {
  return (
    DECORATIVE_ROLES.has(el.getAttribute('role') ?? '') &&
    (el.namespaceURI === SVG_NAMESPACE || PHRASING_TAGS.has(el.localName))
  );
}

/**
 * The control a click on `target` was aimed at. A click lands on the `<span>` or `<svg>` inside a
 * button, and an anchor on that node is one no replay can find.
 *
 * A wrong, larger control replays something else and can pass. So the climb to an ARIA control goes
 * only through text and icons, and no climb goes past an ARIA control to a link or button around it.
 * An element with its own test id is already findable, so it stays. With no control above, the
 * target stays.
 */
function clickedControl(target: Element): Element {
  if ((readTestId(target) ?? '') !== '') {
    return target;
  }
  let onlyLabelContent = true;
  for (let node: Element | null = target; node !== null; node = parentAcrossShadowBoundary(node)) {
    if (node.matches(FIELDS)) {
      break;
    }
    const role = node.getAttribute('role') ?? '';
    if (node.matches(NATIVE_CONTROLS) || (onlyLabelContent && ARIA_CONTROL_ROLES.has(role))) {
      return node;
    }
    if (ARIA_CONTROL_ROLES.has(role) || INTERACTIVE.has(role)) {
      break;
    }
    onlyLabelContent = onlyLabelContent && isLabelContent(node);
  }
  return target;
}

/** The control the browser clicks next, when `target` is the text of its label. */
function labelTarget(target: Element): Element | undefined {
  const label = target.closest('label');
  if (null === label || label.contains(target.closest(NOT_FORWARDED))) {
    return undefined;
  }
  return label.control ?? undefined;
}

/**
 * The input types a person types or picks a value in, and that a replay FILL can set. `file` is not
 * here: a script cannot set it to a path. It is recorded as an UPLOAD with no file.
 */
const PICKED_VALUE_TYPES: ReadonlySet<string> = new Set([
  'number',
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
  'range',
  'color',
]);

/** Code names that the shared field-name rule does not know. */
const SECRET_CODE_NAME =
  /\b(?:pin|otp|one time|2 ?fa|mfa|authentication|security|verification|recovery|backup) ?code\b/i;

/** `userPin_code` reads as `user Pin code`, so a rule on words finds each word. */
function inWords(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ');
}

/**
 * A field that a person types a secret in. `isSensitiveField` reads the English key rule, which does
 * not know a PIN or a label. So this also uses the field-name rule the server applies to a saved fill.
 */
function holdsSecret(el: HTMLInputElement | HTMLTextAreaElement): boolean {
  if (isSensitiveField(el)) {
    return true;
  }
  return [readTestId(el), el.name, el.id, getAccessibleName(el)].some((name) => {
    const words = inWords(name ?? '');
    return isCredentialFieldName(words) || SECRET_CODE_NAME.test(words);
  });
}

/** A replay selects one option. Several (or none) keep their values and no `value`. */
function selectArgs(el: HTMLSelectElement): Record<string, unknown> {
  if (!el.multiple || 1 === el.selectedOptions.length) {
    return { value: el.value };
  }
  const values = Array.from(el.selectedOptions, (option) => option.value);
  return {
    [SELECT_VALUES_ARG]: isSensitiveField(el) ? values.map(() => REDACTED_VALUE) : values,
  };
}

function isTextbox(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) {
    return true;
  }
  return el instanceof HTMLInputElement && 'textbox' === inputRole(el);
}

function inputRole(el: HTMLInputElement): 'textbox' | 'checkbox' | 'radio' | 'other' {
  const type = el.type.toLowerCase();
  if ('checkbox' === type) {
    return 'checkbox';
  }
  if ('radio' === type) {
    return 'radio';
  }
  if (
    ['text', 'email', 'tel', 'url', 'search', 'password', ''].includes(type) ||
    PICKED_VALUE_TYPES.has(type)
  ) {
    return 'textbox';
  }
  return 'other';
}

function buildStep(el: Element, action: ActionType, args?: Record<string, unknown>): FlowStep {
  const { anchor, degraded } = anchorFor(el);
  const step: FlowStep = { tool: TOOL, anchor, action };
  if (args !== undefined) {
    step.args = args;
  }
  if (degraded) {
    step.degraded = true;
  }
  /*
   * Record WHERE this element came from, when the build stamped it.
   *
   * The anchor answers "how do I find this again"; the source answers "whose code is this", and
   * only the second lets a later change decide whether this flow is worth re-running. It was
   * already resolvable here and simply never written down, so a saved flow forgot the one fact
   * that makes a scoped re-verify possible: measured against this repo's own flows,
   * `verify { action: "change" }` replayed 52 of them in 46 seconds to answer `unknown`, because
   * not one could say which files it covered.
   *
   * Only a COMPONENT anchor had anywhere to put this, and `anchorFor` prefers a TESTID whenever the
   * element has one — which is the common case and therefore the one that lost it.
   */
  const source = sourceFromDom(el);
  if (source !== undefined) {
    step.source =
      source.line === undefined ? { file: source.file } : { file: source.file, line: source.line };
  }
  return step;
}

/**
 * Pure: assemble the in-page FlowFile from captured steps + annotations.
 * - ASSERT_SIGNAL → the most-recent step's expect.signal.
 * - ASSERT_VISIBLE → the most-recent step's expect.element (from the annotation anchor).
 * - MARK_DYNAMIC → push the anchor into flow.dynamic[].
 * - SUCCESS_STATE → flow.success = { signal }.
 * (FUTURE: per-step annotation targeting beyond the most-recent step.)
 */
export function compileRecording(
  name: string,
  steps: FlowStep[],
  annotations: Annotation[],
  createdAt: number,
  startPath?: string,
  startLang?: string,
): FlowFile {
  const out: FlowStep[] = steps.map((s) => ({ ...s }));
  const dynamic: FlowAnchor[] = [];
  let success: Predicate | undefined;

  for (const ann of annotations) {
    if (ann.kind === AnnotationKind.MARK_DYNAMIC) {
      dynamic.push(ann.anchor);
      continue;
    }
    if (ann.kind === AnnotationKind.SUCCESS_STATE) {
      if (ann.signal !== undefined) {
        success = { kind: PredicateKind.SIGNAL, name: ann.signal };
      }
      continue;
    }
    const target = out.at(-1);
    if (target === undefined) {
      continue;
    }
    if (ann.kind === AnnotationKind.ASSERT_SIGNAL && ann.signal !== undefined) {
      target.expect = alsoAssert(target.expect, { kind: PredicateKind.SIGNAL, name: ann.signal });
    } else if (ann.kind === AnnotationKind.ASSERT_VISIBLE) {
      target.expect = alsoAssert(target.expect, {
        kind: PredicateKind.ELEMENT,
        query: anchorToElement(ann.anchor),
      });
    }
  }

  const flow: FlowFile = { version: FLOW_FILE_VERSION, name, createdAt, steps: out };
  if (startPath !== undefined && startPath.length > 0) {
    flow.startPath = startPath;
  }
  if (startLang !== undefined) {
    flow.startLang = startLang;
  }
  if (dynamic.length > 0) {
    flow.dynamic = dynamic;
  }
  if (success !== undefined) {
    flow.success = success;
  }
  return flow;
}

/**
 * Add a clause to a step's expectation, keeping whatever was already there.
 *
 * This was a spread — `{ ...expect, signal }` — which worked only because the old flat shape had one
 * slot per kind, and silently OVERWROTE the slot when two annotations claimed the same one. Two
 * clauses now compose into an `allOf`, so annotating a step twice asserts both things rather than
 * the last one.
 */
function alsoAssert(existing: Predicate | undefined, clause: Predicate): Predicate {
  if (existing === undefined) {
    return clause;
  }
  if (existing.kind === PredicateKind.ALL_OF) {
    return { kind: PredicateKind.ALL_OF, predicates: [...existing.predicates, clause] };
  }
  return { kind: PredicateKind.ALL_OF, predicates: [existing, clause] };
}

function anchorToElement(anchor: FlowAnchor): { testid?: string; role?: string; name?: string } {
  if (anchor.kind === AnchorKind.TESTID) {
    return { testid: anchor.value };
  }
  if (anchor.kind === AnchorKind.ROLE) {
    return anchor.name !== undefined
      ? { role: anchor.role, name: anchor.name }
      : { role: anchor.role };
  }
  return {};
}

interface PendingFill {
  el: HTMLInputElement | HTMLTextAreaElement;
  value: string;
}

/** Live recorder instance: holds the capture buffer, toolbar DOM, and the phase machine. */
class Recorder implements RecorderHandle {
  readonly #deps: RecorderDeps;
  #phase: RecorderPhase = RecorderPhase.IDLE;
  #steps: FlowStep[] = [];
  /** The pathname the recording began on, so replay can navigate here before step 1. */
  #startPath: string | undefined;
  /** The page language when the recording began. See FlowFile.startLang. */
  #startLang: string | undefined;
  #annotations: Annotation[] = [];
  #pendingFill: PendingFill | undefined;
  /** Events seen while recording that may still be in dispatch. See #replaysSubmit. */
  #dispatching: Event[] = [];
  /** The last recorded click, to tie the submit the browser makes for it. */
  #click: { el: Element; step: FlowStep } | undefined;
  /** A recorded click on a label, until the browser forwards it to the label's control. */
  #labelClick: { ev: Event; control: Element; step: FlowStep } | undefined;
  #captureAbort: AbortController | undefined;
  #root: HTMLElement | undefined;
  #statusEl: HTMLElement | undefined;
  #menuEl: HTMLElement | undefined;
  /** The annotation being assembled in ANNOTATING phase. */
  #draft: { kind: AnnotationKind } | undefined;

  constructor(deps: RecorderDeps) {
    this.#deps = deps;
  }

  phase(): RecorderPhase {
    return this.#phase;
  }

  steps(): FlowStep[] {
    return this.#steps.map((s) => ({ ...s }));
  }

  mount(): void {
    if (this.#root !== undefined) {
      return;
    }
    if ('undefined' === typeof document) {
      return;
    }
    this.#buildToolbar();
    this.#installCapture();
  }

  destroy(): void {
    this.#captureAbort?.abort();
    this.#captureAbort = undefined;
    this.#root?.remove();
    this.#root = undefined;
    this.#statusEl = undefined;
    this.#menuEl = undefined;
    this.#phase = RecorderPhase.IDLE;
    this.#steps = [];
    this.#annotations = [];
    this.#draft = undefined;
    this.#pendingFill = undefined;
    this.#dispatching = [];
    this.#click = undefined;
    this.#labelClick = undefined;
  }

  // ---- capture ----

  #installCapture(): void {
    const ac = new AbortController();
    this.#captureAbort = ac;
    const opts = { capture: true, signal: ac.signal };
    document.addEventListener('click', (ev) => this.#onClick(ev), opts);
    document.addEventListener('input', (ev) => this.#onInput(ev), opts);
    document.addEventListener('change', (ev) => this.#onChange(ev), opts);
    document.addEventListener('submit', (ev) => this.#onSubmit(ev), opts);
    // Validation stopped the submit of the last click, so a later submit is its own action.
    document.addEventListener(
      'invalid',
      () => {
        this.#click = undefined;
      },
      opts,
    );
  }

  /** True if the event should be ignored (toolbar self-click or non-element target). */
  #ignore(ev: Event): Element | undefined {
    const target = ev.target;
    if (!(target instanceof Element)) {
      return undefined;
    }
    if (isReticleOverlay(target)) {
      return undefined;
    }
    return target;
  }

  #onClick(ev: Event): void {
    const target = this.#ignore(ev);
    if (target === undefined) {
      return;
    }
    if (this.#phase === RecorderPhase.ANNOTATING) {
      this.#captureAnnotationTarget(target);
      return;
    }
    if (this.#phase !== RecorderPhase.RECORDING) {
      return;
    }
    const control = clickedControl(target);
    const forwardsTo = labelTarget(target);
    if (forwardsTo === undefined) {
      this.#track(ev);
    }
    this.#dropForwardedLabelClick(control);
    // Controls that emit `change` (checkbox, radio, select, file) are recorded by #onChange as their
    // semantic step. Recording a CLICK here too would replay any onChange side effect twice
    // (analytics, dependent-field resets), so skip the duplicate. A click in a listbox `<select>`
    // lands on an option.
    if (
      (control instanceof HTMLInputElement &&
        ['checkbox', 'radio', 'file'].includes(control.type)) ||
      control.closest('select') !== null
    ) {
      return;
    }
    this.#flushPendingFill();
    const step = buildStep(control, ActionType.CLICK);
    this.#steps.push(step);
    this.#click = { el: control, step };
    if (forwardsTo !== undefined) {
      this.#labelClick = { ev, control: forwardsTo, step };
    }
  }

  /**
   * The browser answers a click on a label with a click on its control, which is recorded in its
   * place. A label click the app stops never gets there, so it stays.
   */
  #dropForwardedLabelClick(control: Element): void {
    const label = this.#labelClick;
    if (label === undefined) {
      return;
    }
    this.#labelClick = undefined;
    if (
      control === label.control &&
      !label.ev.defaultPrevented &&
      this.#steps.at(-1) === label.step
    ) {
      this.#steps.pop();
    }
  }

  #track(ev: Event): void {
    this.#dispatching = [...this.#dispatching.filter((e) => e.eventPhase !== Event.NONE), ev];
  }

  /**
   * Does a replay of what is already recorded make this submit by itself? Recording it again would
   * submit the form twice. Two cases: a handler submitted while a click, input or change was still
   * in dispatch, or the browser submitted for the button of the last recorded click. Enter in a
   * field with no button is neither: its `change` has ended, so the submit is recorded.
   */
  #replaysSubmit(ev: Event): boolean {
    if (this.#dispatching.some((e) => e.eventPhase !== Event.NONE)) {
      return true;
    }
    const click = this.#click;
    return (
      click !== undefined &&
      true === (ev as SubmitEvent).submitter?.contains(click.el) &&
      this.#steps.at(-1) === click.step
    );
  }

  #onInput(ev: Event): void {
    if (this.#phase !== RecorderPhase.RECORDING) {
      return;
    }
    const target = this.#ignore(ev);
    if (target === undefined) {
      return;
    }
    this.#track(ev);
    if (!isTextbox(target)) {
      return;
    }
    // Debounce per-keystroke input: keep the latest value, flush on change/blur/next-act.
    this.#pendingFill = { el: target, value: target.value };
  }

  #onChange(ev: Event): void {
    if (this.#phase !== RecorderPhase.RECORDING) {
      return;
    }
    const target = this.#ignore(ev);
    if (target === undefined) {
      return;
    }
    this.#track(ev);
    if (target instanceof HTMLInputElement && 'file' === target.type) {
      this.#flushPendingFill();
      // The page does not get the path of the file. A replay refuses an upload with no file, and
      // says to add `args.path`.
      this.#steps.push(buildStep(target, ActionType.UPLOAD));
      return;
    }
    if (target instanceof HTMLInputElement && 'checkbox' === inputRole(target)) {
      this.#flushPendingFill();
      this.#steps.push(buildStep(target, target.checked ? ActionType.CHECK : ActionType.UNCHECK));
      return;
    }
    if (target instanceof HTMLInputElement && 'radio' === inputRole(target)) {
      this.#flushPendingFill();
      this.#steps.push(buildStep(target, ActionType.CHECK));
      return;
    }
    if (target instanceof HTMLSelectElement) {
      this.#flushPendingFill();
      this.#steps.push(buildStep(target, ActionType.SELECT, selectArgs(target)));
      return;
    }
    if (isTextbox(target)) {
      this.#pendingFill = { el: target, value: target.value };
      this.#flushPendingFill();
    }
  }

  #onSubmit(ev: Event): void {
    if (this.#phase !== RecorderPhase.RECORDING) {
      return;
    }
    const target = this.#ignore(ev);
    if (target === undefined || this.#replaysSubmit(ev)) {
      return;
    }
    this.#flushPendingFill();
    this.#steps.push(buildStep(target, ActionType.SUBMIT));
  }

  #flushPendingFill(): void {
    const pending = this.#pendingFill;
    if (pending === undefined) {
      return;
    }
    this.#pendingFill = undefined;
    // Never persist a typed secret into a git-checked flow file: password/OTP/cc/sensitive-keyed
    // fields record REDACTED_VALUE, the same redaction live snapshots apply (dom/a11y.ts getValue).
    const value = holdsSecret(pending.el) ? REDACTED_VALUE : pending.value;
    this.#steps.push(buildStep(pending.el, ActionType.FILL, { value }));
  }

  // ---- annotation ----

  #captureAnnotationTarget(target: Element): void {
    const draft = this.#draft;
    if (draft === undefined) {
      return;
    }
    const { anchor } = anchorFor(target);
    const ann: Annotation = { kind: draft.kind, anchor };
    const signal = this.#selectedSignal();
    if (signal !== undefined) {
      ann.signal = signal;
    }
    this.#annotations.push(ann);
    this.#draft = undefined;
    this.#setPhase(RecorderPhase.RECORDING);
    this.#closeMenu();
  }

  /** Annotate-on-prior: confirm the most-recent step as the target (no extra click needed). */
  #confirmAnnotationOnPrior(): void {
    const draft = this.#draft;
    if (draft === undefined) {
      return;
    }
    const last = this.#steps.at(-1);
    if (last === undefined) {
      this.#draft = undefined;
      this.#setPhase(RecorderPhase.RECORDING);
      this.#closeMenu();
      return;
    }
    const ann: Annotation = { kind: draft.kind, anchor: last.anchor };
    const signal = this.#selectedSignal();
    if (signal !== undefined) {
      ann.signal = signal;
    }
    this.#annotations.push(ann);
    this.#draft = undefined;
    this.#setPhase(RecorderPhase.RECORDING);
    this.#closeMenu();
  }

  #selectedSignal(): string | undefined {
    const select = this.#menuEl?.querySelector<HTMLSelectElement>('[data-reticle-signal]');
    const value = select?.value ?? '';
    return value.length > 0 ? value : undefined;
  }

  // ---- toolbar lifecycle actions ----

  #start(): void {
    // A fresh span — no leakage from a previous Record→Stop cycle.
    this.#steps = [];
    this.#startPath = 'undefined' === typeof location ? undefined : location.pathname;
    this.#startLang = pageLang();
    this.#annotations = [];
    this.#pendingFill = undefined;
    this.#draft = undefined;
    this.#setPhase(RecorderPhase.RECORDING);
    this.#setStatus(STATUS_RECORDING);
  }

  #stop(): void {
    this.#flushPendingFill();
    const name = this.#nameField() ?? this.#deps.defaultName ?? DEFAULT_NAME;
    const flow = compileRecording(
      name,
      this.#steps,
      this.#annotations,
      this.#deps.now(),
      this.#startPath,
      this.#startLang,
    );
    this.#deps.emit(EventType.FLOW_RECORDED, { name, flow });
    this.#setStatus(0 === this.#steps.length ? RECORDER_EMPTY_MSG : STATUS_IDLE);
    this.#setPhase(RecorderPhase.IDLE);
    this.#closeMenu();
  }

  #openAnnotateMenu(): void {
    if (this.#phase !== RecorderPhase.RECORDING) {
      return;
    }
    this.#setPhase(RecorderPhase.ANNOTATING);
    this.#setStatus(STATUS_ANNOTATE);
    this.#renderMenu();
  }

  #setPhase(phase: RecorderPhase): void {
    this.#phase = phase;
  }

  // ---- toolbar DOM (all nodes data-reticle-overlay → snapshot-excluded via dom-ignore.ts) ----

  #buildToolbar(): void {
    const root = document.createElement('div');
    root.setAttribute('data-reticle-overlay', '');
    root.style.cssText = TOOLBAR_CSS;

    const name = document.createElement('input');
    name.setAttribute('data-reticle-name', '');
    name.setAttribute('placeholder', 'flow name');
    name.style.cssText = NAME_CSS;
    root.appendChild(name);

    root.appendChild(this.#button('record', BUTTON_LABEL.record, () => this.#start()));
    root.appendChild(this.#button('stop', BUTTON_LABEL.stop, () => this.#stop()));
    root.appendChild(
      this.#button('annotate', BUTTON_LABEL.annotate, () => this.#openAnnotateMenu()),
    );

    const status = document.createElement('span');
    status.setAttribute('data-reticle-status', '');
    status.style.cssText = STATUS_CSS;
    status.textContent = STATUS_IDLE;
    root.appendChild(status);

    const menu = document.createElement('div');
    menu.setAttribute('data-reticle-menu', '');
    menu.style.cssText = MENU_CSS;
    root.appendChild(menu);

    document.body.appendChild(root);
    this.#root = root;
    this.#statusEl = status;
    this.#menuEl = menu;
  }

  #button(action: string, label: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.setAttribute('data-reticle-action', action);
    btn.textContent = label;
    btn.style.cssText = BTN_CSS;
    btn.addEventListener('click', onClick);
    return btn;
  }

  #renderMenu(): void {
    const menu = this.#menuEl;
    if (menu === undefined) {
      return;
    }
    menu.textContent = '';
    for (const kind of Object.values(AnnotationKind)) {
      // INTENT is free-text (the business goal), not a signal/testid pick — authored via
      // reticle_annotate { kind:'intent', text }. The human toolbar's name field is signal/testid only,
      // so intent is omitted from this menu rather than shipped as a control that can't capture text.
      if (kind === AnnotationKind.INTENT) {
        continue;
      }
      const item = document.createElement('button');
      item.setAttribute('data-reticle-annkind', kind);
      item.textContent = ANNOTATION_LABEL[kind];
      item.style.cssText = BTN_CSS;
      item.addEventListener('click', () => this.#chooseKind(kind));
      menu.appendChild(item);
    }
  }

  #chooseKind(kind: AnnotationKind): void {
    this.#draft = { kind };
    const menu = this.#menuEl;
    if (menu === undefined) {
      return;
    }
    if (NEEDS_SIGNAL.has(kind)) {
      const select = document.createElement('select');
      select.setAttribute('data-reticle-signal', '');
      select.style.cssText = NAME_CSS;
      for (const sig of getCapabilities().signals) {
        const opt = document.createElement('option');
        opt.value = sig;
        opt.textContent = sig;
        select.appendChild(opt);
      }
      menu.appendChild(select);
    }
    // "Confirm on prior step" path (annotate-on-prior); or the next click selects the target.
    const confirm = document.createElement('button');
    confirm.setAttribute('data-reticle-action', 'annotate-confirm');
    confirm.textContent = 'on prior step';
    confirm.style.cssText = BTN_CSS;
    confirm.addEventListener('click', () => this.#confirmAnnotationOnPrior());
    menu.appendChild(confirm);
  }

  #closeMenu(): void {
    if (this.#menuEl !== undefined) {
      this.#menuEl.textContent = '';
    }
  }

  #setStatus(text: string): void {
    if (this.#statusEl !== undefined) {
      this.#statusEl.textContent = text;
    }
  }

  #nameField(): string | undefined {
    const input = this.#root?.querySelector<HTMLInputElement>('[data-reticle-name]');
    const value = input?.value.trim() ?? '';
    return value.length > 0 ? value : undefined;
  }
}

/** Install the floating recorder toolbar. Default off; gated by the host (reticle.ts recorder flag). */
export function installRecorder(deps: RecorderDeps): RecorderHandle {
  return new Recorder(deps);
}
