import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { VIDEO_FILE, encodeVideo } from './recording-video.js';
import { z } from 'zod';
import {
  CHAPTER_TEXT_MAX,
  JournalVerdictEffectSchema,
  RECORDING_MANIFEST_VERSION,
  RedactCountsSchema,
  type RecordingChapter,
  type RecordingManifest,
  type RedactCounts,
} from '@reticlehq/core/artifacts';
import { ReticleDir } from '@reticlehq/core';

/**
 * A recording of a leased tab: its screencast frames on disk, and a manifest that says what was
 * hidden and what was left out (recording v1, part 2).
 *
 * The page blurs private data itself (`screen_redact`, part 1), so a frame is blurred when it is
 * taken and no image pass runs here. That holds only while the page's blur is on. A navigation
 * loads a new document, which paints before its SDK can blur anything. So after each main-frame
 * navigation no frame is kept until the new page confirms its blur again. A page that never
 * confirms (no SDK, another origin) records nothing more. Every frame left out is counted in the
 * manifest: rule 11, a lossy transform declares its loss.
 */

/** The screencast a recording reads: the pool's `PooledScreencast` fits it. */
export interface RecordingCast {
  /** False when the page cannot cast. */
  start(on: { frame(jpeg: Uint8Array, at: number): void; navigated(): void }): Promise<boolean>;
  stop(): Promise<void>;
}

export const RECORDING_LIMITS = {
  /**
   * Frames kept at most. A screencast sends a frame only when the page changes. At the cap, every
   * other kept frame is removed and the interval doubles, so a long run keeps its end (where a
   * failure usually is) at a lower rate. Each removed frame counts in `dropped.overCap`.
   */
  MAX_FRAMES: 3000,
  /**
   * One frame kept per this many ms. An animating page paints about 50 a second, and the cap then
   * filled in a minute. The last frame of a burst is kept too (it is the settled page), so at most
   * two frames land in one interval: 10 a second at most.
   */
  MIN_FRAME_MS: 200,
  /** Between two asks to a new page to confirm its blur. */
  REARM_MS: 250,
  /** Asks before a new page is given up on: about 10 s. */
  REARM_TRIES: 40,
} as const;

/** The page's answer to `screen_redact { on: true }`, or undefined when it did not confirm. */
export function redactCountsOf(answer: unknown): RedactCounts | undefined {
  const parsed = RedactCountsSchema.safeParse(answer);
  return parsed.success ? parsed.data : undefined;
}

/** One step of the agent in a recording (core's `RecordingChapter`). */
export type Chapter = RecordingChapter;

/** An action name is a word we defined (`click`, `fill`); anything else may be the agent's text. */
const ACTION_NAME = /^[a-z][a-z_-]{0,23}$/;

/** What `chaptersOf` reads from a session. */
export interface ChapterSource {
  elapsed(): number;
  readJournalActions(): Promise<
    readonly {
      tool: string;
      args: Record<string, unknown>;
      tRange: { from: number };
      effect?: unknown;
    }[]
  >;
}

/**
 * The session's journal actions as chapters. Only the tool and an action name are kept, never an
 * argument's value: a `fill` value can be a password, and the frames already show the rest.
 */
export async function chaptersOf(
  session: ChapterSource | undefined,
  now: () => number,
): Promise<Chapter[]> {
  if (session === undefined) {
    return [];
  }
  const startedAt = now() - session.elapsed();
  const actions = await session.readJournalActions().catch(() => []);
  return actions.map((a) => {
    const action = a.args['action'];
    const verdict = JournalVerdictEffectSchema.safeParse(a.effect);
    return {
      at: startedAt + a.tRange.from,
      tool: a.tool,
      ...('string' === typeof action && ACTION_NAME.test(action) ? { action } : {}),
      ...(verdict.success ? verdictOf(verdict.data) : {}),
    };
  });
}

/** The verdict fields of a chapter, each cut to the manifest's bound (rule 11: the cut is in the length). */
function verdictOf(v: {
  claim: string;
  verified: Chapter['verified'] & string;
  source?: string | undefined;
}): Pick<Chapter, 'verified' | 'claim' | 'source'> {
  return {
    verified: v.verified,
    claim: v.claim.slice(0, CHAPTER_TEXT_MAX),
    ...(v.source === undefined ? {} : { source: v.source.slice(0, CHAPTER_TEXT_MAX) }),
  };
}

