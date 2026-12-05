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
});
