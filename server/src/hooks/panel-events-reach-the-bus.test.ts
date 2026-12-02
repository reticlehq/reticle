/**
 * Found in review: emitHook drops a payload that is not the contract, and says so only once in the
 * log. An emitter that drifted from the contract therefore sent the panel nothing, with no test red.
 * Each event the control panel shows must reach the bus from its real emitter.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HookEvent, type HookPayload } from '@reticlehq/core/hooks';
import { onHook, resetHooks } from './hook-bus.js';
import {
  emitAskHook,
  emitPlanHook,
  emitStepHook,
  emitTurnHook,
  emitVerdictHook,
} from './hook-emit.js';

afterEach(() => resetHooks());

describe('every event the panel shows reaches the bus', () => {
  it('step, ask, plan, turn and verdict each arrive once', () => {
    const seen: HookPayload['event'][] = [];
    onHook(undefined, (p) => seen.push(p.event));
    emitStepHook(
      'reticle_act',
      { action: 'click', ref: 'e4' },
      { id: 's1', url: 'http://x/' },
      'a1',
    );
    emitAskHook({ askId: 'ask-1', question: 'Which plan?', kind: 'choice', options: ['A'] }, 's1');
    emitPlanHook(['Open', 'Pay'], 's1');
    emitTurnHook('ended', 'done', 's1');
    emitVerdictHook('reticle_assert', {}, 'yes', 's1');
    expect(seen).toEqual([
      HookEvent.STEP,
      HookEvent.ASK,
      HookEvent.PLAN,
      HookEvent.TURN,
      HookEvent.VERDICT,
    ]);
  });
});
