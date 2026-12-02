import { describe, expect, it } from 'vitest';
import { HumanControlKind, SessionState } from '@reticlehq/core';
import {
  RUNBAR_ATTR,
  RUNBAR_ON_ATTR,
  RunBar,
  RunBarMode,
  browserName,
  runBarView,
  type RunBarInput,
} from './run-bar.js';

const input = (over: Partial<RunBarInput> = {}): RunBarInput => ({
  state: SessionState.ACTIVE,
  tip: { tone: 'act', text: 'Clicking "Pay $96"' },
  ask: undefined,
  takeover: false,
  steps: 4,
  plan: 9,
  quietMs: 0,
  elsewhere: false,
  tally: { passes: 0, fails: 0 },
  askKind: undefined,
  harness: false,
  unreachable: undefined,
  notes: undefined,
  recording: false,
  runMs: 0,
  finished: false,
  ...over,
});

describe('runBarView: the dock during a run, from what is already on screen', () => {
  it('acting: the step the pointer names, and "4 of 9"', () => {
    expect(runBarView(input())).toMatchObject({
      mode: RunBarMode.ACTING,
      text: 'Clicking "Pay $96"',
      progress: '4 of 9',
      pause: true,
      end: true,
    });
  });

  it('without a plan the step stands alone, and nothing before the first step', () => {
    expect(runBarView(input({ plan: undefined }))?.progress).toBe('Step 4');
    expect(runBarView(input({ plan: undefined, steps: 0 }))?.progress).toBe('');
  });

  it('working: grey, with the time since the last step', () => {
    const view = runBarView(input({ tip: { tone: 'work', text: 'Agent working' }, quietMs: 6400 }));
    expect(view).toMatchObject({
      mode: RunBarMode.WORKING,
      text: 'Agent working',
      progress: '4 of 9 · 6 s',
    });
  });

  it('ask: the question, and Answer', () => {
    const view = runBarView(input({ ask: 'Which email for the test account?' }));
    expect(view).toMatchObject({
      mode: RunBarMode.ASK,
      text: 'Which email for the test account?',
      progress: '',
      cta: 'Answer',
    });
  });

  it('paused: Resume takes the place of Pause', () => {
    expect(runBarView(input({ state: SessionState.PAUSED }))).toMatchObject({
      mode: RunBarMode.PAUSED,
      text: 'Paused by you',
      pause: false,
      resume: true,
    });
  });

  it('takeover: "You have the controls" and Resume agent, over everything else', () => {
    const view = runBarView(input({ takeover: true, ask: 'A question' }));
    expect(view).toMatchObject({
      mode: RunBarMode.TAKEOVER,
      text: 'You have the controls',
      cta: 'Resume agent',
      pause: false,
    });
  });

  it('ended: See result, no Pause or End', () => {
    expect(runBarView(input({ finished: true }))).toMatchObject({
      mode: RunBarMode.ENDED,
      cta: 'See result',
      pause: false,
      end: false,
    });
  });

  it('the tip saying "Run ended" alone does not bring back a result already seen', () => {
    expect(runBarView(input({ tip: { tone: 'done', text: 'Run ended' } })).mode).toBe(
      RunBarMode.REST,
    );
  });

  // The capsule never goes away (mock board 10, state 1): a HUD that vanishes between runs left
  // the person with no way to open the panel but a toolbar of its own, and no way to tell "Reticle
  // is here and idle" from "Reticle is not on this page".
  it('no run on screen: the capsule rests, with the key that opens the panel', () => {
    expect(runBarView(input({ tip: undefined }))).toMatchObject({
      mode: RunBarMode.REST,
      text: 'Ready',
      progress: '⌥R',
      pause: false,
      resume: false,
      end: false,
    });
  });

  it('done: the verdict first, with counts and time', () => {
    const done = { tip: undefined, finished: true, runMs: 108_000 };
    expect(runBarView(input({ ...done, tally: { passes: 9, fails: 0 } }))).toMatchObject({
      mode: RunBarMode.ENDED,
      result: 'pass',
      text: '✓ 9 passed',
      progress: '1:48',
    });
    expect(runBarView(input({ ...done, tally: { passes: 5, fails: 1 } }))).toMatchObject({
      result: 'fail',
      text: '✗ 1 broke',
      progress: '✓ 5 · 1:48',
    });
  });

  // A run that ended without one verdict proved nothing. Saying "Run ended" in the colour of a
  // pass let a person read it as one.
  it('a finished run shows its verdict even when the pointer tip already left', () => {
    const view = runBarView(
      input({ tip: undefined, finished: true, tally: { passes: 2, fails: 0 }, runMs: 30_000 }),
    );
    expect(view).toMatchObject({ mode: RunBarMode.ENDED, text: '✓ 2 passed', cta: 'See result' });
  });

  it('done with no verdict says nothing was proved, never a pass', () => {
    expect(runBarView(input({ tip: undefined, finished: true, runMs: 4000 }))).toMatchObject({
      result: 'none',
      text: '◐ Nothing proved',
      progress: '0:04',
    });
  });

  it("Reticle's own agent drives: its own mode, and End stops the Harness", () => {
    expect(runBarView(input({ harness: true }))).toMatchObject({
      mode: RunBarMode.HARNESS,
      text: 'Clicking "Pay $96"',
      pause: false,
      end: true,
    });
  });

  it('a secret ask says where to type, and a confirm ask says what to allow', () => {
    expect(runBarView(input({ ask: 'The card number', askKind: 'secret' }))).toMatchObject({
      mode: RunBarMode.ASK,
      cta: 'Show field',
    });
    expect(runBarView(input({ ask: 'Delete 3 test users?', askKind: 'confirm' }))?.cta).toBe(
      'Allow or skip',
    );
  });

  it('cannot reach Reticle: says the address it tried, and Fix opens the panel', () => {
    expect(runBarView(input({ tip: undefined, unreachable: ':4400' }))).toMatchObject({
      mode: RunBarMode.UNREACHABLE,
      text: 'Cannot reach Reticle on :4400',
      cta: 'Fix',
      end: false,
    });
  });

  it('notes mode: how many notes are pinned, and Done leaves it', () => {
    expect(runBarView(input({ tip: undefined, notes: 2 }))).toMatchObject({
      mode: RunBarMode.NOTES,
      text: 'Click to pin a note',
      progress: '2 pinned',
      cta: 'Done',
    });
  });

  it('REC shows while a recording runs, in every mode that has a run', () => {
    expect(runBarView(input({ recording: true }))?.rec).toBe(true);
    expect(runBarView(input({ recording: false }))?.rec).toBe(false);
  });

  it("offscreen: the agent works in Reticle's own browser, so this tab says where, with no controls", () => {
    const view = runBarView(input({ tip: undefined, elsewhere: true }));
    expect(view).toMatchObject({
      mode: RunBarMode.OFFSCREEN,
      text: "Working in Reticle's browser",
      pause: false,
      resume: false,
      end: false,
    });
    expect(view?.cta).toBeUndefined();
  });

  it('a run in this tab comes before the offscreen line', () => {
    expect(runBarView(input({ elsewhere: true }))?.mode).toBe(RunBarMode.ACTING);
  });

  it('names the browser for the realm chip', () => {
    expect(browserName('Mozilla/5.0 AppleWebKit/537.36 Chrome/131.0 Safari/537.36')).toBe('Chrome');
    expect(browserName('Mozilla/5.0 Chrome/131.0 Safari/537.36 Edg/131.0')).toBe('Edge');
    expect(browserName('Mozilla/5.0 Gecko/20100101 Firefox/133.0')).toBe('Firefox');
    expect(browserName('Mozilla/5.0 Version/18.0 Safari/605.1.15')).toBe('Safari');
  });
});

