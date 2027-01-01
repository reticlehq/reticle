import { afterEach, describe, expect, it } from 'vitest';
import { NARRATION_ELSEWHERE, NARRATION_HERE, PresenterTone, SessionState } from '@reticlehq/core';
import { PointerTip, SPOT_ATTR, TIP_ATTR, TipTone } from './pointer-tip.js';
import { SpotlightSlot, type PushedSpotlight } from './spotlight.js';
import { until } from '../presenter.test-helpers.js';

const pointer = document.createElement('div');
document.body.append(pointer);

afterEach(() => {
  pointer.replaceChildren();
});

function tip(): PointerTip {
  const t = new PointerTip();
  t.mount(pointer);
  return t;
}

describe('PointerTip: one line next to the pointer, the newest thing only', () => {
  it('lives inside the pointer, so it moves with it', () => {
    tip();
    expect(pointer.querySelector(`[${TIP_ATTR}]`)).not.toBeNull();
  });

  it('is hidden until an action starts', () => {
    expect(tip().now()).toBeUndefined();
  });

  it('names the step while it runs', () => {
    const t = tip();
    t.act('Clicking "Save"');
    expect(t.now()).toEqual({ tone: TipTone.ACT, text: 'Clicking "Save"' });
  });

  it('shows how the step ended with its glyph, on the same words', () => {
    const t = tip();
    t.act('Clicking "Save"');
    t.result(false);
    expect(t.now()).toEqual({ tone: TipTone.FAIL, text: 'Clicking "Save"' });
    expect(pointer.textContent).toContain('✗');
  });

  it('never says Done or Thinking for a step that only answered', () => {
    const t = tip();
    t.act('Clicking "Pay"');
    t.result(true);
    expect(pointer.textContent).not.toMatch(/Done|Thinking/);
  });

  it('leaves when the run ends', () => {
    const t = tip();
    t.act('Clicking "Save"');
    t.clear();
    expect(t.now()).toBeUndefined();
  });

  it("shows the agent's reason under the step it was given for", () => {
    const t = tip();
    t.heard('why', 'Your request ends at payment');
    t.act('Clicking "Pay"');
    expect(pointer.textContent).toContain('Your request ends at payment');
  });

  it('does not carry a reason over to the next step', () => {
    const t = tip();
    t.heard('why', 'first reason');
    t.act('step one');
    t.act('step two');
    expect(pointer.textContent).not.toContain('first reason');
  });

  it('ignores a plain note: only a why is a reason', () => {
    const t = tip();
    t.heard('info', 'just a note');
    t.act('Clicking "Save"');
    expect(pointer.textContent).not.toContain('just a note');
  });

  it('leaves when the agent yields, so nothing says the agent still works', () => {
    const t = tip();
    t.act('Clicking "Save"');
    t.follow(SessionState.ENDED, PresenterTone.ASK);
    expect(t.now()).toBeUndefined();
  });

  it('says the run ended when the agent ends it, then leaves', async () => {
    const t = new PointerTip({ DONE_MS: 20 });
    t.mount(pointer);
    t.act('Clicking "Save"');
    t.follow(SessionState.ENDED);
    expect(t.now()).toEqual({ tone: TipTone.DONE, text: 'Run ended' });
    expect(pointer.textContent).toContain('◉');
    expect(await until(() => t.now() === undefined, 2000)).toBe(true);
  });

  it('a yield or an automatic end is not "Run ended": the tip leaves at once', () => {
    const t = tip();
    t.act('Clicking "Save"');
    t.follow(SessionState.ENDED, PresenterTone.WAITING);
    expect(t.now()).toBeUndefined();
  });

  it('a pause says the agent waits, and stays', () => {
    const t = tip();
    t.act('Clicking "Save"');
    t.follow(SessionState.PAUSED);
    expect(t.now()).toEqual({ tone: TipTone.PAUSED, text: 'Paused. The agent waits.' });
    expect(pointer.textContent).toContain('❚❚');
  });

  it('a resume after a pause says the agent works again', () => {
    const t = tip();
    t.act('Clicking "Save"');
    t.follow(SessionState.PAUSED);
    t.follow(SessionState.ACTIVE);
    expect(t.now()?.tone).toBe(TipTone.WORK);
  });

  it('says nothing about an end or a pause when no run was on screen', () => {
    const t = tip();
    t.follow(SessionState.ENDED);
    expect(t.now()).toBeUndefined();
    t.follow(SessionState.PAUSED);
    expect(t.now()).toBeUndefined();
  });

  it('stays while the session is active', () => {
    const t = tip();
    t.act('Clicking "Save"');
    t.follow(SessionState.ACTIVE);
    expect(t.now()?.tone).toBe(TipTone.ACT);
  });

  it('while the agent thinks, says it works, and from a minute on says for how long', async () => {
    let clock = 0;
    const t = new PointerTip(
      { WORKING_AFTER_MS: 5, SHOW_TIME_AFTER_MS: 60_000, WAITING_FADE_MS: 90_000, TICK_MS: 5 },
      () => clock,
    );
    t.mount(pointer);
    t.act('Clicking "Save"');
    expect(await until(() => TipTone.WORK === t.now()?.tone, 2000)).toBe(true);
    expect(t.now()?.text).toBe('Agent working');
    clock = 80_000;
    expect(await until(() => 'Agent working · 1m 20s' === t.now()?.text, 2000)).toBe(true);
  });

  it('leaves once the agent has been quiet for the waiting window', async () => {
    let clock = 0;
    const t = new PointerTip(
      { WORKING_AFTER_MS: 5, SHOW_TIME_AFTER_MS: 60_000, WAITING_FADE_MS: 90_000, TICK_MS: 5 },
      () => clock,
    );
    t.mount(pointer);
    t.act('Clicking "Save"');
    await until(() => TipTone.WORK === t.now()?.tone, 2000);
    clock = 90_000;
    expect(await until(() => t.now() === undefined, 2000)).toBe(true);
  });

  it('a new step ends the working line', async () => {
    const t = new PointerTip({ WORKING_AFTER_MS: 5, TICK_MS: 5 });
    t.mount(pointer);
    t.act('step one');
    await until(() => TipTone.WORK === t.now()?.tone, 2000);
    t.act('step two');
    expect(t.now()).toEqual({ tone: TipTone.ACT, text: 'step two' });
  });

  it('says the agent stopped answering when no agent has been connected for the lost window', async () => {
    const t = new PointerTip({ WORKING_AFTER_MS: 5, TICK_MS: 5, LOST_AFTER_MS: 30 });
    t.mount(pointer);
    t.agents(1);
    t.act('Clicking "Save"');
    t.agents(0);
    expect(await until(() => TipTone.LOST === t.now()?.tone, 2000)).toBe(true);
    expect(t.now()?.text).toMatch(/^Agent stopped answering · \d+ s$/);
    expect(pointer.textContent).toContain('✗');
  });

  it('a connected agent is never lost, however long it thinks', async () => {
    const t = new PointerTip({ WORKING_AFTER_MS: 5, TICK_MS: 5, LOST_AFTER_MS: 30 });
    t.mount(pointer);
    t.act('Clicking "Save"');
    t.agents(1);
    await new Promise((r) => setTimeout(r, 80));
    expect(t.now()?.tone).toBe(TipTone.WORK);
  });

  it('an agent that comes back is working again, and a new step clears the lost line', async () => {
    const t = new PointerTip({ WORKING_AFTER_MS: 5, TICK_MS: 5, LOST_AFTER_MS: 30 });
    t.mount(pointer);
    t.agents(1);
    t.act('step one');
    t.agents(0);
    await until(() => TipTone.LOST === t.now()?.tone, 2000);
    t.agents(1);
    expect(t.now()?.tone).toBe(TipTone.WORK);
    t.agents(0);
    t.act('step two');
    await new Promise((r) => setTimeout(r, 80));
    expect(t.now()?.tone).not.toBe(TipTone.LOST);
  });

  it('never calls a run lost when no agent was ever connected (a CLI replay, the Harness)', async () => {
    const t = new PointerTip({ WORKING_AFTER_MS: 5, TICK_MS: 5, LOST_AFTER_MS: 30 });
    t.mount(pointer);
    t.agents(0);
    t.act('Clicking "Save"');
    t.agents(0);
    await new Promise((r) => setTimeout(r, 80));
    expect(t.now()?.tone).toBe(TipTone.WORK);
  });

  it('an agent connected before the run started, then gone, is lost', async () => {
    const t = new PointerTip({ WORKING_AFTER_MS: 5, TICK_MS: 5, LOST_AFTER_MS: 30 });
    t.mount(pointer);
    t.agents(1);
    t.act('first run');
    t.clear();
    t.act('second run');
    t.agents(0);
    expect(await until(() => TipTone.LOST === t.now()?.tone, 2000)).toBe(true);
  });

  it('says nothing about a lost agent when no run is on screen', async () => {
    const t = new PointerTip({ LOST_AFTER_MS: 30 });
    t.mount(pointer);
    t.agents(0);
    await new Promise((r) => setTimeout(r, 80));
    expect(t.now()).toBeUndefined();
  });

  it('tells assistive technology once, politely', () => {
    tip();
    expect(pointer.querySelector(`[${TIP_ATTR}]`)?.getAttribute('aria-live')).toBe('polite');
  });
});

