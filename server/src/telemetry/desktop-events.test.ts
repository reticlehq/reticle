import { describe, expect, it } from 'vitest';
import {
  CountBucket,
  DesktopTaskFrom,
  DesktopTaskResult,
  TelemetryEventKind,
} from '@reticlehq/core/telemetry';
import type { TelemetryExtra } from './telemetry.js';
import { reportDesktopEvent } from './desktop-events.js';

function recorder(): {
  sent: { kind: string; extra: TelemetryExtra | undefined }[];
  emit: (kind: TelemetryEventKind, extra?: TelemetryExtra) => Promise<boolean>;
} {
  const sent: { kind: string; extra: TelemetryExtra | undefined }[] = [];
  return {
    sent,
    emit: (kind, extra) => {
      sent.push({ kind, extra });
      return Promise.resolve(true);
    },
  };
}

/**
 * Reticle Desktop had no telemetry of its own: its tasks reached the engine's events, but nothing
 * said the app was opened, or how each task ended for the person. The app sends its moments to its
 * bundled engine, which sends them like every other event, so every opt-out applies.
 */
describe('Reticle Desktop events', () => {
  it('sends desktop_opened and desktop_task_ended with their enums only', () => {
    const t = recorder();
    expect(
      reportDesktopEvent(
        { event: 'desktop_opened', desktop: { version: '0.1.0', first: true, signedIn: false } },
        t,
      ),
    ).toBe(true);
    expect(
      reportDesktopEvent(
        {
          event: 'desktop_task_ended',
          desktop: {
            from: DesktopTaskFrom.LAUNCHER,
            result: DesktopTaskResult.NOT_PROVED,
            actions: CountBucket.TEN_PLUS,
          },
        },
        t,
      ),
    ).toBe(true);
    expect(t.sent).toEqual([
      {
        kind: TelemetryEventKind.DESKTOP_OPENED,
        extra: { desktop: { version: '0.1.0', first: true, signedIn: false } },
      },
      {
        kind: TelemetryEventKind.DESKTOP_TASK_ENDED,
        extra: { desktop: { from: 'launcher', result: 'not_proved', actions: '10+' } },
      },
    ]);
  });

  // Names, never values: a task's words or a page address must never ride along.
  it('refuses a body with any other kind or any free text, and sends nothing', () => {
    const t = recorder();
    expect(reportDesktopEvent({ event: 'bug_found', desktop: {} }, t)).toBe(false);
    expect(
      reportDesktopEvent({ event: 'desktop_task_ended', desktop: { task: 'pay the bill' } }, t),
    ).toBe(false);
    expect(
      reportDesktopEvent({ event: 'desktop_opened', desktop: { version: 'my laptop' } }, t),
    ).toBe(false);
    expect(reportDesktopEvent('not json', t)).toBe(false);
    expect(t.sent).toEqual([]);
  });

  it('never throws when the send fails', () => {
    const failing = { emit: (): Promise<boolean> => Promise.reject(new Error('offline')) };
    expect(reportDesktopEvent({ event: 'desktop_opened', desktop: {} }, failing)).toBe(true);
  });

  // The person allows or blocks an app or a command in Settings, Permissions. Seen: the screen
  // shipped with no event, so nobody could see if people use it. Names, never values: the app's or
  // the program's name never leaves the Mac, only its kind and whether it can run any code.
  it('sends desktop_access_changed with the kind and two flags, never the name', () => {
    const t = recorder();
    expect(
      reportDesktopEvent(
        {
          event: 'desktop_access_changed',
          desktop: { access: 'command', allowed: true, broad: true },
        },
        t,
      ),
    ).toBe(true);
    expect(t.sent.at(-1)?.kind).toBe(TelemetryEventKind.DESKTOP_ACCESS_CHANGED);
    expect(
      reportDesktopEvent(
        {
          event: 'desktop_access_changed',
          desktop: { access: 'app', allowed: false, name: 'TextEdit' },
        },
        t,
      ),
    ).toBe(false);
  });

  // First use had no events: nobody could see where a new person stops, at sign-in or at a step
  // of the tour. Each step shown or skipped, and each sign-in state, is one event of enums.
  it('sends desktop_tour_step and desktop_signin_changed with their enums only', () => {
    const t = recorder();
    expect(
      reportDesktopEvent(
        { event: 'desktop_tour_step', desktop: { tourStep: 'first_task', tourAction: 'shown' } },
        t,
      ),
    ).toBe(true);
    expect(t.sent.at(-1)?.kind).toBe(TelemetryEventKind.DESKTOP_TOUR_STEP);
    expect(
      reportDesktopEvent(
        { event: 'desktop_signin_changed', desktop: { signIn: 'did_not_finish' } },
        t,
      ),
    ).toBe(true);
    expect(t.sent.at(-1)?.kind).toBe(TelemetryEventKind.DESKTOP_SIGNIN_CHANGED);
    // A step or a state the contract does not name is refused.
    expect(
      reportDesktopEvent(
        { event: 'desktop_tour_step', desktop: { tourStep: 'secret_page', tourAction: 'shown' } },
        t,
      ),
    ).toBe(false);
  });
});
