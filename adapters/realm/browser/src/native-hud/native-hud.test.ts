/**
 * Asked for: one control panel on the computer, the same in every realm (HUD mock, board 8). The
 * macOS shell shows this page; the realm's messages drive the panel, and the person's controls go
 * back to the realm as the same messages the old HUD sent, so the realm needs nothing new.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { HumanControlKind } from '@reticlehq/core';
import { mountNativeHud, type NativeHud } from './native-hud.js';

/** A payload as the daemon sends it: every one has `at`, and a step or a verdict names its tool. */
const real = (p: Record<string, unknown>): Record<string, unknown> => ({
  at: 't',
  tool: 'reticle_act',
  ...p,
});

let hud: NativeHud | undefined;
afterEach(() => {
  hud?.destroy();
  hud = undefined;
});

const said: Record<string, unknown>[] = [];
const mount = (): NativeHud => {
  said.length = 0;
  hud = mountNativeHud((message) => said.push(message));
  return hud;
};
const q = <T extends Element = HTMLElement>(sel: string): T | null =>
  document.querySelector<T>(sel);
const capsule = (): string => q('.rh-capsule')?.textContent ?? '';
const click = (act: string): void => q(`[data-hud-act="${act}"]`)?.click();

describe('the control panel of the computer realm', () => {
  it('is one capsule at the bottom centre of the screen, and a pointer', () => {
    mount();
    expect(q('[data-reticle-panel]')?.getAttribute('data-place')).toBe('center');
    expect(q('.rh-capsule')).not.toBeNull();
    expect(q('[data-reticle-cursor] svg')).not.toBeNull();
  });

  it("moves the pointer's tip to the screen point the realm acts on, in the realm's time", () => {
    const h = mount();
    h.receive({ t: 'move', x: 400, y: 220, ms: 180 });
    const cursor = q('[data-reticle-cursor]');
    expect(cursor?.style.transform).toBe('translate(400px, 220px)');
    expect(cursor?.style.transitionDuration).toContain('180ms');
    expect(said).toContainEqual({ pointer: [400, 220] });
  });

  it('says what the realm does, where, and what that did', () => {
    const h = mount();
    h.receive({ t: 'app', name: 'Notes' });
    h.receive({ t: 'act', text: 'press button "Save"' });
    expect(capsule()).toContain('press button "Save"');
    expect(capsule()).toContain('in Notes');
    h.receive({ t: 'effect', text: '1 change', kind: 'ok' });
    expect(h.hud.state.run?.steps[0]).toMatchObject({ result: 'ok', evidence: ['1 change'] });
  });

  it('tells the realm when the person pauses, resumes or ends', () => {
    const h = mount();
    h.receive({ t: 'app', name: 'Notes' });
    h.receive({ t: 'act', text: 'type "hello"' });
    click('pause');
    expect(said).toContainEqual({ paused: true });
    h.receive({ t: 'turn', state: 'paused' });
    click('resume');
    expect(said).toContainEqual({ paused: false });
    click('end');
    expect(said).toContainEqual({ stopped: true });
  });

  it('takes the mouse only over the panel, so a click anywhere else goes to the app below', () => {
    const h = mount();
    const part = q('.rh-capsule');
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: (x: number) => (x > 100 ? part : document.body),
    });
    try {
      expect(h.hit(500, 500)).toBe(true);
      expect(h.hit(50, 50)).toBe(false);
    } finally {
      delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it('hides the pointer, and opens the panel, when the realm asks', () => {
    const h = mount();
    h.receive({ t: 'move', x: 10, y: 10, ms: 0 });
    h.receive({ t: 'hide' });
    expect(q('[data-reticle-cursor]')?.getAttribute('data-on')).toBe('0');
    h.receive({ t: 'open' });
    expect(q('.rh-panel')).not.toBeNull();
  });

  // The person's turn: the agent yields with a question (a 2FA code, a click only a person may
  // make). The capsule says the person is needed; the panel has Done; Done tells the realm.
  it("asks for the person's turn, and tells the realm when the person presses Done", () => {
    const h = mount();
    h.receive({ t: 'app', name: 'Mail' });
    h.receive({ t: 'turn', state: 'ended', tone: 'ask', text: 'Type the 2FA code' });
    expect(capsule()).toContain('Needs you: Type the 2FA code');
    click('answer');
    click('turn-done');
    expect(said).toContainEqual({ done: true });
    expect(h.hud.state.ask).toBeUndefined();
  });

  it("shows the agent's ask from a daemon push, and sends the answer back as a control", () => {
    const h = mount();
    h.receive({
      t: 'push',
      name: 'ask',
      args: { askId: 'a1', kind: 'choice', question: 'Which account?', options: ['Work', 'Home'] },
    });
    expect(capsule()).toContain('Needs you: Which account?');
    click('answer');
    q('[data-hud-act="answer-option"][data-hud-value="0"]')?.click();
    expect(said).toContainEqual({
      control: { kind: HumanControlKind.ANSWER, askId: 'a1', value: ['Work'] },
    });
  });

  // The window is as big as the panel, not the screen: a full-screen window that took the mouse
  // over the HUD took it everywhere, and the realm refused each action as covered.
  it('reports the box of the panel, so its window is only that big', () => {
    const h = mount();
    const part = q('.rh-capsule');
    if (part !== null) {
      part.getBoundingClientRect = () => new DOMRect(560, 836, 320, 40);
    }
    h.reportBox();
    const boxes = said.filter((m) => 'box' in m);
    expect(boxes.at(-1)?.['box']).toEqual([560 - 16, 836 - 16, 320 + 32, 40 + 32]);
  });

  it('draws no pointer of its own when a pointer window stands beside it', () => {
    hud = mountNativeHud((message) => said.push(message), { pointerWindow: true });
    expect(q('[data-reticle-cursor]')?.style.display).toBe('none');
    expect(q('[data-reticle-ring]')?.style.display).toBe('none');
  });

  // One panel for every realm: the realm forwards the daemon's hook stream, so a step the agent
  // takes in a browser shows here beside the application's own steps.
  it('shows a browser step from the hook stream beside the steps in the app', () => {
    const h = mount();
    h.receive({ t: 'app', name: 'Mail' });
    h.receive({ t: 'act', text: 'open "Receipt"' });
    h.receive({
      t: 'event',
      payload: real({ event: 'step', text: 'click "Pay"', url: 'http://localhost:3000/checkout' }),
    });
    h.receive({
      t: 'event',
      payload: real({ event: 'verdict', verified: 'yes', tool: 'x', at: 'y' }),
    });
    expect(capsule()).toContain('click "Pay"');
    expect(capsule()).toContain('in localhost:3000/checkout');
    expect(h.hud.state.run?.steps.map((s) => s.result)).toEqual([undefined, 'pass']);
  });

  // `reticle-computer --panel`: no application is joined, and the run comes only from the stream.
  it('the panel alone shows a run that comes only from the stream', () => {
    const h = mount();
    const base = { at: 'x', agent: 'claude-code', sessionId: 'tab-1' };
    h.receive({ t: 'event', payload: real({ ...base, event: 'turn', state: 'active' }) });
    h.receive({
      t: 'event',
      payload: real({
        ...base,
        event: 'step',
        tool: 'reticle_act',
        text: 'click "Pay"',
        url: 'http://localhost:3000/checkout',
      }),
    });
    expect(h.hud.state.run?.steps.map((s) => s.text)).toEqual(['click "Pay"']);
    expect(capsule()).toContain('click "Pay"');
  });

  it("does not show this realm's own step twice when the stream says it too", () => {
    const h = mount();
    h.receive({ t: 'app', name: 'Mail' });
    h.receive({ t: 'act', text: 'open "Receipt"' });
    h.receive({
      t: 'event',
      payload: real({ event: 'step', text: 'click e4', url: 'app://Mail/' }),
    });
    expect(h.hud.state.run?.steps.map((s) => s.text)).toEqual(['open "Receipt"']);
  });

  it('shows a step another agent takes in another application', () => {
    const h = mount();
    h.receive({ t: 'app', name: 'Mail' });
    h.receive({ t: 'act', text: 'open "Receipt"' });
    h.receive({
      t: 'event',
      payload: real({
        event: 'step',
        text: 'open "Sheet"',
        url: 'app://Numbers/',
        agent: 'B',
        sessionId: 's2',
      }),
    });
    expect(h.hud.state.others['B']?.run?.steps.map((s) => s.text)).toEqual(['open "Sheet"']);
    expect(capsule()).toContain('+1 agent');
  });

  it('takes the saved flows from a push, and narration is a step only until the stream is in', () => {
    const h = mount();
    h.receive({ t: 'push', name: 'flows', args: { flows: ['checkout-eu'] } });
    expect(h.hud.state.flows).toEqual([{ name: 'checkout-eu' }]);
    h.receive({ t: 'narrate', text: 'click "Pay"' });
    expect(h.hud.state.run?.steps.map((s) => s.text)).toEqual(['click "Pay"']);
    h.receive({ t: 'event', payload: real({ event: 'turn', state: 'active', at: 'x' }) });
    h.receive({ t: 'narrate', text: 'click "Pay" again' });
    expect(h.hud.state.run?.steps.map((s) => s.text)).toEqual(['click "Pay"']);
  });

  // The panel is not a session, so its controls name the session of the run in front.
  it('a note sent from the panel names the session of the last step', () => {
    const h = mount();
    h.receive({
      t: 'event',
      payload: real({
        event: 'step',
        text: 'click "Pay"',
        url: 'http://localhost:3000/',
        sessionId: 'tab-7',
      }),
    });
    click('panel');
    const input = q<HTMLInputElement>('form[data-hud-form="send-note"] input');
    if (null === input) {
      throw new Error('no note box');
    }
    input.value = 'Use the EU card';
    q<HTMLFormElement>('form[data-hud-form="send-note"]')?.requestSubmit();
    expect(said).toContainEqual({
      control: { kind: HumanControlKind.MESSAGE, text: 'Use the EU card' },
      sessionId: 'tab-7',
    });
  });

  it('moves to a corner when the realm acts under it', () => {
    const h = mount();
    h.receive({ t: 'corner', corner: 'top-left' });
    expect(q('[data-reticle-panel]')?.getAttribute('data-place')).toBe('top-left');
    h.receive({ t: 'corner', corner: 'nowhere' });
    expect(q('[data-reticle-panel]')?.getAttribute('data-place')).toBe('top-left');
  });
});
