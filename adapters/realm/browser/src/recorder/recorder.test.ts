import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FlowStep } from '@reticlehq/core';
import {
  ActionType,
  AnchorKind,
  AnnotationKind,
  DEGRADED_ANCHOR_ROLE,
  EventType,
  FLOW_FILE_VERSION,
  RecordedFlowSchema,
  RecorderPhase,
} from '@reticlehq/core';
import {
  anchorFor,
  compileRecording,
  installRecorder,
  RECORDER_EMPTY_MSG,
  type Annotation,
  type RecorderHandle,
} from './recorder.js';
import { buildSnapshot } from '@/dom/snapshot.js';
import { isReticleOverlay } from '@/dom/dom-ignore.js';
import { registerCapabilities } from '@/registry/capabilities.js';

const NOW = 1000;

interface Emitted {
  type: EventType;
  data: Record<string, unknown>;
}

function makeEmits(): {
  emits: Emitted[];
  emit: (t: EventType, d: Record<string, unknown>) => void;
} {
  const emits: Emitted[] = [];
  return { emits, emit: (type, data) => emits.push({ type, data }) };
}

/** Dispatch a capture-phase-observable bubbling event from a target. */
function fire(target: Element, type: string): void {
  target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
}

/** The recorder's toolbar buttons carry data-reticle-action; click one by its action label. */
function toolbarButton(action: string): HTMLElement {
  const btn = document.querySelector<HTMLElement>(
    `[data-reticle-overlay] [data-reticle-action="${action}"]`,
  );
  if (null === btn) {
    throw new Error(`no toolbar button ${action}`);
  }
  return btn;
}

function clickRecord(): void {
  toolbarButton('record').click();
}
function clickStop(): void {
  toolbarButton('stop').click();
}

let handle: RecorderHandle | undefined;

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  document.querySelectorAll('[data-reticle-overlay]').forEach((e) => e.remove());
});

function mount(emit: (t: EventType, d: Record<string, unknown>) => void): RecorderHandle {
  handle = installRecorder({ emit, now: () => NOW });
  handle.mount();
  return handle;
}

