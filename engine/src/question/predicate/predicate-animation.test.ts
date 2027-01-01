import { describe, expect, it } from 'vitest';
import {
  asRef,
  EventType,
  ReticleCommand,
  ANIMATION_TARGET_ARG,
  type CommandResult,
  type ReticleEvent,
} from '@reticlehq/core';

import { evaluatePredicate, type PredicateSession } from './predicate.js';

function ev(type: EventType, data: Record<string, unknown>, t = 1, ref?: string): ReticleEvent {
  return { t, type, sessionId: 's', data, ...(ref !== undefined ? { ref } : {}) };
}

const spinner = {
  ref: asRef('e1'),
  role: 'status',
  name: 'Loading',
  states: [],
  visible: true,
};

class AnimationSession implements PredicateSession {
  readonly commandCalls: { name: string; args: Record<string, unknown> }[] = [];

  constructor(
    private readonly events: ReticleEvent[],
    private readonly animationResult: unknown,
  ) {}

  elapsed(): number {
    return 0;
  }

  command(name: string, args: Record<string, unknown> = {}): Promise<CommandResult> {
    this.commandCalls.push({ name, args });
    if (ReticleCommand.ANIMATIONS === name) {
      return Promise.resolve({
        kind: 'command_result',
        id: 'animations',
        ok: true,
        result: this.animationResult,
      });
    }
    return Promise.resolve({ kind: 'command_result', id: 'x', ok: true, result: {} });
  }

  eventsSince(cursor = 0): ReticleEvent[] {
    return this.events.filter((event) => event.t >= cursor);
  }

  onEvent(): () => void {
    return () => undefined;
  }
}

