import { describe, expect, it } from 'vitest';
import { LivenessStep, livenessStep, type LivenessInput } from './presenter-liveness.js';

const at = (over: Partial<LivenessInput> = {}): LivenessInput => ({
  ended: false,
  idleMs: 8000,
  idleEndMs: 60_000,
  idleNoticeMs: 5000,
  acted: true,
  harnessDriving: false,
  harnessActedLast: false,
  ...over,
});

describe('livenessStep: what the heartbeat says after a quiet spell', () => {
  it('between actions of a live agent: planning', () => {
    expect(livenessStep(at())).toBe(LivenessStep.PLANNING);
  });

  it('a brief think keeps the action on screen', () => {
    expect(livenessStep(at({ idleMs: 1000 }))).toBe(LivenessStep.NONE);
  });

  it('past the idle-end window the session ends', () => {
    expect(livenessStep(at({ idleMs: 60_000 }))).toBe(LivenessStep.END);
  });

  it('never invents an agent: no action yet means no "planning"', () => {
    expect(livenessStep(at({ acted: false }))).toBe(LivenessStep.NONE);
  });

  it('the Harness driving is not an agent planning; the Harness done is Ready', () => {
    expect(livenessStep(at({ harnessDriving: true }))).toBe(LivenessStep.NONE);
    expect(livenessStep(at({ harnessActedLast: true }))).toBe(LivenessStep.READY);
  });

  it('an ended session keeps its summary', () => {
    expect(livenessStep(at({ ended: true, idleMs: 120_000 }))).toBe(LivenessStep.NONE);
  });
});
