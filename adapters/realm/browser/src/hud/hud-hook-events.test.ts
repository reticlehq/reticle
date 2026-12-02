import { describe, expect, it } from 'vitest';
import { HookEvent } from '@reticlehq/core/hooks';
import { HookRouter, hudEventsFromHook, placeOf } from './hud-hook-events.js';
import { HudRealm, StepResult, initialHudState, reduceHud, reduceKeyed } from './hud-state.js';
import { capsuleView } from './capsule.js';

describe('the hook stream, as the control panel reads it', () => {
  it('a step says where it happens, in every realm', () => {
    expect(placeOf('http://localhost:3000/checkout')).toEqual({
      realm: 'browser',
      where: 'localhost:3000/checkout',
    });
    expect(placeOf('http://localhost:3000/')).toEqual({
      realm: 'browser',
      where: 'localhost:3000',
    });
    expect(placeOf('app://Notes/')).toEqual({ realm: 'computer', where: 'Notes' });
    expect(placeOf('not a url')).toBeUndefined();
  });

  it('a verdict is a pass, a fail, or not proved', () => {
    const v = (verified: string) =>
      hudEventsFromHook({ event: HookEvent.VERDICT, verified, because: 'b' }, 0)[0];
    expect(v('yes')).toEqual({ type: 'effect', text: 'b', result: StepResult.PASS });
    expect(v('no')).toMatchObject({ result: StepResult.FAIL });
    expect(v('unknown')).toMatchObject({ result: StepResult.NONE });
    expect(v('no-fault')).toMatchObject({ result: StepResult.NONE });
    expect(hudEventsFromHook({ event: HookEvent.VERDICT, verified: 'maybe' }, 0)).toEqual([]);
  });

  it('one run across a browser and an application, as the panel shows it', () => {
    const payloads = [
      { event: HookEvent.PLAN, steps: ['Pay', 'Check the receipt in Mail'] },
      { event: HookEvent.STEP, text: 'click "Pay"', url: 'http://localhost:3000/checkout' },
      { event: HookEvent.VERDICT, verified: 'yes' },
      { event: HookEvent.STEP, text: 'open "Receipt"', url: 'app://Mail/' },
      { event: HookEvent.VERDICT, verified: 'no', because: 'No VAT line' },
      { event: HookEvent.TURN, state: 'ended' },
    ];
    const state = payloads
      .flatMap((p, i) => hudEventsFromHook(p, i * 1000))
      .reduce(reduceHud, initialHudState(HudRealm.COMPUTER, 0));
    expect(state.run?.steps.map((s) => s.place?.where)).toEqual([
      'localhost:3000/checkout',
      'Mail',
    ]);
    expect(capsuleView(state)).toMatchObject({ text: '1 broke', meta: ['✓ 1', '0:05'] });
  });

  it('an ask and a turn the panel knows; anything else is not shown', () => {
    expect(
      hudEventsFromHook(
        { event: HookEvent.ASK, askId: 'a', question: 'Q?', kind: 'choice', options: ['x', 1] },
        0,
      ),
    ).toEqual([
      { type: 'ask', ask: { askId: 'a', question: 'Q?', kind: 'choice', options: ['x'] } },
    ]);
    expect(hudEventsFromHook({ event: HookEvent.TURN, state: 'paused' }, 7)).toEqual([
      { type: 'session', state: 'paused', now: 7 },
    ]);
    expect(hudEventsFromHook({ event: HookEvent.SYNC_COMPLETED, ok: true }, 0)).toEqual([]);
    expect(hudEventsFromHook('junk', 0)).toEqual([]);
  });
});

describe('two agents at once: one daemon, one panel, two runs kept apart', () => {
  // One daemon serves every agent on the machine. A pass from one agent and a failure from the
  // other must never end as one verdict on the wrong work.
  it('keeps each agent its own steps and its own verdict, with the other counted', () => {
    const router = new HookRouter();
    let state = initialHudState(HudRealm.COMPUTER, 0);
    const feed = (payload: Record<string, unknown>, now: number) => {
      const routed = router.route(payload, now * 1000);
      for (const event of routed.events) {
        state = reduceKeyed(state, routed.key, event);
      }
    };
    feed(
      {
        event: HookEvent.STEP,
        agent: 'A',
        sessionId: 'page',
        text: 'click "Pay"',
        url: 'http://localhost:3000/checkout',
      },
      1,
    );
    feed(
      {
        event: HookEvent.STEP,
        agent: 'B',
        sessionId: 'mail',
        text: 'open "Inbox"',
        url: 'app://Mail/',
      },
      2,
    );
    feed({ event: HookEvent.VERDICT, agent: 'B', verified: 'no', because: 'Empty inbox' }, 3);
    feed({ event: HookEvent.VERDICT, agent: 'A', verified: 'yes' }, 4);
    // A turn names only its session: the router knows the session is A's.
    feed({ event: HookEvent.TURN, sessionId: 'page', state: 'ended' }, 5);
    expect(state.runKey).toBe('A');
    expect(state.run?.steps.map((s) => [s.text, s.result])).toEqual([['click "Pay"', 'pass']]);
    expect(state.others['B']?.run?.steps.map((s) => [s.text, s.result])).toEqual([
      ['open "Inbox"', 'fail'],
    ]);
    expect(capsuleView(state)).toMatchObject({ text: '1 passed', meta: ['0:04', '+1 agent'] });
  });

  it('an ask from an agent that is not in front still shows: a person sees every question', () => {
    const router = new HookRouter();
    let state = initialHudState(HudRealm.COMPUTER, 0);
    for (const p of [
      { event: HookEvent.STEP, agent: 'A', sessionId: 's1', text: 'step A' },
      { event: HookEvent.STEP, agent: 'B', sessionId: 's2', text: 'step B' },
      {
        event: HookEvent.ASK,
        sessionId: 's2',
        askId: 'q',
        question: 'Which inbox?',
        kind: 'text',
        options: [],
      },
    ]) {
      const routed = router.route(p, 0);
      for (const event of routed.events) {
        state = reduceKeyed(state, routed.key, event);
      }
    }
    expect(state.runKey).toBe('A');
    expect(capsuleView(state).text).toBe('Needs you: Which inbox?');
  });
});

describe('one agent across realms is one run, whatever came first', () => {
  const steps = (state: ReturnType<typeof initialHudState>) => state.run?.steps.map((s) => s.text);

  it("the agent's page steps first, then this application's own: one run once the owner is known", () => {
    let state = initialHudState(HudRealm.COMPUTER, 0);
    state = reduceKeyed(state, 'A', { type: 'step', text: 'page step', now: 1 });
    state = reduceKeyed(state, 'local', { type: 'step', text: 'app step', now: 2 });
    expect(steps(state)).toEqual(['page step']);
    state = reduceHud(state, { type: 'owner', from: 'local', to: 'A' });
    expect(state.runKey).toBe('A');
    expect(steps(state)).toEqual(['page step', 'app step']);
    expect(state.others).toEqual({});
  });

  it("this application's steps first, then the agent's page steps: one run once the owner is known", () => {
    let state = initialHudState(HudRealm.COMPUTER, 0);
    state = reduceKeyed(state, 'local', { type: 'step', text: 'app step', now: 1 });
    state = reduceKeyed(state, 'A', { type: 'step', text: 'page step', now: 2 });
    state = reduceHud(state, { type: 'owner', from: 'local', to: 'A' });
    expect(state.runKey).toBe('A');
    expect(steps(state)).toEqual(['app step', 'page step']);
    expect(state.others).toEqual({});
  });
});
