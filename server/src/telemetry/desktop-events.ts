/**
 * Reticle Desktop's own events: `desktop_opened`, `desktop_task_ended` and `desktop_access_changed`. The app POSTs them to the
 * engine it bundles (`DESKTOP_EVENT_PATH`), and the engine sends them like every other event, so
 * every opt-out applies and the app never talks to the telemetry service itself.
 *
 * The body is validated against core's strict schema: enums, a version and two flags. Anything else
 * (another kind, a task's words, a field core does not know) is refused and nothing is sent.
 */
import { DesktopEventRequestSchema } from '@reticlehq/core/telemetry';
import { getTelemetry, type Telemetry } from './telemetry.js';

/** Send one desktop event. False: the body was not one, and nothing was sent. Never throws. */
export function reportDesktopEvent(
  body: unknown,
  telemetry: Pick<Telemetry, 'emit'> = getTelemetry(),
): boolean {
  const parsed = DesktopEventRequestSchema.safeParse(body);
  if (!parsed.success) {
    return false;
  }
  try {
    telemetry.emit(parsed.data.event, { desktop: parsed.data.desktop }).catch(() => {
      /* a metric may never change behaviour */
    });
  } catch {
    /* a metric may never change behaviour */
  }
  return true;
}