describe('animation predicate', () => {
  it('matches a selector target against the event ref it resolves to', async () => {
    const session = new AnimationSession([ev(EventType.ANIM_START, { name: 'spin' }, 10, 'e1')], {
      animations: [],
      target: { target: '.spinner', matched: true, refs: ['e1'] },
    });

    const result = await evaluatePredicate(session, {
      kind: 'animation',
      name: 'spin',
      target: '.spinner',
    });

    expect(result.pass).toBe(true);
    expect(session.commandCalls).toContainEqual({
      name: ReticleCommand.ANIMATIONS,
      args: { [ANIMATION_TARGET_ARG]: '.spinner' },
    });
  });

  it('ignores Reticle-owned animation events when no name is requested', async () => {
    const session = new AnimationSession([ev(EventType.ANIM_START, { name: 'reticle:busy' })], {
      animations: [],
    });

    const result = await evaluatePredicate(session, { kind: 'animation' });

    expect(result.pass).toBe(false);
  });

  it('matches an already-running animation when the start event is not in the window', async () => {
    const session = new AnimationSession([], {
      animations: [{ name: 'spin', playState: 'running', target: spinner, targetMatches: true }],
      target: { target: '.spinner', matched: true, refs: ['e1'] },
    });

    const result = await evaluatePredicate(session, {
      kind: 'animation',
      name: 'spin',
      target: '.spinner',
    });

    expect(result.pass).toBe(true);
    expect(result.evidence).toMatchObject({ playState: 'running' });
  });

  it('ignores Reticle-owned live animations when no name is requested', async () => {
    const session = new AnimationSession([], {
      animations: [{ name: '__reticle-panel', playState: 'running', target: spinner }],
    });

    const result = await evaluatePredicate(session, { kind: 'animation' });

    expect(result.pass).toBe(false);
  });

  it('matches a completed animation from a finished live animation when no end event arrived', async () => {
    const session = new AnimationSession([], {
      animations: [{ name: 'fade-out', playState: 'finished', target: spinner }],
    });

    const result = await evaluatePredicate(session, {
      kind: 'animation',
      name: 'fade-out',
      completed: true,
    });

    expect(result.pass).toBe(true);
    expect(result.evidence).toMatchObject({ playState: 'finished' });
  });

  it('does not satisfy a since-bounded completed predicate from current live animation state', async () => {
    const session = new AnimationSession([], {
      animations: [{ name: 'fade-out', playState: 'finished', target: spinner }],
    });

    const result = await evaluatePredicate(session, {
      kind: 'animation',
      name: 'fade-out',
      completed: true,
      since: 5,
    });

    expect(result.pass).toBe(false);
    expect(session.commandCalls).toHaveLength(0);
  });

  it('does not satisfy a caller-bounded predicate from current live animation state', async () => {
    const session = new AnimationSession([], {
      animations: [{ name: 'spin', playState: 'running', target: spinner }],
    });

    const result = await evaluatePredicate(session, { kind: 'animation', name: 'spin' }, 10);

    expect(result.pass).toBe(false);
    expect(session.commandCalls).toHaveLength(0);
  });

  it('names the animations seen on a miss instead of reporting an empty window', async () => {
    const session = new AnimationSession([], {
      animations: [{ name: 'pulse', playState: 'running', target: spinner }],
    });

    const result = await evaluatePredicate(session, { kind: 'animation', name: 'fade' });

    expect(result.pass).toBe(false);
    expect(result.observed).toContain('pulse');
    expect(result.observed).toContain('Loading');
  });

  it('refuses a selector target that resolves to no element', async () => {
    const session = new AnimationSession([], {
      animations: [{ name: 'spin', playState: 'running', target: spinner, targetMatches: false }],
      target: { target: '.missing', matched: false, refs: [] },
    });

    const result = await evaluatePredicate(session, {
      kind: 'animation',
      name: 'spin',
      target: '.missing',
    });

    expect(result.pass).toBe(false);
    expect(result.failureReason).toContain('target ".missing" matched no element');
    expect(result.assertion).toBe('animation.target');
  });
  // #2484: a fade that a script runs (a requestAnimationFrame loop writes style.opacity) sends no
  // animation event, and the page reports no live animation when it ends. The check answered `no`
  // about a fade that ran. Reticle cannot see such a fade, so it must not say that it did not run.
  describe('a fade that a script runs', () => {
    const fadeStep = (opacity: string, ref = 'e1', t = 10) =>
      ev(EventType.DOM_ATTR, { attr: 'style', value: `opacity: ${opacity};` }, t, ref);

    it('is unknown, not no, when the inline style of the target moved in the window', async () => {
      const session = new AnimationSession([fadeStep('0.4'), fadeStep('1', 'e1', 20)], {
        animations: [],
        target: { target: '.panel', matched: true, refs: ['e1'] },
      });

      const result = await evaluatePredicate(session, { kind: 'animation', target: '.panel' });

      expect(result.pass).toBe(false);
      expect(result.inconclusive).toMatch(/script/);
    });

    it('is unknown with no target named, when any inline opacity or transform moved', async () => {
      const session = new AnimationSession([fadeStep('0.4', 'e7')], { animations: [] });

      const result = await evaluatePredicate(session, { kind: 'animation' });

      expect(result.inconclusive).toMatch(/script/);
    });

    it('stays no when only the style of another element moved', async () => {
      const session = new AnimationSession([fadeStep('0.4', 'e9')], {
        animations: [],
        target: { target: '.panel', matched: true, refs: ['e1'] },
      });

      const result = await evaluatePredicate(session, { kind: 'animation', target: '.panel' });

      expect(result.pass).toBe(false);
      expect(result.inconclusive).toBeUndefined();
    });

    it('stays no when a style change touches no opacity or transform', async () => {
      const colour = ev(EventType.DOM_ATTR, { attr: 'style', value: 'color: red;' }, 10, 'e1');
      const session = new AnimationSession([colour], {
        animations: [],
        target: { target: '.panel', matched: true, refs: ['e1'] },
      });

      const result = await evaluatePredicate(session, { kind: 'animation', target: '.panel' });

      expect(result.inconclusive).toBeUndefined();
    });

    it('stays no on a page where nothing moved', async () => {
      const session = new AnimationSession([], { animations: [] });

      const result = await evaluatePredicate(session, { kind: 'animation' });

      expect(result.pass).toBe(false);
      expect(result.inconclusive).toBeUndefined();
    });
  });
});