describe('PointerTip: Spotlight, one line under the tip when Reticle may speak', () => {
  const memory = (): { get(k: string): string | null; set(k: string, v: string): void } => {
    const m = new Map<string, string>();
    return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v) };
  };
  const shown = (): HTMLElement | null => pointer.querySelector(`[${SPOT_ATTR}]:not(:empty)`);

  function spotTip(blocked = (): boolean => false, pushed: PushedSpotlight[] = []) {
    let at = 0;
    const t = new PointerTip({ WORKING_AFTER_MS: 5, TICK_MS: 5 }, () => at);
    t.mount(pointer);
    const slot = new SpotlightSlot({ store: memory(), now: () => Date.UTC(2026, 11, 2, 10) });
    slot.setSources({ days: [{ date: '2026-12-02', counts: { failed: 3 } }], pushed });
    t.spotlight(blocked, slot, () => true);
    return { t, advance: (ms: number) => void (at += ms) };
  }

  it('says its own line only after the agent has worked 8 s, and × closes it', async () => {
    const { t, advance } = spotTip();
    t.act('Clicking "Save"');
    expect(shown()).toBeNull();
    advance(9000);
    await until(() => null !== shown());
    expect(shown()?.textContent).toContain(
      '3 failed checks this month, each one seen by your agent',
    );
    shown()?.querySelector('button')?.click();
    expect(shown()).toBeNull();
  });

  it('an own line leaves when the next step starts', async () => {
    const { t, advance } = spotTip();
    t.act('Clicking "Save"');
    advance(9000);
    await until(() => null !== shown());
    t.act('Clicking "Pay"');
    expect(shown()).toBeNull();
  });

  it('never shows over an ask card or the takeover card', async () => {
    const { t, advance } = spotTip(() => true);
    t.act('Clicking "Save"');
    advance(9000);
    await new Promise((r) => setTimeout(r, 30));
    expect(shown()).toBeNull();
  });

  it('a sponsored line is labelled Sponsored and opens in a new tab', () => {
    const ad = {
      kind: 'sponsored',
      id: 'ad-1',
      text: 'Ship faster with Acme CI',
      url: 'https://acme.test',
    };
    const { t } = spotTip(() => false, [ad]);
    t.act('Clicking "Save"');
    expect(shown()?.textContent).toContain('Sponsored');
    const link = shown()?.querySelector('a');
    expect(link?.target).toBe('_blank');
    expect(link?.rel).toContain('noopener');
  });

  it('a sponsored line stays hidden while sponsored lines are off', () => {
    const ad = { kind: 'sponsored', id: 'ad-2', text: 'Ship faster with Acme CI' };
    let at = 0;
    const t = new PointerTip({ WORKING_AFTER_MS: 5, TICK_MS: 5 }, () => at);
    t.mount(pointer);
    const slot = new SpotlightSlot({ store: memory(), now: () => Date.UTC(2026, 11, 2, 10) });
    slot.setSources({ days: [], pushed: [ad] });
    t.spotlight(() => false, slot);
    t.act('Clicking "Save"');
    at += 1;
    expect(shown()).toBeNull();
  });

  it('says "Saved as flow X" when the flows push brings a flow saved in this run', async () => {
    const { t, advance } = spotTip();
    t.flowsFrom([{ name: 'login' }]); // what the page found
    t.flowsFrom([{ name: 'login' }, { name: 'checkout', start: 'pay' }, 'not a flow']);
    t.act('Clicking "Save"');
    advance(9000);
    await until(() => null !== shown());
    expect(shown()?.textContent).toContain('Saved as flow checkout');
  });
});

describe('PointerTip: where the agent works', () => {
  it("remembers that the agent drives Reticle's own browser until it comes back", () => {
    const t = tip();
    expect(t.elsewhere()).toBe(false);
    t.heard(NARRATION_ELSEWHERE, 'An agent is driving a separate leased context');
    expect(t.elsewhere()).toBe(true);
    t.heard(NARRATION_HERE, 'this tab is live again');
    expect(t.elsewhere()).toBe(false);
  });
});