/** What a stopped recording answers, for the agent. The frames themselves stay on disk. */
export interface RecordingSummary {
  dir: string;
  frames: number;
  /** The agent's steps marked in the manifest. */
  chapters: number;
  /** `recording.mp4` in the folder, when ffmpeg made one. */
  video?: string;
  /** Why there is no video (no ffmpeg, or it failed). The frames are complete either way. */
  videoSkipped?: string;
  dropped: RecordingManifest['dropped'];
  redacted: RedactCounts;
}

export interface RecordingDeps {
  cast: RecordingCast;
  dir: string;
  /** Ask the page to blur (`screen_redact { on: true }`); undefined when it did not confirm. */
  redact: () => Promise<RedactCounts | undefined>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  mkdir: (dir: string) => Promise<void>;
  write: (path: string, data: Uint8Array | string) => Promise<void>;
  /** Delete a frame file that thinning removed. */
  remove: (path: string) => Promise<void>;
  maxFrames?: number;
  /** Make `recording.mp4` from the frames, or say why not. Absent: no video is tried. */
  encode?: (
    dir: string,
    frames: readonly { file: string; at: number }[],
    endedAt: number,
  ) => Promise<{ video: string } | { videoSkipped: string }>;
}

const NO_BLUR =
  'not recorded: the page did not confirm that it blurs private data (it needs the Reticle SDK, 4.0 or later). A recording without the blur could hold a password, so none was made.';
const NO_CAST = 'not recorded: this page cannot send a screencast (Chromium only).';

export class LeaseRecording {
  readonly #deps: RecordingDeps;
  readonly #startedAt: number;
  readonly #frames: RecordingManifest['frames'] = [];
  readonly #dropped = { overCap: 0, unconfirmed: 0, throttled: 0 };
  /** The newest frame inside the interval: kept when the burst ends (the next frame, or stop). */
  #pending: { jpeg: Uint8Array; at: number } | undefined;
  #lastKeptAt = Number.NEGATIVE_INFINITY;
  /** One kept frame per this many ms: doubles each time the cap thins the frames. */
  #minFrameMs: number = RECORDING_LIMITS.MIN_FRAME_MS;
  /** Numbers frame files. Never reused, so a file name stays unique after thinning. */
  #seq = 0;
  readonly #writes: Promise<void>[] = [];
  /** The write of each kept file: a removal waits for it, so a late write cannot bring a file back. */
  readonly #written = new Map<string, Promise<void>>();
  #redacted: RedactCounts;
  /** True while the page on screen has confirmed its blur. */
  #confirmed = true;
  /** Counts navigations, so an older re-confirm loop stops when a newer one starts. */
  #generation = 0;
  #stopped = false;

  private constructor(deps: RecordingDeps, redacted: RedactCounts) {
    this.#deps = deps;
    this.#redacted = redacted;
    this.#startedAt = deps.now();
  }

  /** Start recording, or the reason it cannot (a sentence for the agent). */
  static async start(deps: RecordingDeps): Promise<LeaseRecording | string> {
    const counts = await deps.redact();
    if (counts === undefined) {
      return NO_BLUR;
    }
    await deps.mkdir(deps.dir);
    const recording = new LeaseRecording(deps, counts);
    const casting = await deps.cast.start({
      frame: (jpeg, at) => recording.#frame(jpeg, at),
      navigated: () => void recording.#reconfirm(),
    });
    return casting ? recording : NO_CAST;
  }

