import { z } from 'zod';
import { ReticleTool, TelemetryEventKind, type RecordingCompleted } from '@reticlehq/core';
import { getTelemetry } from './telemetry.js';

/**
 * `recording_completed`: read off the answer of a lease release or a session end at the tool
 * chokepoint, never sent from the recorder (contract rule 1). Counts only. The answer also holds
 * the folder, which names the person and the project, so this reads the counts and nothing else.
 */
const ReleasedRecordingSchema = z.object({
  frames: z.number(),
  chapters: z.number().optional(),
  video: z.string().optional(),
  dropped: z.object({ overCap: z.number(), unconfirmed: z.number(), throttled: z.number() }),
  redacted: z.object({ fields: z.number(), shown: z.number(), rules: z.number() }),
});

/**
 * The calls that stop a recording: releasing the lease, and ending its session. An agent reaches
 * them through the merged tools (`reticle_lease { action: "release" }`), and that merged name is the
 * one the chokepoint sees, so both spellings are here. The answer's shape still decides: only a
 * stopped recording carries frames and drop counts (an acquire's `recording` has neither).
 */
const STOPS_A_RECORDING: ReadonlySet<string> = new Set([
  ReticleTool.LEASE,
  ReticleTool.LEASE_RELEASE,
  ReticleTool.SESSION,
  ReticleTool.END_SESSION,
]);

/** The event block for a call that stopped a recording, or undefined for anything else. */
export function recordingCompletedOf(
  toolName: string,
  result: Record<string, unknown>,
): RecordingCompleted | undefined {
  if (!STOPS_A_RECORDING.has(toolName)) {
    return undefined;
  }
  const parsed = ReleasedRecordingSchema.safeParse(result['recording']);
  if (!parsed.success) {
    return undefined;
  }
  const r = parsed.data;
  return {
    frames: r.frames,
    droppedOverCap: r.dropped.overCap,
    droppedUnconfirmed: r.dropped.unconfirmed,
    droppedThrottled: r.dropped.throttled,
    blurredFields: r.redacted.fields,
    blurredShown: r.redacted.shown,
    blurredByRules: r.redacted.rules,
    chapters: r.chapters ?? 0,
    video: r.video !== undefined,
  };
}

/** Send `recording_completed` when this tool call released a recorded lease. */
export function reportRecordingCompleted(toolName: string, result: Record<string, unknown>): void {
  const recording = recordingCompletedOf(toolName, result);
  if (recording !== undefined) {
    void getTelemetry().emit(TelemetryEventKind.RECORDING_COMPLETED, { recording });
  }
}