describe('recorder capture — semantic anchored steps', () => {
  it("click on a testid'd button records a testid anchor (never a ref)", () => {
    document.body.innerHTML = `<button data-testid="save">Save</button>`;
    const { emit } = makeEmits();
    mount(emit);
    clickRecord();
    fire(document.querySelector('[data-testid="save"]') as Element, 'click');

    const steps = handle?.steps() ?? [];
    expect(steps).toHaveLength(1);
    const step = steps[0] as FlowStep;
    expect(step.anchor).toEqual({ kind: AnchorKind.TESTID, value: 'save' });
    expect(step.action).toBe(ActionType.CLICK);
    expect(JSON.stringify(step)).not.toMatch(/"ref"/);
    expect(JSON.stringify(step)).not.toMatch(/\be\d+\b/);
  });

  it('click on a no-testid element records a role+name anchor', () => {
    document.body.innerHTML = `<button>Continue</button>`;
    const { emit } = makeEmits();
    mount(emit);
    clickRecord();
    fire(document.querySelector('button') as Element, 'click');

    const step = handle?.steps()[0] as FlowStep;
    expect(step.anchor).toEqual({ kind: AnchorKind.ROLE, role: 'button', name: 'Continue' });
    expect(step.degraded).toBeUndefined();
  });

  it('input change records a fill step with value + testid anchor', () => {
    document.body.innerHTML = `<input data-testid="hook" />`;
    const { emit } = makeEmits();
    mount(emit);
    clickRecord();
    const input = document.querySelector('input') as HTMLInputElement;
    input.value = 'abc';
    fire(input, 'change');

    const step = handle?.steps()[0] as FlowStep;
    expect(step.action).toBe(ActionType.FILL);
    expect(step.args?.['value']).toBe('abc');
    expect(step.anchor).toEqual({ kind: AnchorKind.TESTID, value: 'hook' });
  });

  it('redacts a typed password so the secret never lands in a git-checked flow file', () => {
    document.body.innerHTML = `<input type="password" data-testid="pw" />`;
    const { emit } = makeEmits();
    mount(emit);
    clickRecord();
    const input = document.querySelector('input') as HTMLInputElement;
    input.value = 'hunter2';
    fire(input, 'change');

    const step = handle?.steps()[0] as FlowStep;
    expect(step.action).toBe(ActionType.FILL);
    expect(step.args?.['value']).toBe('[REDACTED]');
  });

  it('redacts a sensitively-named field (autocomplete one-time-code)', () => {
    document.body.innerHTML = `<input autocomplete="one-time-code" data-testid="otp" />`;
    const { emit } = makeEmits();
    mount(emit);
    clickRecord();
    const input = document.querySelector('input') as HTMLInputElement;
    input.value = '123456';
    fire(input, 'change');

    expect((handle?.steps()[0] as FlowStep).args?.['value']).toBe('[REDACTED]');
  });

  it('keystroke inputs debounce to one fill step (latest value)', () => {
    document.body.innerHTML = `<input data-testid="hook" />`;
    const { emit } = makeEmits();
    mount(emit);
    clickRecord();
    const input = document.querySelector('input') as HTMLInputElement;
    input.value = 'a';
    fire(input, 'input');
    input.value = 'ab';
    fire(input, 'input');
    input.value = 'abc';
    fire(input, 'input');
    fire(input, 'change');

    const fills = (handle?.steps() ?? []).filter((s) => s.action === ActionType.FILL);
    expect(fills).toHaveLength(1);
    expect(fills[0]?.args?.['value']).toBe('abc');
  });

  it('checkbox change records check/uncheck', () => {
    document.body.innerHTML = `<input type="checkbox" data-testid="agree" />`;
    const { emit } = makeEmits();
    mount(emit);
    clickRecord();
    const box = document.querySelector('input') as HTMLInputElement;
    box.checked = true;
    fire(box, 'change');
    box.checked = false;
    fire(box, 'change');

    const steps = handle?.steps() ?? [];
    expect(steps[0]?.action).toBe(ActionType.CHECK);
    expect(steps[1]?.action).toBe(ActionType.UNCHECK);
  });

  it('checkbox click+change records a single CHECK, not CLICK+CHECK (no double side effect)', () => {
    document.body.innerHTML = `<input type="checkbox" data-testid="agree" />`;
    const { emit } = makeEmits();
    mount(emit);
    clickRecord();
    const box = document.querySelector('input') as HTMLInputElement;
    box.checked = true;
    fire(box, 'click'); // the click that toggles it...
    fire(box, 'change'); //...and the change it triggers

    const steps = handle?.steps() ?? [];
    expect(steps).toHaveLength(1);
    expect(steps[0]?.action).toBe(ActionType.CHECK);
  });

  it('select change records a SELECT step carrying the chosen value', () => {
    document.body.innerHTML = `<select data-testid="plan"><option value="free">Free</option><option value="pro">Pro</option></select>`;
    const { emit } = makeEmits();
    mount(emit);
    clickRecord();
    const sel = document.querySelector('select') as HTMLSelectElement;
    sel.value = 'pro';
    fire(sel, 'change');

    const step = handle?.steps()[0] as FlowStep;
    expect(step.action).toBe(ActionType.SELECT);
    expect(step.args?.['value']).toBe('pro');
  });

  it('Stop with zero interactions emits an empty-but-valid flow + empty status', () => {
    document.body.innerHTML = ``;
    const { emits, emit } = makeEmits();
    mount(emit);
    clickRecord();
    clickStop();

    const recorded = emits.filter((e) => e.type === EventType.FLOW_RECORDED);
    expect(recorded).toHaveLength(1);
    const parsed = RecordedFlowSchema.safeParse(recorded[0]?.data);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.flow.steps).toHaveLength(0);
    }
    const status = document.querySelector('[data-reticle-overlay] [data-reticle-status]');
    expect(status?.textContent).toBe(RECORDER_EMPTY_MSG);
  });

  it('Record→Stop→Record starts a fresh span (no leakage)', () => {
    document.body.innerHTML = `<button data-testid="a">A</button><button data-testid="b">B</button>`;
    const { emits, emit } = makeEmits();
    mount(emit);
    clickRecord();
    fire(document.querySelector('[data-testid="a"]') as Element, 'click');
    clickStop();
    clickRecord();
    fire(document.querySelector('[data-testid="b"]') as Element, 'click');
    clickStop();

    const recorded = emits.filter((e) => e.type === EventType.FLOW_RECORDED);
    expect(recorded).toHaveLength(2);
    const second = RecordedFlowSchema.parse(recorded[1]?.data);
    expect(second.flow.steps).toHaveLength(1);
    expect(second.flow.steps[0]?.anchor).toEqual({ kind: AnchorKind.TESTID, value: 'b' });
  });

  it('not recording → listeners are inert (no steps, no event)', () => {
    document.body.innerHTML = `<button data-testid="save">Save</button>`;
    const { emits, emit } = makeEmits();
    mount(emit);
    fire(document.querySelector('[data-testid="save"]') as Element, 'click');

    expect(handle?.steps()).toEqual([]);
    expect(emits.filter((e) => e.type === EventType.FLOW_RECORDED)).toHaveLength(0);
  });

  it('clicks on the toolbar itself are not recorded', () => {
    document.body.innerHTML = ``;
    const { emit } = makeEmits();
    mount(emit);
    clickRecord();
    // click the Stop button is a toolbar click — must not append a step
    const before = handle?.steps().length ?? 0;
    fire(toolbarButton('stop'), 'click');
    expect((handle?.steps().length ?? 0) - before).toBeLessThanOrEqual(0);
  });

  it('a degraded element keeps a placeholder role anchor, never a ref', () => {
    document.body.innerHTML = `<div id="bare"></div>`;
    const { emit } = makeEmits();
    mount(emit);
    clickRecord();
    fire(document.getElementById('bare') as Element, 'click');

    const step = handle?.steps()[0] as FlowStep;
    expect(step.anchor.kind).toBe(AnchorKind.ROLE);
    if (step.anchor.kind === AnchorKind.ROLE) {
      expect(step.anchor.role).toBe(DEGRADED_ANCHOR_ROLE);
    }
    expect(step.degraded).toBe(true);
    expect(JSON.stringify(step)).not.toMatch(/\be\d+\b/);
  });

  it('toolbar nodes are excluded from buildSnapshot', () => {
    document.body.innerHTML = `<main><button data-testid="real">Real</button></main>`;
    const { emit } = makeEmits();
    mount(emit);
    // Every toolbar node is an Reticle overlay node.
    const toolbar = document.querySelector('[data-reticle-overlay]') as Element;
    for (const node of toolbar.querySelectorAll('*')) {
      expect(isReticleOverlay(node)).toBe(true);
    }
    expect(isReticleOverlay(toolbar)).toBe(true);
    // The snapshot does not leak any toolbar text or the name input.
    const snap = buildSnapshot();
    expect(snap.tree).toContain('Real');
    expect(snap.tree.toLowerCase()).not.toContain('record');
  });
});

