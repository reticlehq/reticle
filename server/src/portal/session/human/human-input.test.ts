import { describe, expect, it } from 'vitest';
import { HumanControlKind, SessionState } from '@reticlehq/core';
import { PAUSE_HINT } from '../control-envelope.js';
import { inboxEntryFor } from './human-input.js';
import { LiveControl } from './live-control.js';

describe('inboxEntryFor: what the agent is told when a person acts', () => {
  it('keeps a typed message as it always was', () => {
    expect(inboxEntryFor({ kind: HumanControlKind.MESSAGE, text: 'use the yearly plan' })).toEqual({
      text: 'use the yearly plan',
    });
  });

  it('turns an answer into guidance AND a structured answer the agent can match by askId', () => {
    const entry = inboxEntryFor({ kind: HumanControlKind.ANSWER, askId: 'ask-7', value: ['o2'] });
    expect(entry?.answer).toEqual({ askId: 'ask-7', value: ['o2'] });
    expect(entry?.text).toContain('ask-7');
  });

  it('says a skipped ask was skipped, so the agent goes on without an answer', () => {
    const entry = inboxEntryFor({ kind: HumanControlKind.ANSWER, askId: 'ask-7', skipped: true });
    expect(entry?.answer).toEqual({ askId: 'ask-7', skipped: true });
    expect(entry?.text).toMatch(/skipped/i);
  });

  it('drops an answer with no askId: the agent could not tell which question it answers', () => {
    expect(inboxEntryFor({ kind: HumanControlKind.ANSWER, value: 'yes' })).toBeUndefined();
  });

  it('says a secret was filled without ever carrying its value', () => {
    const entry = inboxEntryFor({ kind: HumanControlKind.ANSWER, askId: 'ask-9', text: 'filled' });
    expect(entry?.answer).toEqual({ askId: 'ask-9' });
    expect(entry?.text).toMatch(/filled the field/);
  });

  it('tells the agent the person took over, so it waits instead of driving through them', () => {
    const text = inboxEntryFor({ kind: HumanControlKind.TAKEOVER })?.text;
    expect(text).toMatch(/took over/i);
    expect(text).toContain('sharedDriver');
    expect(PAUSE_HINT).toContain('resume');
    expect(PAUSE_HINT).toContain('sharedDriver');
  });

  it('hands back with the list of changes, so the agent goes on from the new state', () => {
    const entry = inboxEntryFor({
      kind: HumanControlKind.HANDBACK,
      changes: ['Plan: Monthly → Yearly'],
    });
    expect(entry?.changes).toEqual(['Plan: Monthly → Yearly']);
    expect(entry?.text).toContain('Plan: Monthly → Yearly');
  });

  it('reads a reserved voice message as a message until voice ships', () => {
    expect(
      inboxEntryFor({ kind: HumanControlKind.VOICE_MESSAGE, text: 'pause after this' }),
    ).toEqual({
      text: 'pause after this',
    });
  });

  it('adds nothing to the inbox for controls that only move state', () => {
    expect(inboxEntryFor({ kind: HumanControlKind.PAUSE })).toBeUndefined();
  });
});

describe('LiveControl: takeover and handback move the session like pause and resume', () => {
  it('pauses on takeover and resumes on handback', () => {
    const live = new LiveControl();
    expect(live.nextStateFor({ kind: HumanControlKind.TAKEOVER })).toBe(SessionState.PAUSED);
    live.setState(SessionState.PAUSED);
    expect(live.nextStateFor({ kind: HumanControlKind.HANDBACK })).toBe(SessionState.ACTIVE);
  });

  it('keeps a structured answer on the inbox entry it delivers', () => {
    const live = new LiveControl();
    live.push('Answer to ask-1: o1', 10, { answer: { askId: 'ask-1', value: ['o1'] } });
    expect(live.drain()[0]?.answer).toEqual({ askId: 'ask-1', value: ['o1'] });
  });
});
