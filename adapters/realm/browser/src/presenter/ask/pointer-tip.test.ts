import { afterEach, describe, expect, it } from 'vitest';
import { SessionState } from '@reticlehq/core';
import { PointerTip, TIP_ATTR, TipTone } from './pointer-tip.js';
import { until, wait } from '../presenter.test-helpers.js';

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

  it('leaves when the agent yields or the run ends, so nothing says the agent still works', () => {
    const t = tip();
    t.act('Clicking "Save"');
    t.follow(SessionState.ENDED);
    expect(t.now()).toBeUndefined();
  });

  it('stays while the session is active', () => {
    const t = tip();
    t.act('Clicking "Save"');
    t.follow(SessionState.ACTIVE);
    expect(t.now()?.tone).toBe(TipTone.ACT);
  });

  it('says the agent sent no step once it is quiet past the lost window, and stays', async () => {
    const t = new PointerTip({ WORKING_AFTER_MS: 5, LOST_AFTER_MS: 30 });
    t.mount(pointer);
    t.act('Clicking "Save"');
    expect(await until(() => TipTone.LOST === t.now()?.tone, 2000)).toBe(true);
    expect(t.now()?.text).toMatch(/^No step from the agent for \d+ s$/);
    expect(pointer.textContent).toContain('✗');
    await wait(60);
    expect(t.now()?.tone, 'the run is not ended: the line stays until a step or the end').toBe(
      TipTone.LOST,
    );
  });

  it('a new step ends the lost line', async () => {
    const t = new PointerTip({ WORKING_AFTER_MS: 5, LOST_AFTER_MS: 30 });
    t.mount(pointer);
    t.act('step one');
    await until(() => TipTone.LOST === t.now()?.tone, 2000);
    t.act('step two');
    expect(t.now()).toEqual({ tone: TipTone.ACT, text: 'step two' });
  });

  it('tells assistive technology once, politely', () => {
    tip();
    expect(pointer.querySelector(`[${TIP_ATTR}]`)?.getAttribute('aria-live')).toBe('polite');
  });
});
