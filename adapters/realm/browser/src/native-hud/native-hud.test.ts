/**
 * Asked for: the computer HUD is the browser HUD, with its logo, dock, drag, settings and exit.
 * The macOS HUD was a separate window of its own drawing: a round button with no settings, no
 * exit and no way to move it. Now the macOS HUD shows the browser HUD itself, full screen and
 * click-through, and this host joins it to the realm's messages.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { mountNativeHud, type NativeHud } from './native-hud.js';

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

describe('the HUD of the computer realm', () => {
  it('is the browser HUD: its dock, its logo button and its pointer', () => {
    mount();
    expect(document.querySelector('[data-reticle-fab]')).not.toBeNull();
    expect(document.querySelector('[data-reticle-settings-btn]')).not.toBeNull();
    expect(document.querySelector('[data-reticle-cursor] svg')).not.toBeNull();
  });

  it("moves the pointer's tip to the screen point the realm acts on, in the realm's time", () => {
    const h = mount();
    h.receive({ t: 'move', x: 400, y: 220, ms: 180 });
    const cursor = document.querySelector<HTMLElement>('[data-reticle-cursor]');
    expect(cursor?.style.transform).toBe('translate(400px, 220px)');
    expect(cursor?.style.transitionDuration).toContain('180ms');
    expect(cursor?.getAttribute('data-on')).toBe('1');
    expect(said).toContainEqual({ pointer: [400, 220] });
  });

  it("says what the realm does, and what that did, in the HUD's own line and log", () => {
    const h = mount();
    h.receive({ t: 'app', name: 'TextEdit' });
    h.receive({ t: 'act', text: 'Press New Document' });
    expect(document.querySelector('[data-reticle-act-line]')?.textContent).toContain(
      'Press New Document',
    );
    h.receive({ t: 'effect', text: 'a window appeared', kind: 'ok' });
    expect(document.querySelector('[data-reticle-log]')?.textContent).toContain(
      'a window appeared',
    );
  });

  it('tells the realm when the person pauses, resumes, ends, or kills Reticle', () => {
    mount();
    document.querySelector<HTMLElement>('[data-reticle-pause]')?.click();
    expect(said).toContainEqual({ paused: true });
    document.querySelector<HTMLElement>('[data-reticle-pause]')?.click();
    expect(said).toContainEqual({ paused: false });
    document.querySelector<HTMLElement>('[data-reticle-end]')?.click();
    expect(said).toContainEqual({ stopped: true });
  });

  it('takes the mouse only over the HUD, so a click anywhere else goes to the app below', () => {
    const h = mount();
    const fab = document.querySelector('[data-reticle-fab]');
    // jsdom has no layout, so the page answers which element is at a point here.
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: (x: number) => (x > 100 ? fab : document.body),
    });
    try {
      expect(h.hit(500, 500)).toBe(true);
      expect(h.hit(50, 50)).toBe(false);
    } finally {
      delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it('hides the pointer, and opens the HUD, when the realm asks', () => {
    const h = mount();
    h.receive({ t: 'move', x: 10, y: 10, ms: 0 });
    h.receive({ t: 'hide' });
    expect(document.querySelector('[data-reticle-cursor]')?.getAttribute('data-on')).toBe('0');
    h.receive({ t: 'open' });
    expect(document.querySelector('[data-reticle-chat-panel]')).not.toBeNull();
  });

  // The person's turn: the agent yields with a question (a 2FA code, a click only a person may
  // make). The computer HUD had a Done button for the end of that turn; the browser HUD had none.
  it("shows Done on the person's turn, and tells the realm when the person presses it", () => {
    const h = mount();
    h.receive({ t: 'app', name: 'Mail' });
    const done = (): HTMLElement | null => document.querySelector('[data-reticle-done]');
    expect(done()?.hidden).toBe(true);
    h.receive({ t: 'turn', state: 'ended', tone: 'ask', text: 'Type the 2FA code' });
    expect(done()?.hidden).toBe(false);
    expect(document.querySelector('[data-reticle-banner]')?.textContent).toContain(
      'Type the 2FA code',
    );
    done()?.click();
    expect(said).toContainEqual({ done: true });
    // The agent's turn again: Done goes, and Pause is back.
    expect(done()?.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>('[data-reticle-pause]')?.hidden).toBe(false);
  });

  // The HUD's window is as big as the HUD, not the screen. A full-screen window that took the mouse
  // over the HUD took it everywhere, so while a person rested the mouse on the HUD, every point of
  // the screen read as covered and the realm refused each action.
  it('reports the box of the HUD, so its window is only that big', () => {
    const h = mount();
    h.receive({ t: 'app', name: 'Mail' });
    const dock = document.querySelector<HTMLElement>('[data-reticle-dock]');
    expect(dock).not.toBeNull();
    if (dock !== null) {
      dock.getBoundingClientRect = () => new DOMRect(1100, 830, 320, 50);
    }
    h.reportBox();
    const boxes = said.filter((m) => 'box' in m);
    expect(boxes.at(-1)?.['box']).toEqual([1100 - 16, 830 - 16, 320 + 32, 50 + 32]);
  });

  it('draws no pointer and no glow of its own in a window that has a pointer window beside it', () => {
    hud = mountNativeHud((message) => said.push(message), { pointerWindow: true });
    for (const part of ['cursor', 'glow', 'ring']) {
      expect(document.querySelector<HTMLElement>(`[data-reticle-${part}]`)?.style.display).toBe(
        'none',
      );
    }
  });

  it('moves to another corner when the realm acts under it', () => {
    const h = mount();
    h.receive({ t: 'corner', corner: 'bottom-left' });
    // The browser HUD's own placement: the dock is placed, as after a drag, at the left edge.
    const dock = document.querySelector<HTMLElement>('[data-reticle-dock]');
    expect(dock?.style.getPropertyValue('--reticle-hud-x') ?? '').not.toBe('');
  });

  it("shows an agent's ask, and sends the person's answer back to the realm", () => {
    mount();
    hud?.receive({ t: 'app', name: 'Excel' });
    hud?.receive({
      t: 'push',
      name: 'ask',
      args: { askId: 'a1', kind: 'choice', question: 'Which sheet?', options: ['Q3', 'Q4'] },
    });
    const card = document.querySelector('[data-reticle-ask]');
    expect(card?.textContent).toContain('Which sheet?');
    [...(card?.querySelectorAll<HTMLElement>('button') ?? [])]
      .find((b) => b.textContent?.includes('Q4'))
      ?.click();
    expect(said).toContainEqual({ control: { kind: 'answer', askId: 'a1', value: ['Q4'] } });
  });
});
