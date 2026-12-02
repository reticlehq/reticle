import { describe, expect, it } from 'vitest';
import {
  DONE_SHOW_MS,
  HudRealm,
  HudSession,
  HudTab,
  StepResult,
  initialHudState,
  reduceHud,
  runCounts,
  showsResult,
  type HudEvent,
  type HudState,
} from './hud-state.js';

const play = (events: HudEvent[], from: HudState = initialHudState(HudRealm.COMPUTER, 0)) =>
  events.reduce(reduceHud, from);

describe("reduceHud: one state for the whole HUD, from the realm's messages", () => {
  it('joining an application starts a run in it', () => {
    const s = play([{ type: 'app', name: 'Notes', now: 10 }]);
    expect(s.app).toBe('Notes');
    expect(s.session).toBe(HudSession.ACTIVE);
    expect(s.run?.startedAt).toBe(10);
  });

  it('a step and what it did land on the same row', () => {
    const s = play([
      { type: 'app', name: 'Notes', now: 0 },
      {
        type: 'step',
        text: 'Turning on "Sync on cellular"',
        why: 'Stays on after a restart',
        now: 5,
      },
      { type: 'effect', text: '1 change', result: StepResult.OK },
    ]);
    expect(s.run?.steps).toEqual([
      {
        text: 'Turning on "Sync on cellular"',
        why: 'Stays on after a restart',
        at: 5,
        result: StepResult.OK,
        evidence: ['1 change'],
      },
    ]);
  });

  it('counts checks, and a failed check carries where to fix it', () => {
    const s = play([
      { type: 'step', text: 'Pay', now: 1 },
      {
        type: 'effect',
        text: 'Receipt has no VAT line',
        result: StepResult.FAIL,
        source: 'src/receipt.tsx:48',
      },
      { type: 'step', text: 'Open checkout', now: 2 },
      { type: 'effect', text: '', result: StepResult.PASS },
    ]);
    expect(runCounts(s.run)).toEqual({ passes: 1, fails: 1, refused: 0, steps: 2 });
    expect(s.run?.steps[0]?.source).toBe('src/receipt.tsx:48');
  });

  it('a passed run shows its result for a while, then not', () => {
    let s = play([
      { type: 'step', text: 'Check', now: 0 },
      { type: 'effect', text: '', result: StepResult.PASS },
      { type: 'session', state: HudSession.ENDED, now: 100 },
    ]);
    expect(showsResult(s)).toBe(true);
    s = reduceHud(s, { type: 'tick', now: 100 + DONE_SHOW_MS });
    expect(showsResult(s)).toBe(false);
  });

  it('a broken run shows until the person opens the panel', () => {
    let s = play([
      { type: 'step', text: 'Pay', now: 0 },
      { type: 'effect', text: '', result: StepResult.FAIL },
      { type: 'session', state: HudSession.ENDED, now: 1 },
      { type: 'tick', now: 999_999 },
    ]);
    expect(showsResult(s)).toBe(true);
    s = reduceHud(s, { type: 'panel', open: true, tab: HudTab.ACTIVITY });
    expect(showsResult(s)).toBe(false);
  });

  it('a session that ends with no step claims no result', () => {
    const s = play([
      { type: 'app', name: 'Notes', now: 0 },
      { type: 'session', state: HudSession.ENDED, now: 1 },
    ]);
    expect(showsResult(s)).toBe(false);
  });

  it('a step after the end starts a new run, with its own counts', () => {
    const s = play([
      { type: 'step', text: 'One', now: 0 },
      { type: 'effect', text: '', result: StepResult.FAIL },
      { type: 'session', state: HudSession.ENDED, now: 1 },
      { type: 'step', text: 'Two', now: 2 },
    ]);
    expect(s.run?.startedAt).toBe(2);
    expect(runCounts(s.run)).toEqual({ passes: 0, fails: 0, refused: 0, steps: 1 });
  });

  it('notes the person sends wait in the outbox until the agent reads them', () => {
    let s = play([{ type: 'note', text: 'Use the EU card' }]);
    expect(s.outbox).toEqual(['Use the EU card']);
    s = reduceHud(s, { type: 'notesRead' });
    expect(s.outbox).toEqual([]);
  });

  it('an ask comes and goes; ending the run drops a takeover', () => {
    let s = play([
      {
        type: 'ask',
        ask: {
          askId: 'a1',
          question: 'Which plan?',
          kind: 'choice',
          options: ['Monthly', 'Yearly'],
        },
      },
      { type: 'takeover', holding: true },
    ]);
    expect(s.ask?.question).toBe('Which plan?');
    s = play(
      [
        { type: 'ask', ask: undefined },
        { type: 'session', state: HudSession.ENDED, now: 1 },
      ],
      s,
    );
    expect(s.ask).toBeUndefined();
    expect(s.takeover).toBe(false);
  });
});
