import * as z from 'zod';
import { Verified } from '@/verdict/verified-constants.js';

/** A chapter's claim or source is cut to this length. */
export const CHAPTER_TEXT_MAX = 300;

/**
 * The `manifest.json` of a recording (`reticle_lease { record: true }`): the frames, the agent's
 * steps as chapters, and what was hidden or left out. One schema for the daemon that writes it and
 * for any reader (the platform's proof player, an export), so neither can drift from the other.
 *
 * `dropped` is required: a recording that left frames out must say so (rule 11). A frame's `file`
 * is a bare frame name, never a path, so a manifest cannot point a reader outside its folder.
 */
export const RECORDING_MANIFEST_VERSION = 1;

/** What the page blurred, per layer (`screen_redact`): typed secrets, shown data, admin rules. */
export const RedactCountsSchema = z.object({
  fields: z.number().int().min(0),
  shown: z.number().int().min(0),
  rules: z.number().int().min(0),
});
export type RedactCounts = z.infer<typeof RedactCountsSchema>;

/** One step of the agent: when it started (epoch ms), the tool, and the action name when it has one. */
export const RecordingChapterSchema = z.object({
  at: z.number(),
  tool: z.string().min(1).max(64),
  action: z.string().min(1).max(24).optional(),
  /**
   * The verdict of this step, when it was a check: how it came out, what was claimed, and the
   * `file:line` it pointed at. A proof viewer jumps to the step that proved or broke something.
   */
  verified: z.nativeEnum(Verified).optional(),
  claim: z.string().min(1).max(CHAPTER_TEXT_MAX).optional(),
  source: z.string().min(1).max(CHAPTER_TEXT_MAX).optional(),
});
export type RecordingChapter = z.infer<typeof RecordingChapterSchema>;

export const RecordingManifestSchema = z.object({
  version: z.literal(RECORDING_MANIFEST_VERSION),
  startedAt: z.number(),
  endedAt: z.number(),
  frames: z.array(z.object({ file: z.string().regex(/^frame-\d{6}\.jpg$/), at: z.number() })),
  /** Frames not kept: past the cap, from a page that had not confirmed its blur, or throttled. */
  dropped: z.object({
    overCap: z.number().int().min(0),
    unconfirmed: z.number().int().min(0),
    throttled: z.number().int().min(0),
  }),
  redacted: RedactCountsSchema,
  chapters: z.array(RecordingChapterSchema),
  /** `recording.mp4` beside the frames, when ffmpeg made one. A bare name, never a path. */
  video: z.literal('recording.mp4').optional(),
});
export type RecordingManifest = z.infer<typeof RecordingManifestSchema>;

/** A manifest read from disk or a request, or undefined when it is not one this version knows. */
export function readRecordingManifest(raw: unknown): RecordingManifest | undefined {
  const parsed = RecordingManifestSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}
