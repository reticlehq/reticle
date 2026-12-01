import { describe, it, expect } from 'vitest';
import type { WebSocket } from 'ws';
import {
  HumanControlKind,
  RETICLE_PROTOCOL_VERSION,
  MessageKind,
  SessionState,
  type HelloMessage,
} from '@reticlehq/core';
import { Session } from './session.js';
import { buildControlEnvelope } from './control-envelope.js';

const HELLO: HelloMessage = {
  kind: MessageKind.HELLO,
  protocolVersion: RETICLE_PROTOCOL_VERSION,
  sessionId: 'demo',
  url: 'http://localhost/',
  title: 'Demo',
  adapters: [],
  hasCapabilities: false,
};

const fakeSocket = { send: (): void => {} } as unknown as WebSocket;

function makeSession(): Session {
  return new Session(HELLO, fakeSocket, () => 0);
}

describe('buildControlEnvelope: answers and handbacks reach the agent with their structure', () => {
  it('carries an answer beside its guidance, matched by askId', () => {
    const session = makeSession();
    session.applyHumanControl({ kind: HumanControlKind.ANSWER, askId: 'ask-1', value: ['o2'] });
    const envelope = buildControlEnvelope(session);
    expect(envelope?.answers).toEqual([{ askId: 'ask-1', value: ['o2'] }]);
    expect(envelope?.guidance[0]).toContain('ask-1');
  });

  it('pauses on takeover, then resumes on handback with the changes the person made', () => {
    const session = makeSession();
    session.applyHumanControl({ kind: HumanControlKind.TAKEOVER });
    expect(session.getState()).toBe(SessionState.PAUSED);
    buildControlEnvelope(session);
    session.applyHumanControl({
      kind: HumanControlKind.HANDBACK,
      changes: ['Plan: Monthly → Yearly'],
    });
    expect(session.getState()).toBe(SessionState.ACTIVE);
    expect(buildControlEnvelope(session)?.changes).toEqual(['Plan: Monthly → Yearly']);
  });
});

describe('buildControlEnvelope (pure)', () => {
  it('#25 returns undefined for a clean active session', () => {
    const session = makeSession();
    expect(buildControlEnvelope(session)).toBeUndefined();
  });

  it('#26 is defined when paused even if inbox empty', () => {
    const session = makeSession();
    session.applyHumanControl({ kind: HumanControlKind.PAUSE });
    expect(buildControlEnvelope(session)).toEqual({ state: SessionState.PAUSED, guidance: [] });
  });

  it('#27 is defined when active with an inbox message', () => {
    const session = makeSession();
    session.applyHumanControl({ kind: HumanControlKind.MESSAGE, text: 'hi' });
    expect(buildControlEnvelope(session)).toEqual({ state: SessionState.ACTIVE, guidance: ['hi'] });
  });

  it('#28 guidance is the drained inbox text, in order', () => {
    const session = makeSession();
    session.applyHumanControl({ kind: HumanControlKind.MESSAGE, text: 'a' });
    session.applyHumanControl({ kind: HumanControlKind.MESSAGE, text: 'b' });
    expect(buildControlEnvelope(session)?.guidance).toEqual(['a', 'b']);
  });

  it('#29 building the envelope drains the inbox (delivered once)', () => {
    const session = makeSession();
    session.applyHumanControl({ kind: HumanControlKind.MESSAGE, text: 'x' });
    expect(buildControlEnvelope(session)?.guidance).toEqual(['x']);
    expect(buildControlEnvelope(session)).toBeUndefined();
  });

  it('#30 is defined when ended', () => {
    const session = makeSession();
    session.applyHumanControl({ kind: HumanControlKind.END });
    expect(buildControlEnvelope(session)).toEqual({ state: SessionState.ENDED, guidance: [] });
  });
});