describe('recorder annotations → flow fields', () => {
  /** Compile directly with a captured step + an annotation list (the pure annotation path). */
  function clickStep(testid: string): FlowStep {
    return {
      tool: 'reticle_act',
      anchor: { kind: AnchorKind.TESTID, value: testid },
      action: ActionType.CLICK,
      args: {},
    };
  }

  it('assert-signal compiles into the prior step expect.signal', () => {
    const ann: Annotation = {
      kind: AnnotationKind.ASSERT_SIGNAL,
      anchor: { kind: AnchorKind.TESTID, value: 'save' },
      signal: 'diff:shown',
    };
    const flow = compileRecording('f', [clickStep('save')], [ann], NOW);
    expect(flow.steps[0]?.expect).toEqual({ kind: 'signal', name: 'diff:shown' });
  });

  it('assert-visible compiles into an element predicate', () => {
    const ann: Annotation = {
      kind: AnnotationKind.ASSERT_VISIBLE,
      anchor: { kind: AnchorKind.TESTID, value: 'panel' },
    };
    const flow = compileRecording('f', [clickStep('save')], [ann], NOW);
    expect(flow.steps[0]?.expect).toEqual({ kind: 'element', query: { testid: 'panel' } });
  });

  it('mark-dynamic adds the anchor to flow.dynamic[] and leaves step.expect untouched', () => {
    const ann: Annotation = {
      kind: AnnotationKind.MARK_DYNAMIC,
      anchor: { kind: AnchorKind.TESTID, value: 'caption-text' },
    };
    const flow = compileRecording('f', [clickStep('save')], [ann], NOW);
    expect(flow.dynamic).toEqual([{ kind: AnchorKind.TESTID, value: 'caption-text' }]);
    expect(flow.steps[0]?.expect).toBeUndefined();
  });

  it('success-state compiles into flow.success', () => {
    const ann: Annotation = {
      kind: AnnotationKind.SUCCESS_STATE,
      anchor: { kind: AnchorKind.TESTID, value: 'done' },
      signal: 'order-placed',
    };
    const flow = compileRecording('f', [clickStep('save')], [ann], NOW);
    expect(flow.success).toEqual({ kind: 'signal', name: 'order-placed' });
  });
});

describe('anchorFor — testid wins, else role+name, else degraded', () => {
  it('prefers testid over role+name', () => {
    document.body.innerHTML = `<button data-testid="save">Continue</button>`;
    const { anchor, degraded } = anchorFor(document.querySelector('button') as Element);
    expect(anchor).toEqual({ kind: AnchorKind.TESTID, value: 'save' });
    expect(degraded).toBe(false);
  });

  it('records a nameless control with its position among the nameless controls of its role', () => {
    document.body.innerHTML = `<button>Copy</button><button id="qr"><svg></svg></button><button id="edit"><svg></svg></button>`;
    const { anchor, degraded } = anchorFor(document.querySelector('#edit') as Element);
    expect(anchor).toEqual({ kind: AnchorKind.ROLE, role: 'button', nth: 1, of: 2 });
    expect(degraded).toBe(false);
  });

  it('records the position among namesakes for a named control', () => {
    document.body.innerHTML = `<a href="#a">Open</a><a href="#b">Open</a>`;
    const { anchor } = anchorFor(document.querySelectorAll('a')[1] as Element);
    expect(anchor).toEqual({ kind: AnchorKind.ROLE, role: 'link', name: 'Open', nth: 1, of: 2 });
  });
});

