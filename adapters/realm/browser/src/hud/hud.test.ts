// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { HumanControlKind } from '@reticlehq/core';
import type { ControlIntent } from '../presenter/presenter-config.js';
import { Hud } from './hud.js';
import { HudPlace } from './hud-root.js';
import { HudRealm, HudSession, HudTab, StepResult } from './hud-state.js';

let hud: Hud | undefined;
afterEach(() => {
  hud?.destroy();
  hud = undefined;
});

function mounted() {
  const sent: ControlIntent[] = [];
  const store = new Map<string, string>();
  let now = 1000;
  hud = new Hud({
    realm: HudRealm.COMPUTER,
    place: HudPlace.CENTER,
    now: () => now,
    emit: (i) => sent.push(i),
    storage: { get: (k) => store.get(k) ?? null, set: (k, v) => void store.set(k, v) },
  });
  hud.mount();
  const h = hud;
  const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
  const click = (act: string, extra = '') => q(`[data-hud-act="${act}"]${extra}`)?.click();
  return { h, sent, store, q, click, later: (ms: number) => void (now += ms) };
}

const capsuleText = () => document.querySelector('.rh-capsule .rh-text')?.textContent;

describe('the control panel', () => {
  it('shows the capsule at rest, and the first-run sheet once', () => {
    const { q, click, store } = mounted();
    expect(capsuleText()).toBe('Ready');
    expect(q('.rh-sheet')).not.toBeNull();
    click('welcomed');
    expect(q('.rh-sheet')).toBeNull();
    expect(store.get('reticle.panel.welcomed')).toBe('1');
  });

  it('a run on the computer: the step, the app, and Pause sends the pause the daemon knows', () => {
    const { h, sent, click } = mounted();
    h.dispatch({ type: 'app', name: 'Notes', now: 1000 });
    h.dispatch({ type: 'step', text: 'Open Settings', now: 1100 });
    expect(capsuleText()).toBe('Open Settings');
    expect(document.querySelector('.rh-capsule')?.textContent).toContain('in Notes');
    click('pause');
    click('end');
    expect(sent.map((i) => i.kind)).toEqual([HumanControlKind.PAUSE, HumanControlKind.END]);
  });

  it('the mark opens the panel above the capsule, on Now; Esc closes it', () => {
    const { q, click } = mounted();
    click('panel');
    expect(q('.rh-panel')).not.toBeNull();
    expect(q('[role="tab"][aria-selected="true"]')?.textContent).toBe('Now');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(q('.rh-panel')).toBeNull();
  });

  it('a note goes to the agent as a message, and waits in the panel until read', () => {
    const { h, sent, q, click } = mounted();
    click('panel');
    const input = q<HTMLInputElement>('form[data-hud-form="send-note"] input');
    if (null === input) {
      throw new Error('no note box');
    }
    input.value = 'Use the EU card';
    q<HTMLFormElement>('form[data-hud-form="send-note"]')?.requestSubmit();
    expect(sent).toEqual([{ kind: HumanControlKind.MESSAGE, text: 'Use the EU card' }]);
    expect(q('.rh-outbox')?.textContent).toContain('Use the EU card');
    h.dispatch({ type: 'notesRead' });
    expect(q('.rh-outbox')).toBeNull();
  });

  it('keeps what the person types while the panel repaints', () => {
    const { h, q, click, later } = mounted();
    click('panel');
    const input = q<HTMLInputElement>('form[data-hud-form="send-note"] input');
    if (null === input) {
      throw new Error('no note box');
    }
    input.value = 'half a no';
    later(1000);
    h.dispatch({ type: 'step', text: 'A step arrives', now: 2000 });
    expect(q<HTMLInputElement>('form[data-hud-form="send-note"] input')?.value).toBe('half a no');
  });

  it('an ask: the capsule says the person is needed, Answer opens it, an option answers it', () => {
    const { h, sent, q, click } = mounted();
    h.dispatch({
      type: 'ask',
      ask: { askId: 'a1', question: 'Which plan?', kind: 'choice', options: ['Monthly', 'Yearly'] },
    });
    expect(capsuleText()).toBe('Needs you: Which plan?');
    click('answer');
    expect(q('.rh-ask .rh-q')?.textContent).toBe('Which plan?');
    click('answer-option', '[data-hud-value="1"]');
    expect(sent).toEqual([{ kind: HumanControlKind.ANSWER, askId: 'a1', value: ['Yearly'] }]);
    expect(q('.rh-ask')).toBeNull();
  });

  it('a multi ask: options toggle, and Send sends every one picked', () => {
    const { h, sent, q, click } = mounted();
    h.dispatch({
      type: 'ask',
      ask: { askId: 'm', question: 'Which sheets?', kind: 'multi', options: ['Q3', 'Q4', 'Q1'] },
    });
    click('answer');
    const opt = (i: number) => q(`[data-hud-act="answer-option"][data-hud-value="${String(i)}"]`);
    opt(0)?.click();
    opt(1)?.click();
    opt(0)?.click();
    opt(2)?.click();
    expect(sent).toEqual([]);
    expect(opt(1)?.getAttribute('aria-pressed')).toBe('true');
    click('answer-multi');
    expect(sent).toEqual([{ kind: HumanControlKind.ANSWER, askId: 'm', value: ['Q4', 'Q1'] }]);
  });

  it('a confirm ask: Skip answers deny, as the card on the page does', () => {
    const { h, sent, click } = mounted();
    h.dispatch({
      type: 'ask',
      ask: { askId: 'c', question: 'Delete 3 users?', kind: 'confirm', options: [] },
    });
    click('answer');
    click('skip');
    expect(sent).toEqual([{ kind: HumanControlKind.ANSWER, askId: 'c', value: 'deny' }]);
  });

  it('a secret on the computer: the person types it in the app; only "typed" travels', () => {
    const { h, sent, click } = mounted();
    h.dispatch({
      type: 'ask',
      ask: { askId: 's', question: 'The 2FA code', kind: 'secret', options: [] },
    });
    click('answer');
    click('secret-typed');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: HumanControlKind.ANSWER, askId: 's' });
    expect(JSON.stringify(sent[0])).not.toContain('2FA');
  });

  it('a finished run with a break: the capsule says it, and opening goes to the result', () => {
    const { h, q, click } = mounted();
    h.dispatch({ type: 'step', text: 'Pay', now: 1000 });
    h.dispatch({
      type: 'effect',
      text: 'No VAT line',
      result: StepResult.FAIL,
      source: 'src/receipt.tsx:48',
    });
    h.dispatch({ type: 'session', state: HudSession.ENDED, now: 2000 });
    expect(capsuleText()).toBe('1 broke');
    click('result');
    expect(h.state.panel.tab).toBe(HudTab.ACTIVITY);
    expect(q('.rh-result .rh-src code')?.textContent).toBe('src/receipt.tsx:48');
  });

  it('settings switch and stay; Stop asks for a second click', () => {
    const { h, store, click, q } = mounted();
    let stopped = 0;
    h.destroy();
    hud = new Hud({
      realm: HudRealm.COMPUTER,
      place: HudPlace.CENTER,
      now: () => 0,
      emit: () => undefined,
      stopReticle: () => void (stopped += 1),
      storage: { get: (k) => store.get(k) ?? null, set: (k, v) => void store.set(k, v) },
    });
    hud.mount();
    click('panel');
    click('tab', '[data-hud-tab="settings"]');
    click('setting', '[data-hud-value="reduceMotion"]');
    expect(q('[data-hud-value="reduceMotion"]')?.getAttribute('aria-checked')).toBe('true');
    expect(JSON.parse(store.get('reticle.panel.settings') ?? '{}')).toMatchObject({
      reduceMotion: true,
    });
    click('stop-reticle');
    expect(stopped).toBe(0);
    click('stop-reticle');
    expect(stopped).toBe(1);
  });
});

