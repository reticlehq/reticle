import { describe, expect, it } from 'vitest';
import { ACT_SEQ_FIELD } from '@reticlehq/core';
import { leanActResult } from './act-view.js';

describe('leanActResult', () => {
  it('drops default-valued effect noise (success and false/null defaults) but keeps the consequence signal', () => {
    const r = leanActResult({
      ok: true,
      action: 'click',
      effect: {
        dispatched: true,
        targetMatched: true,
        visible: true,
        enabled: true,
        focusMoved: 'null->e17',
        domMutatedWithin: 8,
        defaultPrevented: false,
        valueChanged: false,
        occluded: false,
        occludedBy: null,
        scrolledIntoView: false,
      },
    }) as { effect: Record<string, unknown> };
    // A clean, successful action collapses to just its consequence: dispatched/targetMatched/
    // visible/enabled are all at their uninformative success default (true) and drop out.
    expect(r.effect).toEqual({
      focusMoved: 'null->e17',
      domMutatedWithin: 8,
    });
  });

  it('drops focusMoved when null (the no-focus-change default)', () => {
    const r = leanActResult({
      effect: { targetMatched: true, focusMoved: null, domMutatedWithin: 0 },
    }) as { effect: Record<string, unknown> };
    expect(r.effect).toEqual({ domMutatedWithin: 0 });
  });

  it('keeps a success field when it carries signal (the negative case)', () => {
    const r = leanActResult({
      effect: { targetMatched: false, visible: false, enabled: false, domMutatedWithin: 0 },
    }) as { effect: Record<string, unknown> };
    expect(r.effect).toEqual({
      targetMatched: false,
      visible: false,
      enabled: false,
      domMutatedWithin: 0,
    });
  });

  it('keeps a noisy field when it carries signal (true / non-null)', () => {
    const r = leanActResult({
      effect: { occluded: true, occludedBy: 'e9', defaultPrevented: true, valueChanged: true },
    }) as { effect: Record<string, unknown> };
    expect(r.effect).toEqual({
      occluded: true,
      occludedBy: 'e9',
      defaultPrevented: true,
      valueChanged: true,
    });
  });

  // #2815: #2092 added an element's position among its component anchor's matches to the act
  // result. The flow recorder needs it (captureAct reads the raw result); the agent never sends it
  // back, and it cost ~20 tokens on every observe cell of the benchmark.
  it('leaves the recorder-only component position out of the copy the agent reads', () => {
    const raw = {
      ok: true,
      component: 'TodoItem',
      componentNth: 2,
      componentOf: 5,
      role: 'button',
    };
    expect(leanActResult(raw)).toEqual({ ok: true, component: 'TodoItem', role: 'button' });
    expect(raw.componentNth, 'the recorder still reads the raw result').toBe(2);
  });

  // #2818: the act number is for the sequence tool and the engine; the agent never sends it back.
  it('leaves the act number out of the copy the agent reads', () => {
    expect(leanActResult({ ok: true, [ACT_SEQ_FIELD]: 4 })).toEqual({ ok: true });
  });

  it('passes non-objects and effect-less results through unchanged', () => {
    expect(leanActResult(null)).toBeNull();
    expect(leanActResult('x')).toBe('x');
    expect(leanActResult({ ok: true })).toEqual({ ok: true });
  });
});