describe('recorder annotate flow (interactive)', () => {
  it('annotate→assert-signal captures the next click as the assert target', () => {
    registerCapabilities({ signals: ['diff:shown'] });
    document.body.innerHTML = `<button data-testid="save">Save</button>`;
    const { emits, emit } = makeEmits();
    mount(emit);
    clickRecord();
    fire(document.querySelector('[data-testid="save"]') as Element, 'click');
    expect(handle?.steps()).toHaveLength(1);

    // open Annotate menu → choose ASSERT_SIGNAL kind → choose signal → next click is the target
    toolbarButton('annotate').click();
    const kindBtn = document.querySelector<HTMLElement>(
      `[data-reticle-overlay] [data-reticle-annkind="${AnnotationKind.ASSERT_SIGNAL}"]`,
    );
    expect(kindBtn).not.toBeNull();
    expect(handle?.phase()).toBe(RecorderPhase.ANNOTATING);
    kindBtn?.click();
    const select = document.querySelector<HTMLSelectElement>(
      '[data-reticle-overlay] [data-reticle-signal]',
    );
    expect(select).not.toBeNull();
    if (select !== null) {
      select.value = 'diff:shown';
    }
    // the annotation target is the most-recent step (annotate-on-prior); confirm.
    toolbarButton('annotate-confirm').click();
    clickStop();

    const recorded = emits.filter((e) => e.type === EventType.FLOW_RECORDED).at(-1);
    const flow = RecordedFlowSchema.parse(recorded?.data).flow;
    expect(flow.steps[0]?.expect).toEqual({ kind: 'signal', name: 'diff:shown' });
  });

  it('destroy after an annotate returns to a clean DOM (no leaked toolbar)', () => {
    document.body.innerHTML = ``;
    const { emit } = makeEmits();
    mount(emit);
    handle?.destroy();
    handle = undefined;
    expect(document.querySelector('[data-reticle-overlay]')).toBeNull();
  });
});