// What the old HUD had, in the panel: the project's impact, the saved flows with Replay, the
// account, and the Harness. A Mac user lost all four when the panel came, until these.
describe('the control panel has what the old HUD had', () => {
  const impact = {
    projectName: 'shop',
    passed: 40,
    failed: 3,
    unknown: 1,
    days: [{ date: '2026-11-20', passed: 5, failed: 1 }],
    defects: [{ title: 'Receipt has no VAT line', source: 'src/receipt.tsx:48' }],
    account: { signedIn: false },
    harness: { enabled: false, entitled: true },
  };

  it("Impact shows the project's numbers and what broke most, with where", () => {
    const { h, q, click } = mounted();
    h.dispatch({ type: 'impact', impact });
    click('panel');
    click('tab', '[data-hud-tab="impact"]');
    expect(q('.rh-body')?.textContent).toContain('40');
    expect(q('.rh-body')?.textContent).toContain('Receipt has no VAT line');
    expect(q('.rh-defects .rh-chip-fail')?.textContent).toBe('src/receipt.tsx:48');
    // A day with no failure draws no red: a sliver of it read as a failure that was not there.
    h.dispatch({
      type: 'impact',
      impact: { ...impact, days: [{ date: 'd', passed: 3, failed: 0 }] },
    });
    expect(q('.rh-bar-fail')).toBeNull();
  });

  it('Memory lists the saved flows, and Replay sends the replay the daemon knows', () => {
    const { h, sent, click } = mounted();
    h.dispatch({ type: 'flows', flows: [{ name: 'checkout-eu' }, { name: 'signup' }] });
    click('panel');
    click('tab', '[data-hud-tab="memory"]');
    click('replay', '[data-hud-value="1"]');
    expect(sent).toEqual([{ kind: HumanControlKind.REPLAY, text: 'signup' }]);
  });

  it('Settings: sign in, and the Harness switch; the page-only switches are not offered here', () => {
    const { h, sent, q, click } = mounted();
    h.dispatch({ type: 'impact', impact });
    click('panel');
    click('tab', '[data-hud-tab="settings"]');
    expect(q('[data-hud-value="sponsored"]')).toBeNull();
    expect(q('[data-hud-value="reduceMotion"]')).not.toBeNull();
    click('sign-in');
    click('harness-toggle');
    expect(sent).toEqual([
      { kind: HumanControlKind.SIGNIN },
      { kind: HumanControlKind.HARNESS, text: 'on' },
    ]);
    expect(q('[data-hud-act="harness-toggle"]')?.getAttribute('aria-checked')).toBe('true');
  });

  it("Now offers Reticle's agent when it is allowed, and not before", () => {
    const { h, sent, q, click } = mounted();
    h.dispatch({ type: 'impact', impact });
    click('panel');
    expect(q('[data-hud-act="harness-run"]')).toBeNull();
    h.dispatch({
      type: 'impact',
      impact: { ...impact, harness: { enabled: true, entitled: true } },
    });
    click('harness-run');
    expect(sent).toEqual([{ kind: HumanControlKind.HARNESS_RUN }]);
  });
});
