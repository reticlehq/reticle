/**
 * What the founder kept from the old page panel when the page moved to this one (2026-12-03): pin
 * notes on the page, copy the run log, the coding agent row with Copy prompt, sign out and the
 * dashboard, Share on Impact, and hide until reload. The panel had none of them.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Hud, type HudHost } from './hud.js';
import type { ImpactView } from './hud-data.js';
import { HudPlace } from './hud-root.js';
import { HudRealm } from './hud-state.js';
import { panelKeyLabel } from './hud-views.js';

let hud: Hud | undefined;
const copied: string[] = [];
const calls: string[] = [];
afterEach(() => {
  hud?.destroy();
  hud = undefined;
  copied.length = 0;
  calls.length = 0;
});

function mounted(extra: Partial<HudHost> = {}) {
  hud = new Hud({
    realm: HudRealm.PAGE,
    place: HudPlace.RIGHT,
    now: () => 1000,
    emit: () => undefined,
    copy: (text) => void copied.push(text),
    notesStart: () => void calls.push('notes'),
    hide: () => void calls.push('hide'),
    runLog: () => 'the run log',
    ...extra,
  });
  hud.mount();
  const h = hud;
  const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
  const click = (act: string, extra2 = '') => q(`[data-hud-act="${act}"]${extra2}`)?.click();
  const tab = (name: string) => {
    click('panel');
    click('tab', `[data-hud-tab="${name}"]`);
  };
  return { h, q, click, tab };
}

const impact: ImpactView = {
  projectName: 'shop',
  passed: 3,
  failed: 0,
  unknown: 0,
  days: [],
  defects: [],
  account: { signedIn: true, who: 'dev@example.com' },
  agents: [],
  dashboardUrl: 'https://app.reticle.sh/p/shop',
  shareText: 'Reticle proved 3 flows on shop',
};

describe('the parts of the old page panel that the new one keeps', () => {
  it('Memory pins notes on the page', () => {
    const { click, tab } = mounted();
    tab('memory');
    click('notes-start');
    expect(calls).toEqual(['notes']);
  });

  it('Activity copies the run log', () => {
    const { h, click, tab } = mounted();
    h.dispatch({ type: 'step', text: 'click button "Add"', now: 1000 });
    tab('activity');
    click('copy-log');
    expect(copied).toEqual(['the run log']);
  });

  it('Now says no coding agent is connected, and copies a prompt to paste into one', () => {
    const { h, q, click, tab } = mounted();
    h.dispatch({ type: 'impact', impact });
    tab('now');
    expect(q('.rh-agent')?.textContent).toContain('No coding agent connected');
    click('copy-prompt');
    expect(copied[0]).toContain('Use Reticle to check');
    h.dispatch({ type: 'impact', impact: { ...impact, agents: ['claude-code'] } });
    expect(q('.rh-agent')?.textContent).toContain('claude-code connected');
  });

  it('Settings copies the sign-out command and opens the dashboard', () => {
    const { h, q, click, tab } = mounted();
    h.dispatch({ type: 'impact', impact });
    tab('settings');
    click('copy-signout');
    expect(copied).toEqual(['reticle logout']);
    expect(q<HTMLAnchorElement>('a.rh-dashboard')?.href).toBe('https://app.reticle.sh/p/shop');
  });

  it('Impact shares the project on X and LinkedIn', () => {
    const { h, q, tab } = mounted();
    h.dispatch({ type: 'impact', impact });
    tab('impact');
    const links = [...document.querySelectorAll<HTMLAnchorElement>('.rh-share a')].map(
      (a) => a.href,
    );
    expect(links.some((l) => l.startsWith('https://twitter.com/intent/tweet'))).toBe(true);
    expect(links.some((l) => l.startsWith('https://www.linkedin.com/'))).toBe(true);
    expect(q('.rh-share a')?.getAttribute('rel')).toContain('noopener');
  });

  it('Settings hides the panel until the page reloads', () => {
    const { click, tab } = mounted();
    tab('settings');
    click('hide');
    expect(calls).toEqual(['hide']);
  });

  it('offers none of them on the computer, where they mean nothing', () => {
    hud = new Hud({
      realm: HudRealm.COMPUTER,
      place: HudPlace.CENTER,
      now: () => 1,
      emit: () => {},
    });
    hud.mount();
    hud.toggle(true);
    hud.dispatch({ type: 'panel', open: true, tab: 'memory' });
    expect(document.querySelector('[data-hud-act="notes-start"]')).toBeNull();
  });

  // The run bar said "⌥R" and nothing listened for it; on Windows and Linux there is no ⌥.
  it('⌥R (Alt+R off a Mac) opens and closes the panel, and the capsule names the key', () => {
    const { q } = mounted();
    const key = (target: EventTarget = document.body) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, bubbles: true }),
      );
    expect(q('.rh-capsule')?.textContent).toMatch(/⌥R|Alt\+R/);
    key();
    expect(q('.rh-panel')).not.toBeNull();
    key();
    expect(q('.rh-panel')).toBeNull();
  });

  it('never takes ⌥R from a field the person types in', () => {
    const { q } = mounted();
    const input = document.createElement('input');
    document.body.append(input);
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: '®', code: 'KeyR', altKey: true, bubbles: true }),
    );
    expect(q('.rh-panel')).toBeNull();
    input.remove();
  });

  it('names the key the platform has', () => {
    expect(panelKeyLabel('MacIntel')).toBe('⌥R');
    expect(panelKeyLabel('Win32')).toBe('Alt+R');
    expect(panelKeyLabel('Linux x86_64')).toBe('Alt+R');
  });
});