describe('RunBar: the buttons do what they say', () => {
  function mounted() {
    const root = document.createElement('div');
    const dock = document.createElement('div');
    root.append(dock);
    document.body.append(root);
    const sent: string[] = [];
    let opened = 0;
    let handedBack = 0;
    let tip: { tone: string; text: string } | undefined = { tone: 'act', text: 'Clicking "Save"' };
    let state: SessionState = SessionState.ACTIVE;
    let fails = 0;
    let ran = true;
    let clockMs = 0;
    const bar = new RunBar({
      state: () => state,
      tip: { now: () => tip, steps: () => 2, quietMs: () => 0, elsewhere: () => false },
      ask: { question: () => undefined, kind: () => undefined, focus: () => undefined },
      takeover: { holding: () => false, handBack: () => void (handedBack += 1) },
      tally: () => ({ passes: 1, fails }),
      runMs: () => 0,
      harness: () => false,
      unreachable: () => undefined,
      notes: { count: () => undefined, done: () => undefined },
      recording: () => false,
      ran: () => ran,
      now: () => clockMs,
      open: () => void (opened += 1),
      emit: (i) => void sent.push(i.kind),
    });
    bar.mount(root, dock, '<svg></svg>');
    bar.refresh();
    const el = (act: string): HTMLElement | null =>
      root.querySelector(`[${RUNBAR_ATTR}] [data-reticle-runbar-btn="${act}"]`);
    return {
      root,
      bar,
      sent,
      el,
      opened: () => opened,
      handedBack: () => handedBack,
      setTip: (t: typeof tip) => void (tip = t),
      end: (f = 0) => {
        state = SessionState.ENDED;
        fails = f;
        tip = undefined;
      },
      later: (ms: number) => void (clockMs += ms),
      nothingRan: () => void (ran = false),
    };
  }

  it('shows the run while one is on screen, and rests when none is: it never steps aside', () => {
    const { root, bar, setTip } = mounted();
    expect(root.getAttribute(RUNBAR_ON_ATTR)).toBe('1');
    expect(root.querySelector(`[${RUNBAR_ATTR}] .reticle-rb-text`)?.textContent).toBe(
      'Clicking "Save"',
    );
    setTip(undefined);
    bar.refresh();
    expect(root.getAttribute(RUNBAR_ON_ATTR)).toBe('1');
    expect(root.querySelector(`[${RUNBAR_ATTR}]`)?.getAttribute('data-mode')).toBe('rest');
    bar.unmount();
  });

  // Mock board 10, states 16 and 17: a pass goes back to rest; a break waits for the person.
  it('a passed run shows for 12 s, then the capsule rests', () => {
    const { root, bar, end, later } = mounted();
    const mode = (): string | null | undefined =>
      root.querySelector(`[${RUNBAR_ATTR}]`)?.getAttribute('data-mode');
    end();
    bar.refresh();
    expect(mode()).toBe('ended');
    later(12_000);
    bar.refresh();
    expect(mode()).toBe('rest');
    bar.unmount();
  });

  it('a broken run stays until the person opens the panel', () => {
    const { root, bar, end, later, el } = mounted();
    const mode = (): string | null | undefined =>
      root.querySelector(`[${RUNBAR_ATTR}]`)?.getAttribute('data-mode');
    end(1);
    bar.refresh();
    later(60_000);
    bar.refresh();
    expect(mode()).toBe('ended');
    el('cta')?.click();
    expect(mode()).toBe('rest');
    bar.unmount();
  });

  it('a session that ends with nothing done does not claim a result', () => {
    const { root, bar, end, nothingRan } = mounted();
    nothingRan();
    end();
    bar.refresh();
    expect(root.querySelector(`[${RUNBAR_ATTR}]`)?.getAttribute('data-mode')).toBe('rest');
    bar.unmount();
  });

  it('Pause and End send the same controls as the panel; the logo opens the panel', () => {
    const { bar, sent, el, opened } = mounted();
    el('pause')?.click();
    el('end')?.click();
    el('open')?.click();
    expect(sent).toEqual([HumanControlKind.PAUSE, HumanControlKind.END]);
    expect(opened()).toBe(1);
    bar.unmount();
  });

  it('Resume and the CTA are hidden while the agent acts', () => {
    const { bar, el } = mounted();
    expect(el('resume')?.hidden).toBe(true);
    expect(el('cta')?.hidden).toBe(true);
    bar.unmount();
  });

  it('an agent.plan push turns "Step 2" into "2 of 3"; a bad push changes nothing', () => {
    const { root, bar } = mounted();
    const steps = (): string | null | undefined =>
      root.querySelector(`[${RUNBAR_ATTR}] .reticle-rb-steps`)?.textContent;
    expect(steps()).toBe('Step 2');
    bar.planFrom({ steps: [] });
    expect(steps()).toBe('Step 2');
    bar.planFrom({ steps: ['Open checkout', 'Pay', 'See the receipt'] });
    expect(steps()).toBe('2 of 3');
    bar.unmount();
  });
});