describe('compileRecording determinism', () => {
  it('uses the injected createdAt (no Date.now)', () => {
    const spy = vi.spyOn(Date, 'now');
    const flow = compileRecording('f', [], [], 4242);
    expect(flow.createdAt).toBe(4242);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('records the start pathname so replay can navigate there first', () => {
    const flow = compileRecording('f', [], [], 1, '/dashboard');
    expect(flow.startPath).toBe('/dashboard');
  });

  // A missing startPath no longer holds the file at version 1: the writer emits the current version
  // on every save, and a read of an older file never rewrites it.
  it('omits startPath when none was captured, and writes the current version', () => {
    const flow = compileRecording('f', [], [], 1);
    expect(flow.startPath).toBeUndefined();
    expect(flow.version).toBe(FLOW_FILE_VERSION);
  });

  it('records the start page language, so replay can name a language change (#2278)', () => {
    expect(compileRecording('f', [], [], 1, '/dashboard', 'en').startLang).toBe('en');
    expect(compileRecording('f', [], [], 1, '/dashboard')).not.toHaveProperty('startLang');
  });
});

/** Every recorded step as `ACTION anchor`, in order. */
function recorded(): string[] {
  return (handle?.steps() ?? []).map((step) => `${String(step.action)} ${placeOf(step.anchor)}`);
}

function placeOf(anchor: FlowStep['anchor']): string {
  if (AnchorKind.TESTID === anchor.kind) {
    return anchor.value;
  }
  return AnchorKind.ROLE === anchor.kind ? anchor.role : anchor.kind;
}

function query<T extends Element = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (null === el) {
    throw new Error(`no element ${selector}`);
  }
  return el;
}

/** Mount over `html` and start recording. */
function record(html: string): void {
  document.body.innerHTML = html;
  mount(makeEmits().emit);
  clickRecord();
}

/** jsdom does not submit a form to a server; the handler stops its "not implemented" report. */
function stayOnPage(): void {
  query('form').addEventListener('submit', (ev) => ev.preventDefault());
}

function type(selector: string, value: string): void {
  const input = query<HTMLInputElement>(selector);
  input.value = value;
  fire(input, 'input');
  fire(input, 'change');
}

describe('a click anchors the control the person clicked', () => {
  it.each([
    ['a span in a button', `<button data-testid="save"><span id="t">Save</span></button>`],
    ['an svg path in a button', `<button data-testid="save"><svg><path id="t"/></svg></button>`],
    ['an image in a button', `<button data-testid="save"><img id="t" alt="disk"></button>`],
  ])('%s', (_name, html) => {
    record(html);
    fire(query('#t'), 'click');
    expect(recorded()).toEqual(['click save']);
    expect(handle?.steps()[0]?.degraded).toBeUndefined();
  });

  it('keeps the test id of the clicked element itself', () => {
    record(`<button data-testid="save"><span data-testid="label">Save</span></button>`);
    fire(query('[data-testid="label"]'), 'click');
    expect(recorded()).toEqual(['click label']);
  });

  it('does not climb to a listbox, which is a container of controls', () => {
    record(`<div role="listbox" data-testid="list"><div id="t">One</div></div>`);
    fire(query('#t'), 'click');
    expect(recorded()).toEqual([`click ${DEGRADED_ANCHOR_ROLE}`]);
  });

  it('leaves a click on a non-interactive element as it was', () => {
    record(`<div data-testid="card"><span id="t">text</span></div>`);
    fire(query('#t'), 'click');
    expect(recorded()).toEqual([`click ${DEGRADED_ANCHOR_ROLE}`]);
  });

  it('records one step for a click on the text of a checkbox label', () => {
    record(`<label><input type="checkbox" data-testid="agree"><span id="t">Agree</span></label>`);
    query('#t').click();
    expect(recorded()).toEqual(['check agree']);
  });

  it('records the field for a click on the text of its label', () => {
    record(`<label><span id="t">Name</span><input data-testid="name"></label>`);
    query('#t').click();
    expect(recorded()).toEqual(['click name']);
  });

  it('keeps a label click that the app stops', () => {
    record(`<label data-testid="row"><input type="checkbox" data-testid="agree">Agree</label>`);
    query('label').addEventListener('click', (ev) => ev.preventDefault());
    query('label').click();
    query('input').click();
    expect(recorded()[0]).toBe('click row');
  });
});

describe('a replay submits once for each submit the person made', () => {
  const FORM = `<form data-testid="f"><input data-testid="q"><button data-testid="go">Go</button></form>`;

  it('a mouse click on the submit button records only the click', () => {
    record(FORM);
    stayOnPage();
    query('button').click();
    expect(recorded()).toEqual(['click go']);
  });

  it('Enter with a submit button records the fill and the click the browser makes', () => {
    record(FORM);
    stayOnPage();
    type('input', 'x');
    // The browser answers Enter with a click on the default button.
    query('button').click();
    expect(recorded()).toEqual(['fill q', 'click go']);
  });

  it('Enter with no submit button records the fill and the submit', () => {
    record(`<form data-testid="f"><input data-testid="q"></form>`);
    stayOnPage();
    type('input', 'x');
    fire(query('form'), 'submit');
    expect(recorded()).toEqual(['fill q', 'submit f']);
  });

  it('requestSubmit from the app with no recorded cause records the submit', () => {
    record(FORM);
    stayOnPage();
    query<HTMLFormElement>('form').requestSubmit();
    expect(recorded()).toEqual(['submit f']);
  });

  it('requestSubmit after an earlier click records the submit', () => {
    record(`${FORM}<button data-testid="other" type="button">o</button>`);
    stayOnPage();
    query('[data-testid="other"]').click();
    query<HTMLFormElement>('form').requestSubmit();
    expect(recorded()).toEqual(['click other', 'submit f']);
  });

  it('a click stopped by validation records the click, and a later submit is kept', () => {
    record(
      `<form data-testid="f"><input data-testid="q" required><button data-testid="go">Go</button></form>`,
    );
    stayOnPage();
    const button = query<HTMLButtonElement>('button');
    button.click();
    expect(recorded()).toEqual(['click go']);
    query<HTMLInputElement>('input').value = 'x';
    query<HTMLFormElement>('form').requestSubmit(button);
    expect(recorded()).toEqual(['click go', 'submit f']);
  });

  it.each(['click', 'change', 'input'])(
    'a %s handler that submits the form does not add a submit step',
    (event) => {
      record(
        `<form data-testid="f"><input data-testid="q"></form><button type="button" data-testid="go">Go</button>`,
      );
      stayOnPage();
      const source = query('click' === event ? 'button' : 'input');
      source.addEventListener(event, () => query<HTMLFormElement>('form').requestSubmit());
      fire(source, event);
      clickStop();
      expect(recorded().filter((s) => s.startsWith('submit'))).toEqual([]);
      expect(recorded()).toHaveLength(1);
    },
  );

  it('a checkbox that submits the form records only the check', () => {
    record(`<form data-testid="f"><input type="checkbox" data-testid="c"></form>`);
    stayOnPage();
    query('input').addEventListener('click', () => query<HTMLFormElement>('form').requestSubmit());
    query('input').click();
    expect(recorded()).toEqual(['check c']);
  });
});

describe('every typed input type is recorded', () => {
  it.each([
    ['number', '42'],
    ['date', '2026-12-28'],
    ['time', '13:45'],
    ['datetime-local', '2026-12-28T13:45'],
    ['month', '2026-12'],
    ['week', '2026-W52'],
    ['range', '70'],
    ['color', '#ff0000'],
  ])('%s', (kind, value) => {
    record(`<input type="${kind}" data-testid="v">`);
    type('input', value);
    expect(recorded()).toEqual(['fill v']);
    expect(handle?.steps()[0]?.args).toEqual({ value });
  });

  it.each([
    `<input type="number" name="pin" data-testid="v">`,
    `<label>PIN<input type="number" data-testid="v"></label>`,
    `<input type="number" autocomplete="cc-csc" data-testid="v">`,
  ])('does not save a secret number: %s', (html) => {
    record(html);
    type('input', '1234');
    expect(handle?.steps()[0]?.args).toEqual({ value: '[REDACTED]' });
  });
});

describe('a step that cannot hold what was done says so', () => {
  it('records a file choice as an upload with no file', () => {
    record(`<input type="file" data-testid="doc">`);
    const input = query<HTMLInputElement>('input');
    fire(input, 'click');
    fire(input, 'change');
    expect(recorded()).toEqual(['upload doc']);
    expect(handle?.steps()[0]?.args).toBeUndefined();
  });

  const MANY = `<select multiple data-testid="m"><option value="a">a</option><option value="b">b</option></select>`;

  it('records several selected options as values, with no single value', () => {
    record(MANY);
    for (const option of document.querySelectorAll('option')) {
      option.selected = true;
    }
    fire(query('select'), 'change');
    expect(handle?.steps()[0]?.args).toEqual({ values: ['a', 'b'] });
  });

  it('records one selected option of a multiple select as its value', () => {
    record(MANY);
    query<HTMLSelectElement>('select').value = 'b';
    fire(query('option[value="b"]'), 'click');
    fire(query('select'), 'change');
    expect(recorded()).toEqual(['select m']);
    expect(handle?.steps()[0]?.args).toEqual({ value: 'b' });
  });
});

describe('a click that the label does not forward stays recorded', () => {
  it.each([
    [
      'a button, then the field',
      `<label>Password <input type="password" data-testid="pw"><button type="button" data-testid="show">Show</button></label>`,
      '[data-testid="show"]',
      '[data-testid="pw"]',
      ['click show', 'click pw'],
    ],
    [
      'a link, then the checkbox',
      `<label><input type="checkbox" data-testid="agree"><a href="#t" data-testid="terms">terms</a></label>`,
      'a',
      'input',
      ['click terms', 'check agree'],
    ],
    [
      'text inside a link',
      `<label><input type="checkbox" data-testid="agree"><a href="#t" data-testid="terms"><span>terms</span></a></label>`,
      'span',
      'input',
      ['click terms', 'check agree'],
    ],
    [
      'an ARIA button, then the field',
      `<label><span role="button" data-testid="help">?</span><input data-testid="name"></label>`,
      '[role="button"]',
      'input',
      // The browser forwards this one, so the field gets a click and then the person's own.
      ['click help', 'click name', 'click name'],
    ],
  ])('%s', (_name, html, first, second, steps) => {
    record(html);
    query(first).click();
    query(second).click();
    expect(recorded()).toEqual(steps);
  });
});

describe('the control a click climbs to', () => {
  it.each([
    ['a div in a button', `<button data-testid="c"><div><p id="t">x</p></div></button>`],
    ['a div in a link', `<a href="#a" data-testid="c"><div id="t">x</div></a>`],
    [
      'a span in a summary',
      `<details><summary data-testid="c"><span id="t">x</span></summary></details>`,
    ],
    [
      'a span in a native tab button',
      `<button role="tab" data-testid="c"><span id="t">x</span></button>`,
    ],
    ...[
      'button',
      'link',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
      'switch',
      'checkbox',
      'radio',
      'option',
    ].map((role) => [
      `an icon in an ARIA ${role}`,
      `<div role="${role}" data-testid="c"><span><svg role="img"><path id="t"/></svg></span></div>`,
    ]),
  ])('%s', (_name, html) => {
    record(html);
    fire(query('#t'), 'click');
    expect(recorded()).toEqual(['click c']);
  });

  it.each([
    ['a span in a tab', `<div role="tab" data-testid="c"><span id="t">x</span></div>`],
    [
      'a div in an ARIA button',
      `<div role="button" data-testid="c"><div id="t">Delete</div></div>`,
    ],
    [
      'a span in a div in an ARIA button',
      `<div role="button" data-testid="c"><div><span id="t">x</span></div></div>`,
    ],
    [
      'an option with no role in a combobox',
      `<div role="combobox" data-testid="c"><div id="t">One</div></div>`,
    ],
    ['a span in a treeitem', `<div role="treeitem" data-testid="c"><span id="t">x</span></div>`],
  ])('keeps the degraded step for %s', (_name, html) => {
    record(html);
    fire(query('#t'), 'click');
    expect(handle?.steps()[0]?.degraded).toBe(true);
  });

  it.each([
    [
      'an ARIA button in a link',
      `<a href="#a" data-testid="item"><div role="button" data-testid="like"><div id="t">x</div></div></a>`,
    ],
    [
      'an ARIA switch in a native button',
      `<button data-testid="item"><div role="switch" data-testid="like"><div id="t">x</div></div></button>`,
    ],
    [
      'an ARIA checkbox in a summary',
      `<details><summary data-testid="item"><div role="checkbox"><div id="t">x</div></div></summary></details>`,
    ],
    [
      'an ARIA radio item of a menu in a link',
      `<a href="#a" data-testid="item"><div role="menuitemradio"><div id="t">x</div></div></a>`,
    ],
    [
      'a combobox in a link',
      `<a href="#a" data-testid="item"><div role="combobox"><span id="t">x</span></div></a>`,
    ],
    [
      'a tab in a link',
      `<a href="#a" data-testid="item"><div role="tab"><span id="t">x</span></div></a>`,
    ],
  ])('does not climb past %s', (_name, html) => {
    record(html);
    fire(query('#t'), 'click');
    expect(recorded()).toEqual([`click ${DEGRADED_ANCHOR_ROLE}`]);
    expect(handle?.steps()[0]?.degraded).toBe(true);
  });

  it('keeps a click on a tab in a link as the tab', () => {
    record(`<a href="#a" data-testid="item"><div role="tab" id="t">One</div></a>`);
    fire(query('#t'), 'click');
    expect(recorded()).toEqual(['click tab']);
  });

  it.each([
    [
      'text of an ARIA button in a link',
      `<a href="#a" data-testid="item"><div role="button" data-testid="c"><span id="t">x</span></div></a>`,
    ],
    [
      'an icon of an ARIA button in a link',
      `<a href="#a" data-testid="item"><div role="button" data-testid="c"><svg><path id="t"/></svg></div></a>`,
    ],
    [
      'a div in a native button in a link',
      `<a href="#a" data-testid="item"><button data-testid="c"><div id="t">x</div></button></a>`,
    ],
    [
      'a div beside an ARIA button in a link',
      `<a href="#a" data-testid="c"><div id="t">x</div><div role="button">y</div></a>`,
    ],
    ...['cell', 'gridcell', 'listitem', 'heading', 'group', 'status'].map((role) => [
      `a ${role} in a link, which is not a control`,
      `<a href="#a" data-testid="c"><div role="${role}"><div id="t">x</div></div></a>`,
    ]),
  ])('still climbs from %s', (_name, html) => {
    record(html);
    fire(query('#t'), 'click');
    expect(recorded()).toEqual(['click c']);
    expect(handle?.steps()[0]?.degraded).toBeUndefined();
  });

  it('records the checkbox for a click on its label in an ARIA option in a link', () => {
    record(
      `<a href="#a"><div role="option"><label><div id="t">Agree</div><input type="checkbox" data-testid="agree"></label></div></a>`,
    );
    query('#t').click();
    expect(recorded()).toEqual(['check agree']);
  });

  it('records no second submit for a click in an ARIA control in the submit button', () => {
    record(
      `<form data-testid="f"><button data-testid="go"><div role="switch"><div id="t">x</div></div></button></form>`,
    );
    stayOnPage();
    query('#t').click();
    expect(recorded()).toEqual([`click ${DEGRADED_ANCHOR_ROLE}`]);
  });

  it('keeps a tab inside an ARIA button as the tab', () => {
    record(`<div role="button" data-testid="c"><span role="tab" id="t">x</span></div>`);
    fire(query('#t'), 'click');
    expect(recorded()).toEqual(['click tab']);
  });

  it('does not climb from a field to the link around it', () => {
    record(`<a href="#a" data-testid="c"><input type="text" id="t"></a>`);
    fire(query('#t'), 'click');
    expect(recorded()).toEqual(['click textbox']);
  });

  it('records one submit for a button clicked on a child with its own test id', () => {
    record(
      `<form data-testid="f"><button data-testid="go"><span data-testid="label">Save</span></button></form>`,
    );
    stayOnPage();
    query('[data-testid="label"]').click();
    expect(recorded()).toEqual(['click label']);
  });
});

describe('a step recorded in between is not taken for the click', () => {
  it('records a later requestSubmit by the button of an earlier click', () => {
    record(
      `<form data-testid="f"><input data-testid="q"><button data-testid="go">Go</button></form>`,
    );
    stayOnPage();
    const button = query<HTMLButtonElement>('button');
    button.addEventListener('click', (ev) => ev.preventDefault());
    button.click();
    type('input', 'x');
    query<HTMLFormElement>('form').requestSubmit(button);
    expect(recorded()).toEqual(['click go', 'fill q', 'submit f']);
  });

  it('keeps a step that a label handler made before the forwarded click', () => {
    record(
      `<label data-testid="row">Row<input type="checkbox" data-testid="c"></label><select data-testid="s"><option>a</option></select>`,
    );
    query('label').addEventListener('click', (ev) => {
      if (ev.target === query('label')) {
        fire(query('select'), 'change');
      }
    });
    query('label').click();
    expect(recorded()).toEqual(['click row', 'select s', 'check c']);
  });

  it('keeps a submit that a label handler made', () => {
    record(
      `<form data-testid="f"><label data-testid="row">Row<input type="checkbox" data-testid="c"></label></form>`,
    );
    stayOnPage();
    query('label').addEventListener('click', (ev) => {
      if (ev.target === query('label')) {
        query<HTMLFormElement>('form').requestSubmit();
      }
    });
    query('label').click();
    expect(recorded()).toContain('submit f');
  });
});

describe('secrets in number fields', () => {
  const names = ['pinCode', 'userPin', 'securityCode', 'verificationCode', 'otpCode'];
  const spellings = names.flatMap((camel) => {
    const words = camel.replace(/([A-Z])/g, ' $1').toLowerCase();
    return [camel, words.replace(' ', '_'), words.replace(' ', '-'), words];
  });

  it.each(
    spellings.flatMap((name) => [
      `<input type="number" name="${name}">`,
      `<input type="number" id="${name}">`,
      `<input type="number" data-testid="${name}">`,
      `<input type="number" aria-label="${name}">`,
    ]),
  )('redacts %s', (html) => {
    record(html);
    type('input', '1234');
    expect(handle?.steps()[0]?.args).toEqual({ value: '[REDACTED]' });
  });

  it.each(['one-time-code', 'cc-csc', 'cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year'])(
    'redacts autocomplete=%s',
    (token) => {
      record(`<input type="number" autocomplete="${token}">`);
      type('input', '12');
      expect(handle?.steps()[0]?.args).toEqual({ value: '[REDACTED]' });
    },
  );

  it.each(['code', 'postalCode', 'postal_code', 'spinCount'])('keeps the value of %s', (name) => {
    record(`<input type="number" name="${name}">`);
    type('input', '1234');
    expect(handle?.steps()[0]?.args).toEqual({ value: '1234' });
  });

  it('redacts the values of a sensitive multiple select', () => {
    record(`<select multiple name="password"><option>a</option><option>b</option></select>`);
    for (const option of document.querySelectorAll('option')) {
      option.selected = true;
    }
    fire(query('select'), 'change');
    expect(handle?.steps()[0]?.args).toEqual({ values: ['[REDACTED]', '[REDACTED]'] });
  });
});

describe('secrets in text fields', () => {
  it.each([
    `<input name="otp">`,
    `<input id="pin">`,
    `<input type="tel" data-testid="user-pin">`,
    `<input inputmode="numeric" aria-label="PIN">`,
    `<label>Verification code<input></label>`,
    `<label>Security code<input type="text"></label>`,
    `<input name="otpCode">`,
    `<textarea name="pin_code"></textarea>`,
    `<label>One-time code<input></label>`,
    `<input name="oneTimeCode">`,
    `<label>2FA code<input></label>`,
    `<label>MFA code<input></label>`,
    `<label>Authentication code<input></label>`,
    `<label>Recovery code<input></label>`,
    `<label>Backup code<input></label>`,
  ])('redacts %s', (html) => {
    record(html);
    type('input, textarea', '1234');
    expect(handle?.steps()[0]?.args).toEqual({ value: '[REDACTED]' });
  });

  it.each([
    'shipping',
    'shippingAddress',
    'pinned',
    'pinnedNote',
    'spinner',
    'opinion',
    'Pinterest',
    'postalCode',
    'promo_code',
    'country-code',
    'email',
    'search',
  ])('keeps the value of %s', (name) => {
    record(`<input name="${name}" data-testid="${name}">`);
    type('input', 'abc');
    expect(handle?.steps()[0]?.args).toEqual({ value: 'abc' });
  });
});
