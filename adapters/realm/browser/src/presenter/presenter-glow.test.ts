import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionState } from '@reticlehq/core';
import { Presenter } from './presenter.js';
import { BRAND_NAME } from './chrome/presenter-brand.js';
import { GLOW_LABEL_ATTR } from './presenter-config.js';
import { buildSnapshot } from '@/dom/snapshot.js';
import { dataBusy, dataOn, until } from './presenter.test-helpers.js';

function setVisibilityState(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function glowLabel(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-reticle-glow] [${GLOW_LABEL_ATTR}]`);
}

function isShown(el: Element | null): boolean {
  return el !== null && 'none' !== getComputedStyle(el).display;
}

beforeEach(() => {
  sessionStorage.clear();
  document.body.innerHTML = '';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });
});

afterEach(() => {
  document.querySelectorAll('[data-reticle-overlay]').forEach((el) => el.remove());
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });
});

describe('presenter glow label and background-tab cleanup (#2500)', () => {
  it('shows a Reticle label inside the glow while it is on, and hides it when off', () => {
    document.body.innerHTML = '<button>Save</button>';
    const p = new Presenter({ paceMs: 0 });
    p.mount();

    const label = glowLabel();
    expect(label).not.toBeNull();
    expect(label?.textContent).toBe(BRAND_NAME);
    expect(isShown(label)).toBe(false);

    p.sessionStart();
    expect(dataOn()).toBe('1');
    expect(isShown(label)).toBe(true);

    const snap = buildSnapshot({ mode: 'full' });
    expect(snap.tree).toContain('button "Save"');
    expect(snap.tree).not.toContain(BRAND_NAME);

    p.sessionEnd();
    expect(dataOn()).toBe('0');
    expect(isShown(label)).toBe(false);
    p.destroy();
  });

  it('clears the glow on visibilitychange after a long idle in a background tab (session mode)', () => {
    let clock = 0;
    const p = new Presenter({
      paceMs: 0,
      border: 'session',
      now: () => clock,
      idleAfterMs: 60_000,
      glowFadeMs: 60_000,
      heartbeatMs: 60_000,
      idleEndMs: 300_000,
      endedFadeMs: 60_000,
    });
    p.mount();
    p.sessionStart();
    p.status('Clicking Save');

    expect(dataOn()).toBe('1');
    expect(dataBusy()).toBe('1');

    // Move tab to background; timers are simulated as throttled/frozen.
    setVisibilityState('hidden');
    clock = 400_000;
    // Return to tab: visibilitychange reconciles against the clock immediately.
    setVisibilityState('visible');

    expect(p.state).toBe(SessionState.ENDED);
    expect(p.glowPhase()).toBe('idle');
    expect(dataOn()).toBe('0');
    expect(dataBusy()).toBe('0');
    expect(isShown(glowLabel())).toBe(false);
    p.destroy();
  });

  it('clears the glow on visibilitychange after idle in a background tab (busy mode)', () => {
    let clock = 0;
    const p = new Presenter({
      paceMs: 0,
      border: 'busy',
      now: () => clock,
      idleAfterMs: 60_000,
      glowFadeMs: 60_000,
    });
    p.mount();
    p.status('Clicking Save');

    expect(dataOn()).toBe('1');
    expect(p.glowPhase()).toBe('busy');

    setVisibilityState('hidden');
    clock = 150_000;
    setVisibilityState('visible');

    expect(p.glowPhase()).toBe('idle');
    expect(dataOn()).toBe('0');
    expect(document.querySelector('[data-reticle-cursor]')?.getAttribute('data-on')).toBe('0');
    p.destroy();
  });

  it('clears an ended session glow on visibilitychange when endedFadeMs elapsed in background', () => {
    let clock = 0;
    const p = new Presenter({
      paceMs: 0,
      border: 'session',
      now: () => clock,
      endedFadeMs: 4_000,
      heartbeatMs: 60_000,
    });
    p.mount();
    p.sessionStart();
    p.setState(SessionState.ENDED);

    expect(dataOn()).toBe('1');

    setVisibilityState('hidden');
    clock = 5_000;
    setVisibilityState('visible');

    expect(dataOn()).toBe('0');
    expect(dataBusy()).toBe('0');
    p.destroy();
  });

  it('turns the glow off immediately on idle-end without waiting for endedFadeMs', async () => {
    let clock = 0;
    const p = new Presenter({
      paceMs: 0,
      border: 'session',
      now: () => clock,
      heartbeatMs: 8,
      idleNoticeMs: 20,
      idleEndMs: 100,
      endedFadeMs: 60_000,
    });
    p.mount();
    p.sessionStart();
    p.status('Clicking Save');

    clock = 5_000;
    expect(await until(() => p.state === SessionState.ENDED, 1000)).toBe(true);
    expect(dataOn()).toBe('0');
    expect(dataBusy()).toBe('0');
    expect(p.glowPhase()).toBe('idle');
    p.destroy();
  });

  it('resets glow phase, shimmer, and cursor immediately on sessionEnd', () => {
    const clock = 0;
    const p = new Presenter({
      paceMs: 0,
      border: 'session',
      now: () => clock,
      idleAfterMs: 60_000,
      glowFadeMs: 60_000,
    });
    p.mount();
    p.sessionStart();
    p.status('Clicking Save');

    expect(dataOn()).toBe('1');
    expect(dataBusy()).toBe('1');
    expect(p.glowPhase()).toBe('busy');

    p.sessionEnd();

    expect(dataOn()).toBe('0');
    expect(dataBusy()).toBe('0');
    expect(p.glowPhase()).toBe('idle');
    expect(document.querySelector('[data-reticle-cursor]')?.getAttribute('data-on')).toBe('0');
    p.destroy();
  });

  it('keeps the glow on when returning from a brief background switch during active work', () => {
    let clock = 0;
    const p = new Presenter({
      paceMs: 0,
      border: 'session',
      now: () => clock,
      idleAfterMs: 700,
      glowFadeMs: 250,
      idleEndMs: 300_000,
      heartbeatMs: 60_000,
    });
    p.mount();
    p.sessionStart();
    p.status('Clicking Save');

    setVisibilityState('hidden');
    clock = 100;
    setVisibilityState('visible');

    expect(p.state).toBe(SessionState.ACTIVE);
    expect(p.glowPhase()).toBe('busy');
    expect(dataOn()).toBe('1');
    expect(dataBusy()).toBe('1');
    expect(isShown(glowLabel())).toBe(true);
    p.destroy();
  });

  it('keeps visibilitychange cleanup working after idle-end and session revival', () => {
    let clock = 0;
    const p = new Presenter({
      paceMs: 0,
      border: 'session',
      now: () => clock,
      idleAfterMs: 60_000,
      glowFadeMs: 60_000,
      heartbeatMs: 60_000,
      idleEndMs: 300_000,
      endedFadeMs: 60_000,
    });
    p.mount();
    p.sessionStart();
    p.status('First run');

    setVisibilityState('hidden');
    clock = 400_000;
    setVisibilityState('visible');
    expect(dataOn()).toBe('0');

    // Revive the session and confirm a second background idle still clears the glow.
    clock = 401_000;
    p.sessionStart();
    p.status('Second run');
    expect(dataOn()).toBe('1');

    setVisibilityState('hidden');
    clock = 800_000;
    setVisibilityState('visible');
    expect(dataOn()).toBe('0');
    expect(p.state).toBe(SessionState.ENDED);
    p.destroy();
  });

  it('reconciles mid-fade and post-fade states across visibilitychange in busy mode', () => {
    let clock = 0;
    const p = new Presenter({
      paceMs: 0,
      border: 'busy',
      now: () => clock,
      idleAfterMs: 60_000,
      glowFadeMs: 60_000,
    });
    p.mount();
    p.status('Clicking Save');

    // Return during the fade window: border turns off immediately, phase enters fading.
    setVisibilityState('hidden');
    clock = 70_000;
    setVisibilityState('visible');
    expect(dataOn()).toBe('0');
    expect(p.glowPhase()).toBe('fading');

    // Return after the fade window completes: phase settles to idle.
    setVisibilityState('hidden');
    clock = 150_000;
    setVisibilityState('visible');
    expect(p.glowPhase()).toBe('idle');
    p.destroy();
  });

  it('removes the visibilitychange listener on destroy', () => {
    let clock = 0;
    const p = new Presenter({
      paceMs: 0,
      border: 'session',
      now: () => clock,
      idleEndMs: 300_000,
      heartbeatMs: 60_000,
    });
    p.mount();
    p.sessionStart();
    const glow = document.querySelector('[data-reticle-glow]');
    p.destroy();

    clock = 400_000;
    expect(() => setVisibilityState('visible')).not.toThrow();
    expect(glow?.getAttribute('data-on')).not.toBe('0');
  });
});
