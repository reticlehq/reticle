import { describe, expect, it } from 'vitest';
import { CapsuleAct, CapsuleMode, CapsuleTone, QUIET_AFTER_MS, capsuleView } from './capsule.js';
import {
  DONE_SHOW_MS,
  HudRealm,
  HudSession,
  StepResult,
  initialHudState,
  reduceHud,
  type HudEvent,
} from './hud-state.js';

const at = (events: HudEvent[], realm: HudRealm = HudRealm.COMPUTER) =>
  capsuleView(events.reduce(reduceHud, initialHudState(realm, 0)));
const acts = (events: HudEvent[]) => at(events).buttons.map((b) => b.act);

const working: HudEvent[] = [
  { type: 'app', name: 'Notes', now: 0 },
  { type: 'plan', steps: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], now: 0 },
  { type: 'step', text: 'Open Settings', now: 1 },
  { type: 'effect', text: '', result: StepResult.PASS },
  { type: 'step', text: 'Turning on "Sync on cellular"', now: 2 },
];

describe('capsuleView: one line, the person first, then the run, then rest', () => {
  it('rests with "Ready" and no controls before any run', () => {
    expect(at([])).toMatchObject({ mode: CapsuleMode.REST, text: 'Ready', buttons: [] });
  });

  it('acting on the computer: the step, the progress, the passes, and the app it is in', () => {
    expect(at(working)).toMatchObject({
      mode: CapsuleMode.ACTING,
      tone: CapsuleTone.AGENT,
      text: 'Turning on "Sync on cellular"',
      meta: ['2/7', '✓ 1'],
      place: 'in Notes',
    });
    expect(acts(working)).toEqual([CapsuleAct.PAUSE, CapsuleAct.END]);
  });

  it('one panel for every realm: a browser step names its page', () => {
    const v = at([
      ...working,
      {
        type: 'step',
        text: 'Clicking "Pay $96"',
        place: { realm: 'browser', where: 'localhost:3000/checkout' },
        now: 3,
      },
    ]);
    expect(v.place).toBe('in localhost:3000/checkout');
  });

  it('a page HUD does not name the app: the person is looking at it', () => {
    expect(at(working, HudRealm.PAGE).place).toBeUndefined();
  });

  it('quiet: says what Reticle sees, and nothing it does not', () => {
    const v = at([...working, { type: 'tick', now: 2 + QUIET_AFTER_MS }]);
    expect(v).toMatchObject({ mode: CapsuleMode.QUIET, text: 'No step from the agent for 30 s' });
  });

  it("an ask comes before the run, in the person's colour, with the action its kind needs", () => {
    const ask = (kind: string): HudEvent => ({
      type: 'ask',
      ask: { askId: 'a', question: 'Which plan?', kind, options: [] },
    });
    expect(at([...working, ask('choice')])).toMatchObject({
      mode: CapsuleMode.ASK,
      tone: CapsuleTone.PERSON,
      text: 'Needs you: Which plan?',
    });
    expect(at([...working, ask('secret')]).buttons[0]?.text).toBe('Show field');
    expect(at([...working, ask('confirm')]).buttons[0]?.text).toBe('Allow or skip');
  });

  it('paused: where it stopped, and Resume in place of Pause', () => {
    const v = at([...working, { type: 'session', state: HudSession.PAUSED, now: 3 }]);
    expect(v).toMatchObject({ mode: CapsuleMode.PAUSED, glyph: '❚❚', text: 'Paused at step 2' });
    expect(v.buttons.map((b) => b.act)).toEqual([CapsuleAct.RESUME, CapsuleAct.END]);
  });

  it('the person holds the controls: Hand back, over an ask', () => {
    const v = at([
      ...working,
      { type: 'ask', ask: { askId: 'a', question: 'Q', kind: 'text', options: [] } },
      { type: 'takeover', holding: true },
    ]);
    expect(v).toMatchObject({ mode: CapsuleMode.TAKEOVER, text: 'You have the controls' });
    expect(v.buttons[0]?.act).toBe(CapsuleAct.HAND_BACK);
  });

  it("Reticle's own agent drives in its own colour, and the stop is its own", () => {
    const v = at([
      { type: 'harness', driving: true, now: 0 },
      { type: 'step', text: 'Signing in', now: 1 },
    ]);
    expect(v).toMatchObject({
      mode: CapsuleMode.HARNESS,
      tone: CapsuleTone.RETICLE,
      text: "Reticle's agent: Signing in",
    });
    expect(v.buttons.map((b) => b.act)).toEqual([CapsuleAct.STOP_HARNESS]);
  });

  it('done: a break first with what passed and the time; a pass; nothing proved is not a pass', () => {
    const end: HudEvent = { type: 'session', state: HudSession.ENDED, now: 108_000 };
    const broke = at([
      { type: 'step', text: 'a', now: 0 },
      { type: 'effect', text: '', result: StepResult.PASS },
      { type: 'step', text: 'b', now: 1 },
      { type: 'effect', text: '', result: StepResult.FAIL },
      end,
    ]);
    expect(broke).toMatchObject({
      mode: CapsuleMode.DONE,
      tone: CapsuleTone.FAIL,
      glyph: '✗',
      text: '1 broke',
      meta: ['✓ 1', '1:48'],
    });
    const passed = at([
      { type: 'step', text: 'a', now: 0 },
      { type: 'effect', text: '', result: StepResult.PASS },
      end,
    ]);
    expect(passed).toMatchObject({ tone: CapsuleTone.PASS, text: '1 passed' });
    const none = at([{ type: 'step', text: 'a', now: 0 }, end]);
    expect(none).toMatchObject({ tone: CapsuleTone.NONE, glyph: '◐', text: 'Nothing proved' });
  });

  // A refused step did not happen. Ending the run on "Nothing proved" hid that from the person.
  it('a run with a refused step ends on it, in the break colour, and waits to be seen', () => {
    const v = at([
      { type: 'step', text: 'Turn on "Sync on cellular"', now: 0 },
      { type: 'effect', text: 'The switch was covered', result: StepResult.REFUSED },
      { type: 'session', state: HudSession.ENDED, now: 1 },
      { type: 'tick', now: 1 + DONE_SHOW_MS * 10 },
    ]);
    expect(v).toMatchObject({
      mode: CapsuleMode.DONE,
      tone: CapsuleTone.FAIL,
      text: '1 step refused',
    });
  });

  it('a passed result goes back to rest after it showed', () => {
    const v = at([
      { type: 'step', text: 'a', now: 0 },
      { type: 'effect', text: '', result: StepResult.PASS },
      { type: 'session', state: HudSession.ENDED, now: 1 },
      { type: 'tick', now: 1 + DONE_SHOW_MS },
    ]);
    expect(v.mode).toBe(CapsuleMode.REST);
  });

  it('REC shows while a recording runs', () => {
    expect(at([...working, { type: 'recording', on: true }]).rec).toBe(true);
  });

  it('cannot reach Reticle comes before everything, with Fix', () => {
    expect(at([...working, { type: 'unreachable', at: ':4400' }])).toMatchObject({
      mode: CapsuleMode.UNREACHABLE,
      text: 'Cannot reach Reticle on :4400',
    });
  });

  it('shows Person detection off on the capsule while sharedDriver is on', () => {
    expect(at([...working, { type: 'sharedDriver', on: true }]).meta).toContain(
      'Person detection off',
    );
    expect(
      at([...working, { type: 'sharedDriver', on: true }, { type: 'sharedDriver', on: false }])
        .meta,
    ).not.toContain('Person detection off');
  });
});