  #frame(jpeg: Uint8Array, at: number): void {
    if (this.#stopped) {
      return;
    }
    if (!this.#confirmed) {
      this.#dropped.unconfirmed += 1;
      return;
    }
    if (at - this.#lastKeptAt < this.#minFrameMs) {
      if (this.#pending !== undefined) {
        this.#dropped.throttled += 1;
      }
      this.#pending = { jpeg, at };
      return;
    }
    this.#flushPending();
    this.#keep(jpeg, at);
  }

  #flushPending(): void {
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending !== undefined) {
      this.#keep(pending.jpeg, pending.at);
    }
  }

  #keep(jpeg: Uint8Array, at: number): void {
    this.#lastKeptAt = at;
    if (this.#frames.length >= (this.#deps.maxFrames ?? RECORDING_LIMITS.MAX_FRAMES)) {
      this.#thin();
    }
    this.#seq += 1;
    const file = `frame-${String(this.#seq).padStart(6, '0')}.jpg`;
    const path = join(this.#deps.dir, file);
    const write = this.#deps.write(path, jpeg);
    this.#frames.push({ file, at });
    this.#written.set(file, write);
    this.#writes.push(write);
  }

  /** Remove every other kept frame (the first stays) and double the interval. */
  #thin(): void {
    const kept = this.#frames.filter((_, i) => 0 === i % 2);
    const gone = this.#frames.filter((_, i) => 1 === i % 2);
    this.#frames.splice(0, this.#frames.length, ...kept);
    this.#minFrameMs *= 2;
    this.#dropped.overCap += gone.length;
    for (const { file } of gone) {
      const write = this.#written.get(file) ?? Promise.resolve();
      this.#written.delete(file);
      this.#writes.push(write.then(() => this.#deps.remove(join(this.#deps.dir, file))));
    }
  }

  async #reconfirm(): Promise<void> {
    this.#confirmed = false;
    this.#generation += 1;
    const generation = this.#generation;
    for (let tries = 0; tries < RECORDING_LIMITS.REARM_TRIES; tries += 1) {
      const counts = await this.#deps.redact();
      if (generation !== this.#generation || this.#stopped) {
        return;
      }
      if (counts !== undefined) {
        this.#redacted = counts;
        this.#confirmed = true;
        return;
      }
      await this.#deps.sleep(RECORDING_LIMITS.REARM_MS);
    }
  }

  /** Stop the cast, finish the writes, and write the manifest. */
  async stop(chapters: readonly Chapter[] = []): Promise<RecordingSummary> {
    this.#stopped = true;
    await this.#deps.cast.stop();
    this.#flushPending();
    await Promise.all(this.#writes);
    const endedAt = this.#deps.now();
    const video = await this.#deps.encode?.(this.#deps.dir, this.#frames, endedAt);
    const made: Pick<RecordingManifest, 'video'> =
      video !== undefined && 'video' in video ? { video: VIDEO_FILE } : {};
    const manifest: RecordingManifest = {
      version: RECORDING_MANIFEST_VERSION,
      startedAt: this.#startedAt,
      endedAt,
      frames: this.#frames,
      dropped: this.#dropped,
      redacted: this.#redacted,
      chapters: chapters.filter((c) => c.at >= this.#startedAt && c.at <= endedAt),
      ...made,
    };
    await this.#deps.write(
      join(this.#deps.dir, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    return {
      dir: this.#deps.dir,
      frames: this.#frames.length,
      chapters: manifest.chapters.length,
      dropped: { ...this.#dropped },
      redacted: this.#redacted,
      ...(video ?? {}),
    };
  }
}

/** The recordings running now, by lease session. One per lease. */
const RUNNING = new Map<string, LeaseRecording>();

/** What `reticle_lease { action: "acquire", record: true }` needs from the lease it just made. */
export interface LeaseRecordingSource {
  sessionId: string;
  cast: RecordingCast | undefined;
  /** Send `screen_redact { on: true, rules }` to the tab; its answer's `result`, or undefined. */
  redact: (rules: readonly string[]) => Promise<unknown>;
  /** The project's `recording` setting in `.reticle.json`: `{ blur: string[] }`, or anything. */
  setting: unknown;
  /** The project's `.reticle` directory. */
  root: string;
  now: () => number;
}

const NOT_READY = 'not recorded: the tab is not ready, so it cannot confirm its blur.';

/** At most this many `recording.blur` selectors, each at most this long. */
const BLUR_RULES = { MAX: 50, MAX_LENGTH: 200 } as const;

/**
 * The CSS selectors `.reticle.json` says to blur in every recording (`"recording": { "blur": [...] }`),
 * the third layer of the page's blur: a project or an admin names what the patterns cannot know.
 * A selector that is not a short string is ignored and counted (rule 11), never a reason to fail.
 */
export function blurRulesOf(setting: unknown): { rules: string[]; ignored: number } {
  const blur = (setting as { blur?: unknown } | null | undefined)?.blur;
  if (blur === undefined) {
    return { rules: [], ignored: 0 };
  }
  if (!Array.isArray(blur)) {
    return { rules: [], ignored: 1 };
  }
  const valid = blur.filter(
    (rule): rule is string =>
      'string' === typeof rule && 0 < rule.length && rule.length <= BLUR_RULES.MAX_LENGTH,
  );
  const rules = valid.slice(0, BLUR_RULES.MAX);
  return { rules, ignored: blur.length - rules.length };
}

/** Start recording a lease. The answer goes on acquire's result as it is. */
export async function recordLease(
  source: LeaseRecordingSource,
  ready: boolean,
): Promise<
  | { recording: { dir: string; blurRules: number; blurRulesIgnored?: number } }
  | { recordingRefused: string }
> {
  if (!ready) {
    return { recordingRefused: NOT_READY };
  }
  if (source.cast === undefined) {
    return { recordingRefused: NO_CAST };
  }
  const name = `${source.sessionId.replace(/[^a-zA-Z0-9_-]/g, '-')}-${String(source.now())}`;
  const blur = blurRulesOf(source.setting);
  const started = await LeaseRecording.start({
    cast: source.cast,
    dir: join(source.root, ReticleDir.RECORDINGS_SUBDIR, name),
    redact: async () => redactCountsOf(await source.redact(blur.rules).catch(() => undefined)),
    now: source.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    mkdir: async (dir) => void (await mkdir(dir, { recursive: true })),
    write: (path, data) => writeFile(path, data),
    remove: (path) => rm(path, { force: true }),
    encode: encodeVideo,
  });
  if ('string' === typeof started) {
    return { recordingRefused: started };
  }
  RUNNING.set(source.sessionId, started);
  return {
    recording: {
      dir: join(source.root, ReticleDir.RECORDINGS_SUBDIR, name),
      blurRules: blur.rules.length,
      ...(0 === blur.ignored ? {} : { blurRulesIgnored: blur.ignored }),
    },
  };
}

/** Stop a lease's recording, if one runs, with its session's steps as chapters. */
export async function stopLeaseRecording(
  sessionId: string,
  session: ChapterSource | undefined,
  now: () => number,
): Promise<RecordingSummary | undefined> {
  const recording = RUNNING.get(sessionId);
  RUNNING.delete(sessionId);
  return recording?.stop(recording === undefined ? [] : await chaptersOf(session, now));
}

/** The acquire argument that records the lease. */
export const LEASE_RECORD_ARG = z
  .boolean()
  .optional()
  .describe(
    'Record the tab until release: screencast frames and a manifest under .reticle/recordings/. The page blurs passwords and the private data it shows before each frame. Off by default.',
  );

/** What release answers about a recording. */
export const RECORDING_SUMMARY_OUTPUT = z
  .object({
    dir: z.string(),
    frames: z.number(),
    chapters: z.number(),
    video: z.string().optional().describe('recording.mp4 in the folder, when ffmpeg is installed.'),
    videoSkipped: z.string().optional().describe('Why there is no video. The frames are complete.'),
    dropped: z.object({ overCap: z.number(), unconfirmed: z.number(), throttled: z.number() }),
    redacted: z.object({ fields: z.number(), shown: z.number(), rules: z.number() }),
  })
  .optional()
  .describe(
    'A lease acquired with record: true. `dropped` counts frames left out: past the cap, or from a page that had not yet confirmed its blur. `redacted` counts what the page blurred.',
  );

/** The `.reticle.json` key that holds recording settings: `{ "recording": { "blur": [".patient-name"] } }`. */
export const RECORDING_SETTING = 'recording';

/** What acquire answers about a recording it started. */
export const RECORDING_STARTED_OUTPUT = z
  .object({
    dir: z.string(),
    blurRules: z
      .number()
      .describe('How many recording.blur selectors from .reticle.json the page blurs.'),
    blurRulesIgnored: z
      .number()
      .optional()
      .describe('recording.blur entries that were not used: not a short string, or past 50.'),
  })
  .optional()
  .describe('record: where the frames go.');
