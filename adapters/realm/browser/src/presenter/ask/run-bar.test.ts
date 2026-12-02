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
    expect(runBarView(input({ tip: { tone: 'done', text: 'Run ended' } }))).toMatchObject({
      mode: RunBarMode.ENDED,
      cta: 'See result',
      pause: false,
      end: false,
    });
  });

  it('no run on screen: no bar', () => {
    expect(runBarView(input({ tip: undefined }))).toBeUndefined();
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
    const bar = new RunBar({
      state: () => SessionState.ACTIVE,
      tip: { now: () => tip, steps: () => 2, quietMs: () => 0, elsewhere: () => false },
      ask: { question: () => undefined, focus: () => undefined },
      takeover: { holding: () => false, handBack: () => void (handedBack += 1) },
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
    };
  }

  it('shows while a run is on screen, and steps aside when it is not', () => {
    const { root, bar, setTip } = mounted();
    expect(root.getAttribute(RUNBAR_ON_ATTR)).toBe('1');
    expect(root.querySelector(`[${RUNBAR_ATTR}] .reticle-rb-text`)?.textContent).toBe(
      'Clicking "Save"',
    );
    setTip(undefined);
    bar.refresh();
    expect(root.getAttribute(RUNBAR_ON_ATTR)).toBe('0');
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
