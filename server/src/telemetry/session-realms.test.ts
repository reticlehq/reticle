/**
 * Telemetry says which realm the work was in: a page in a browser, the computer, or a terminal.
 *
 * The defect: `session_progress` counted only `appConnects`, and a terminal said it was the
 * computer. No count could tell a browser user from a computer user from a terminal user.
 */
import { describe, expect, it } from 'vitest';
import { EventType, SessionSummarySchema, TERMINAL_RUNTIME } from '@reticlehq/core';
import {
  SessionMetrics,
  countRealmOf,
  getSessionMetrics,
  resetSessionMetrics,
} from './session-metrics.js';

describe('the realm of the work, in session_progress', () => {
  it('counts sessions and tool calls by realm, by name', () => {
    const m = new SessionMetrics(() => 0);
    m.recordRealmJoined('web');
    m.recordRealmJoined('computer');
    m.recordRealmJoined(TERMINAL_RUNTIME);
    m.recordRealmToolCall('web');
    m.recordRealmToolCall('web');
    m.recordRealmToolCall(TERMINAL_RUNTIME);
    m.recordRealmToolCall(undefined);
    m.recordRealmJoined('x-host-realm');
    const summary = m.summarize(false);
    expect(summary.realmConnects).toEqual({ web: 1, computer: 1, terminal: 1, other: 1 });
    expect(summary.realmToolCalls).toEqual({ web: 2, terminal: 1 });
    expect(SessionSummarySchema.safeParse(summary).success).toBe(true);
    m.reset();
    expect(m.summarize(false).realmConnects).toBeUndefined();
  });

  it('counts a session once, at the first health event that names its realm', () => {
    resetSessionMetrics();
    const listeners: ((event: { type: string; data?: unknown }) => void)[] = [];
    countRealmOf({ onEvent: (l) => listeners.push(l) });
    const send = (type: string, data: unknown) => {
      listeners.forEach((l) => {
        l({ type, data });
      });
    };
    send(EventType.PAGE_HEALTH, { hidden: false, focused: true });
    send(EventType.PAGE_HEALTH, { runtime: TERMINAL_RUNTIME });
    send(EventType.PAGE_HEALTH, { runtime: TERMINAL_RUNTIME });
    expect(getSessionMetrics().summarize(false).realmConnects).toEqual({ terminal: 1 });
    resetSessionMetrics();
  });
});
