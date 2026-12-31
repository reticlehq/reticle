/**
 * A screenshot after every step: every page-touching action, every assert, every replayed step.
 *
 * The agent gets a PATH, never the image: reading it is the agent's choice, and an image forced
 * into every result would cost more than every other field together. The path is named the moment
 * the step's outcome is decided and the file lands right after, so a capture never holds a verdict
 * back. The capture itself STARTS before this returns, which is what makes it a picture of the
 * moment the verdict was decided rather than of whatever the next call did. A sequence and a
 * replay start their next step at once, so there the answer also waits for the pixels (#2479, #2793).
 *
 * Two sources, best first. `browser` is a real screenshot of a page this daemon drives (a leased
 * tab, or the CDP provider). `rendered` is the page drawn by the SDK in-page — approximate, and
 * labelled so. Which one the result names is a prediction from what worked last on this tab; the
 * run's own record (`shots.jsonl`) says what actually happened. When the last attempt produced
 * nothing at all, the next one is awaited, so the agent is told `{ error }` instead of a path to a
 * file that will never exist.
 *
 * A page SDK before 3.7 has no `render`. When such a page declares the desktop shell's `capture`,
 * that command is asked instead. Its answer is a device-pixel PNG, and the daemon ships no JPEG
 * encoder, so that picture is kept as a `.png` and stays on this machine (the platform takes only
 * JPEG). A page that declares neither command is not asked: the result says to update its SDK. A
 * page that declares no commands at all but reports a version before 3.7 is not asked either.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  asRecord,
  isPeerRealm,
  ReticleCommand,
  ScreenshotSource,
  RENDERED_LIMITATIONS,
  STEP_SCREENSHOT,
  ReticleTool,
  type FlowStepResult,
  type RunScreenshot,
} from '@reticlehq/core';
import { sdkPredates } from '@reticlehq/engine/question/predicate/predicate-eval-kit.js';
import { runIdOfCall } from '@/judgement/runs/drive-run.js';
import { noteLanding } from '@/judgement/runs/artifact/run-store.js';
import { isValidRunId, stepShotDir } from '@/memory/project/dir/reticle-dir.js';
import type { FileSystemPort } from '@/memory/project/fs/fs-port.js';
import type { ToolDeps } from '@/surface/tools/tool-kit.js';
import { UPLOAD_TEXT_MAX } from '@reticlehq/core/artifacts';
import { sdkBehindNote } from '@/command/version/version-skew.js';
import { desktopCapture } from './desktop-capture.js';

/** The connected tab, as the tool layer hands it out. */
type Session = ReturnType<ToolDeps['sessions']['resolve']>;

export interface ShotOptions {
  step?: string;
  verdict?: boolean;
  /** Another step follows at once: answer after the picture is taken, so that step cannot be in it. */
  untilTaken?: boolean;
  /** How long `untilTaken` waits for the pixels (`UNTIL_TAKEN_MS`). A test sets it shorter. */
  untilTakenMs?: number;
}

/**
 * How long a step waits for its picture to be taken. A page slow to draw itself held each replayed
 * step for as long as its render command took (#2872): a suite verify went from 11 s to past its
 * 60 s timeout. Past this bound the step goes on and the shot says it may show a later step. The
 * bound paces replay only; it decides no verdict.
 */
export const UNTIL_TAKEN_MS = 2_000;

/**
 * What a tool result carries: where the picture is and how it was taken, or why there is none.
 *
 * `pending: true` means the path is reserved and the capture has started, but the file may not yet be on disk. This happens on the fast path when a prior capture on the same tab proved the source works: the step does not wait for the write to land. Copy the file only after a short delay, or poll until it appears.
 */
export type ScreenshotField =
  | {
      path: string;
      source: ScreenshotSource;
      pending?: true;
      limitations?: string;
      /** The step did not wait for this picture: it was still being taken, and may show a later step. */
      takenLate?: true;
    }
  | { error: string };

/** The answer of `untilTaken` when the bound passed before the pixels came. */
const LATE = Symbol('late');

function screenshotSource(source: ScreenshotSource) {
  return source === ScreenshotSource.RENDERED
    ? { source, limitations: RENDERED_LIMITATIONS }
    : { source };
}

const JPEG_EXT = '.jpg';
const PNG_EXT = '.png';
/** Why a page that declared neither `render` nor `capture` was not asked for a picture. */
const NO_PAGE_CAPTURE =
  'this page declared no command that draws it (neither "render" nor "capture"), so nothing was sent';
/** The first page SDK that serves `render`. */
const RENDER_SINCE = '3.7.0';
/** Why a page too old to declare its commands, but not too old to say its version, was not asked. */
const SDK_PREDATES_RENDER =
  `an in-page screenshot needs page SDK ${RENDER_SINCE} or newer, so nothing was sent`;
const TOOL_PREFIX = /^reticle_/;
const SEQ_WIDTH = 4;
/** A prior capture on this tab produced nothing — see the header. */
const NOTHING = 'none';
/**
 * Why a step got no picture at the per-run limit, and what the agent can do. An agent on a long
 * drive was told only that the run was full, and could not tell how to go on. No call starts a new
 * run for the agent's own session: only its end does, and an end is final. A flow replay always
 * runs in a run of its own.
 */
export const RUN_FULL =
  `no screenshot: this run already holds ${String(STEP_SCREENSHOT.MAX_PER_RUN)}, the most one run keeps. ` +
  'Your actions and checks still work and still give verdicts. Only the picture is missing. ' +
  `A flow replay (${ReticleTool.FLOW_REPLAY}) runs in its own run, with its own limit.`;
/** CDP's quality scale is 0–100. */
const CDP_QUALITY = Math.round(STEP_SCREENSHOT.JPEG_QUALITY * 100);

/** What worked last on each tab: the next result names that source. */
const lastSource = new Map<string, ScreenshotSource | typeof NOTHING>();
/**
 * The file type of the last picture of each tab: the next path is named with it.
 *
 * ponytail: a tab that changes type between two steps gets one predicted path with the old type;
 * the run record names the real file. Wait for the capture if that ever matters.
 */
const lastExt = new Map<string, string>();
/** The next sequence number per run directory, read from its record the first time. */
const nextSeq = new Map<string, Promise<{ n: number }>>();

interface Pixels {
  bytes: Uint8Array;
  source: ScreenshotSource;
  width: number;
  height: number;
  /** `.jpg`, or `.png` for the desktop capture of an older page SDK. */
  ext: string;
}

/** The PNG signature's first four bytes, and where the IHDR chunk keeps the width and height. */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];
const PNG_WIDTH_AT = 16;
const PNG_HEIGHT_AT = 20;

/** Width and height from a PNG's header, or undefined when the bytes are not a PNG. */
function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < PNG_HEIGHT_AT + 4 || PNG_MAGIC.some((b, i) => b !== bytes[i])) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(PNG_WIDTH_AT);
  const height = view.getUint32(PNG_HEIGHT_AT);
  return width > 0 && height > 0 ? { width, height } : undefined;
}

/**
 * The command that asks this page for its own picture, or undefined when it declared none.
 *
 * `render` came in SDK 3.7. An older SDK declares only the desktop shell's `capture`. A page that
 * declared nothing is judged by its version, and is asked for `render` when it gave none.
 */
function pageCaptureCommand(session: Session): ReticleCommand | undefined {
  const declared = session.commands;
  if (declared === undefined) {
    return sdkPredates(session.sdkVersion, RENDER_SINCE) ? undefined : ReticleCommand.RENDER;
  }
  if (declared.includes(ReticleCommand.RENDER)) {
    return ReticleCommand.RENDER;
  }
  if (declared.includes(ReticleCommand.CAPTURE)) {
    return ReticleCommand.CAPTURE;
  }
  return undefined;
}

/**
 * Width and height from a JPEG's frame header, or undefined when the bytes are not a JPEG.
 * Read rather than trusted: the run record and the upload both state the size.
 */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 4 || 0xff !== bytes[0] || 0xd8 !== bytes[1]) {
    return undefined;
  }
  let i = 2;
  while (i + 9 < bytes.length) {
    if (0xff !== bytes[i]) {
      return undefined;
    }
    const marker = bytes[i + 1] ?? 0;
    const length = ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0);
    // The start-of-frame markers carry the size; 0xC4, 0xC8 and 0xCC share the range and are not frames.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = ((bytes[i + 5] ?? 0) << 8) | (bytes[i + 6] ?? 0);
      const width = ((bytes[i + 7] ?? 0) << 8) | (bytes[i + 8] ?? 0);
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    i += 2 + length;
  }
  return undefined;
}

/** A real screenshot of a page this daemon drives, or undefined when it drives none for this tab. */
async function browserPixels(deps: ToolDeps, session: Session): Promise<Uint8Array | undefined> {
  const opts = { jpegQuality: CDP_QUALITY, cssScale: true };
  const leased = await deps.pool?.screenshotLease(session.id, opts);
  if (leased !== undefined) {
    return leased;
  }
  // A lease capture that failed still has a reason. Leaving it on the floor made the only text
  // the page's "I cannot draw", which says nothing about the browser that was asked first.
  const failed = deps.pool?.leaseCaptureError(session.id);
  if (failed !== undefined) {
    throw new Error(failed);
  }
  // Only a provider driving THIS tab: a launched provider photographs the one page it owns whatever
  // url it is handed, which is how a screenshot of one tab was once filed under another (#1407).
  if (true !== (await deps.realInput?.isAvailableFor(session.url))) {
    return undefined;
  }
  return deps.realInput?.screenshot?.(session.url, opts);
}

/** The page drawn by the SDK. The answer is base64 in chunks — see `ReticleCommand.RENDER`. */
async function renderedPixels(session: Session): Promise<Uint8Array | string> {
  const res = await session.command(ReticleCommand.RENDER, {});
  if (!res.ok) {
    return res.error ?? 'the page did not answer';
  }
  const r = asRecord(res.result);
  if (true !== r['ok']) {
    return 'string' === typeof r['reason'] ? r['reason'] : 'render failed';
  }
  const chunks = Array.isArray(r['chunks']) ? r['chunks'] : [];
  return new Uint8Array(
    Buffer.from(chunks.filter((c) => 'string' === typeof c).join(''), 'base64'),
  );
}

/** Best source first; the first that yields a readable JPEG wins. Never throws. */
async function capture(deps: ToolDeps, session: Session): Promise<Pixels | string> {
  const reasons: string[] = [];
  try {
    const real = await browserPixels(deps, session);
    const size = real === undefined ? undefined : jpegSize(real);
    if (real !== undefined && size !== undefined) {
      return { bytes: real, source: ScreenshotSource.BROWSER, ext: JPEG_EXT, ...size };
    }
  } catch (error) {
    reasons.push(error instanceof Error ? error.message : String(error));
  }
  const command = pageCaptureCommand(session);
  if (command === undefined) {
    // Nothing is sent: the page said it has no command for this.
    reasons.push(session.commands === undefined ? SDK_PREDATES_RENDER : NO_PAGE_CAPTURE);
  }
  if (command !== ReticleCommand.RENDER) {
    if (command === ReticleCommand.CAPTURE) {
      const png = (await desktopCapture(deps, session.id, false).catch(() => undefined))?.png;
      const size = png === undefined ? undefined : pngSize(png);
      if (png !== undefined && size !== undefined) {
        // A computer session's picture is of an application window, not of a browser.
        const source = isPeerRealm(session.runtime)
          ? ScreenshotSource.DESKTOP
          : ScreenshotSource.BROWSER;
        return { bytes: png, source, ext: PNG_EXT, ...size };
      }
      reasons.push('the desktop shell did not capture its window');
    }
    const behind = sdkBehindNote(session.sdkVersion);
    if (behind !== undefined) {
      reasons.push(behind);
    }
    return `no screenshot: ${reasons.join('; ')}`;
  }
  try {
    const drawn = await renderedPixels(session);
    if ('string' === typeof drawn) {
      reasons.push(`the page could not draw itself: ${drawn}`);
      const behind = sdkBehindNote(session.sdkVersion);
      if (behind !== undefined) {
        reasons.push(behind);
      }
    } else {
      const size = jpegSize(drawn);
      if (size !== undefined) {
        return { bytes: drawn, source: ScreenshotSource.RENDERED, ext: JPEG_EXT, ...size };
      }
      reasons.push('the page drew something that is not a JPEG');
    }
  } catch (error) {
    reasons.push(error instanceof Error ? error.message : String(error));
  }
  return `no screenshot: ${reasons.join('; ')}`;
}

/** Which source this tab's next result names, or undefined when the last capture got nothing. */
async function predict(deps: ToolDeps, session: Session): Promise<ScreenshotSource | undefined> {
  const last = lastSource.get(session.id);
  if (NOTHING === last) {
    return undefined;
  }
  if (last !== undefined) {
    return last;
  }
  if (true === deps.pool?.leasedSessionIds().includes(session.id)) {
    return ScreenshotSource.BROWSER;
  }
  const driven =
    deps.realInput?.screenshot !== undefined &&
    true === (await deps.realInput.isAvailableFor(session.url));
  return driven ? ScreenshotSource.BROWSER : ScreenshotSource.RENDERED;
}

/** Highest sequence number this run has used, from its record — files can outlive a restart. */
async function allocate(fs: FileSystemPort, dir: string): Promise<number> {
  let held = nextSeq.get(dir);
  if (held === undefined) {
    held = fs
      .readFile(join(dir, STEP_SCREENSHOT.MANIFEST_FILE))
      .then((text) => {
        const seqs = text.split('\n').map((line) => {
          try {
            const seq: unknown = asRecord(JSON.parse(line))['seq'];
            return 'number' === typeof seq ? seq : 0;
          } catch {
            return 0;
          }
        });
        return { n: Math.max(0, ...seqs) };
      })
      .catch(() => ({ n: 0 }));
    nextSeq.set(dir, held);
  }
  const counter = await held;
  counter.n += 1;
  return counter.n;
}

/**
 * Photograph the tab a step just ran on. Returns the result field; never throws, because a
 * screenshot is evidence about a step and must never be the reason the step's answer is lost.
 *
 * `step` names the flow step a replay was on, as `<flow>#<index>`, so the run can pin the picture
 * to it; `verdict` says the call produced a verdict, so the run can pair the picture with its check.
 */
export async function takeStepShot(
  deps: ToolDeps,
  sessionId: string,
  tool: string,
  opts: ShotOptions = {},
): Promise<ScreenshotField> {
  try {
    return await shoot(deps, deps.sessions.resolve(sessionId), tool, opts);
  } catch (error) {
    return { error: `no screenshot: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** `pending`, or `LATE` when it has not settled within `ms`. The timer never holds the process. */
function withinBound<T>(pending: Promise<T>, ms: number): Promise<T | typeof LATE> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(LATE), ms);
    timer.unref?.();
    void pending.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(LATE);
      },
    );
  });
}

async function shoot(
  deps: ToolDeps,
  session: Session,
  tool: string,
  { step, verdict, untilTaken, untilTakenMs = UNTIL_TAKEN_MS }: ShotOptions,
): Promise<ScreenshotField> {
  const root = session.artifactRoot ?? deps.reticleRoot;
  // Read before anything is awaited: the action this call's verdict was recorded on.
  const actionId = true === verdict ? session.lastActionId : undefined;
  const runId = runIdOfCall(session.id);
  if (!isValidRunId(runId)) {
    return { error: `no screenshot: unusable run id ${runId}` };
  }
  const dir = stepShotDir(root, runId);
  void filmTab(deps, session, dir);
  const seq = await allocate(deps.fs, dir);
  if (seq > STEP_SCREENSHOT.MAX_PER_RUN) {
    return { error: RUN_FULL };
  }
  // The first capture of a tab is one nothing has vouched for yet (the in-page renderer loads on
  // first use): it is tried again once and waited for, so its answer is a path that landed or the
  // reason. A first act was handed a path whose file never landed.
  const fresh = !lastSource.has(session.id);
  // Started before anything else is awaited: the picture is of THIS moment.
  const taken = capture(deps, session).then((pixels) =>
    fresh && 'string' === typeof pixels ? capture(deps, session) : pixels,
  );
  const predicted = fresh ? undefined : await predict(deps, session);
  const name = (ext: string): string =>
    `${String(seq).padStart(SEQ_WIDTH, '0')}-${tool.replace(TOOL_PREFIX, '')}${ext}`;
  const predictedPath = join(dir, name(lastExt.get(session.id) ?? JPEG_EXT));
  // What the landing wrote: nothing when there was no picture, or why the file is not on disk.
  const land = taken.then(async (pixels): Promise<{ unwritten?: string }> => {
    if ('string' === typeof pixels) {
      lastSource.set(session.id, NOTHING);
      return {};
    }
    lastSource.set(session.id, pixels.source);
    lastExt.set(session.id, pixels.ext);
    const file = name(pixels.ext);
    const path = join(dir, file);
    try {
      await deps.fs.mkdir(dir);
      await deps.fs.writeFileBytes(path, pixels.bytes);
      const record: RunScreenshot = {
        seq,
        file,
        tool,
        ...(step === undefined ? {} : { step: step.slice(0, UPLOAD_TEXT_MAX) }),
        ...(true === verdict ? { verdict } : {}),
        ...(actionId === undefined ? {} : { actionId }),
        ...screenshotSource(pixels.source),
        width: pixels.width,
        height: pixels.height,
        sha256: createHash('sha256').update(pixels.bytes).digest('hex'),
      };
      await deps.fs.appendFile(
        join(dir, STEP_SCREENSHOT.MANIFEST_FILE),
        `${JSON.stringify(record)}\n`,
      );
    } catch (error) {
      // A disk that cannot take the file loses one picture, never the step.
      return { unwritten: error instanceof Error ? error.message : String(error) };
    }
    return {};
  });
  noteLanding(
    dir,
    land.then(() => undefined),
  );
  // The pixels only, never the disk. A capture that got nothing falls through to say why.
  const early = true === untilTaken ? await withinBound(taken, untilTakenMs) : undefined;
  if (predicted !== undefined && early === LATE) {
    return { path: predictedPath, ...screenshotSource(predicted), pending: true, takenLate: true };
  }
  if (predicted !== undefined && 'string' !== typeof early) {
    if (early !== undefined && early !== LATE) {
      // The picture is in hand, so name what it is and not what the last one was.
      const path = join(dir, name(early.ext));
      return { path, ...screenshotSource(early.source), pending: true };
    }
    return { path: predictedPath, ...screenshotSource(predicted), pending: true };
  }
  // Nothing worked last time: wait, and tell the truth either way.
  const pixels = await taken;
  const landed = await land;
  if ('string' === typeof pixels) {
    return { error: pixels };
  }
  // A path without `pending` says the file is on disk, so a failed write is a reason, never a path.
  if (landed.unwritten !== undefined) {
    return { error: `no screenshot: the file could not be written (${landed.unwritten})` };
  }
  return { path: join(dir, name(pixels.ext)), ...screenshotSource(pixels.source) };
}

/** The replay hook that gives every reported flow step its screenshot, filed as `<flow>#<step>`. */
export function replayStepShooter(
  deps: ToolDeps,
  sessionId: string,
): (result: FlowStepResult, flow: string) => Promise<void> {
  return async (result, flow) => {
    result.screenshot = await takeStepShot(deps, sessionId, ReticleTool.REPLAY, {
      step: `${flow}#${String(result.step)}`,
      // The replay starts its next step when this returns, and that step can change the page (#2793).
      untilTaken: true,
    });
  };
}

/**
 * Frames: the pictures between the steps.
 *
 * A run had one picture per step, so the cloud replay jumped from step to step and showed nothing of
 * what happened between them. A tab that Reticle drives (a leased tab, or the page `reticle drive`
 * opened) is filmed about once a second into the run of its last step. The frames go in the same
 * directory and record as the step shots, with the tool `frame`, so the existing upload sends them
 * and the replay plays them in `seq` order.
 *
 * Bounded twice. A page that did not change is not filmed again. A run keeps at most
 * `FRAME.MAX_PER_RUN` frames, and the gap between frames doubles each quarter of that budget, so a
 * long run is thinned, not cut off at its start. The step shots keep the rest of the per-run limit.
 *
 * ponytail: a desktop shell is not filmed (its capture is a PNG, see the header), and an undriven
 * tab is not filmed (only the page could draw itself, once a second, in the user's own tab).
 */
export const FRAME = {
  TOOL: STEP_SCREENSHOT.FRAME_TOOL,
  EVERY_MS: 1_000,
  MAX_PER_RUN: 100,
  /** CDP quality for a frame: lower than a step shot, as for the chat's live view. */
  JPEG_QUALITY: 50,
} as const;

/** The quarters the budget is split into: the gap between frames doubles at each. */
const FRAME_STAGES = 4;
/**
 * The frames a new one is compared with. A page that flips between a few looks (a blinking caret,
 * a spinner) is unchanged, not a new frame every tick.
 */
const RECENT_FRAMES = 4;
/** The longest wait, in ticks, between captures of a page that keeps looking the same. */
const MAX_STILL_TICKS = 32;

interface Film {
  deps: ToolDeps;
  /** The run directory of the tab's last step: where the next frame goes. */
  dir: string;
  timer: ReturnType<typeof setInterval>;
  busy: Promise<void> | undefined;
  /** The newest frames' hashes, newest last. */
  recent: string[];
  /** Ticks since the last capture. */
  idle: number;
  /** Ticks to wait between captures: doubles while the page looks the same, back to 1 on a change. */
  still: number;
}

const films = new Map<string, Film>();
/** Frames kept per run directory. */
const framesIn = new Map<string, number>();

/** Is this a tab Reticle drives, with a real browser behind it? */
async function driven(deps: ToolDeps, session: Session): Promise<boolean> {
  if (true === deps.pool?.leasedSessionIds().includes(session.id)) {
    return true;
  }
  return (
    deps.realInput?.screenshot !== undefined &&
    true === (await deps.realInput.isAvailableFor(session.url))
  );
}

/** Start filming a driven tab, or point its film at the run its newest step went to. */
async function filmTab(deps: ToolDeps, session: Session, dir: string): Promise<void> {
  const film = films.get(session.id);
  if (film !== undefined) {
    film.dir = dir;
    // A step usually changes the page: look again at the next tick.
    film.still = 1;
    return;
  }
  if (!(await driven(deps, session).catch(() => false))) {
    return;
  }
  if (films.has(session.id)) {
    return;
  }
  const timer = setInterval(() => {
    void filmNow(session.id);
  }, FRAME.EVERY_MS);
  // A film never holds a process open.
  timer.unref?.();
  films.set(session.id, { deps, dir, timer, busy: undefined, recent: [], idle: 0, still: 1 });
}

/** Stop filming a tab. Safe to call for a tab that is not filmed. */
export function stopFilming(sessionId: string): void {
  const film = films.get(sessionId);
  if (film === undefined) {
    return;
  }
  clearInterval(film.timer);
  films.delete(sessionId);
}

/** One tick of a tab's film: one frame, when the budget, the gap and the page allow. Never throws. */
export async function filmNow(sessionId: string): Promise<void> {
  const film = films.get(sessionId);
  if (film === undefined || film.busy !== undefined) {
    return;
  }
  film.busy = frame(sessionId, film).finally(() => {
    film.busy = undefined;
  });
  await film.busy;
}

async function frame(sessionId: string, film: Film): Promise<void> {
  let session: Session | undefined;
  try {
    session = film.deps.sessions.resolve(sessionId);
    // An ended tab has nothing more to show.
    if (session.isEnded()) {
      session = undefined;
    }
  } catch {
    session = undefined;
  }
  if (session === undefined) {
    stopFilming(sessionId);
    return;
  }
  const dir = film.dir;
  const kept = framesIn.get(dir) ?? 0;
  if (kept >= FRAME.MAX_PER_RUN) {
    return;
  }
  film.idle += 1;
  const gap = 2 ** Math.floor(kept / (FRAME.MAX_PER_RUN / FRAME_STAGES));
  if (film.idle < Math.max(gap, film.still)) {
    return;
  }
  film.idle = 0;
  try {
    const bytes = await framePixels(film.deps, session);
    const size = bytes === undefined ? undefined : jpegSize(bytes);
    if (bytes === undefined || size === undefined) {
      return;
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (film.recent.includes(sha256)) {
      film.still = Math.min(film.still * 2, MAX_STILL_TICKS);
      return;
    }
    film.recent = [...film.recent, sha256].slice(-RECENT_FRAMES);
    film.still = 1;
    const seq = await allocate(film.deps.fs, dir);
    // The step shots' own limit is the platform's: a frame never takes the last of it.
    if (seq > STEP_SCREENSHOT.MAX_PER_RUN) {
      return;
    }
    framesIn.set(dir, kept + 1);
    const file = `${String(seq).padStart(SEQ_WIDTH, '0')}-${FRAME.TOOL}${JPEG_EXT}`;
    const record: RunScreenshot = {
      seq,
      file,
      tool: FRAME.TOOL,
      source: ScreenshotSource.BROWSER,
      ...size,
      sha256,
    };
    const fs = film.deps.fs;
    const land = (async (): Promise<void> => {
      await fs.mkdir(dir);
      await fs.writeFileBytes(join(dir, file), bytes);
      await fs.appendFile(join(dir, STEP_SCREENSHOT.MANIFEST_FILE), `${JSON.stringify(record)}\n`);
    })().catch(() => undefined);
    noteLanding(dir, land);
    await land;
  } catch {
    // A frame is a courtesy: the next tick tries again.
  }
}

/** The real pixels of a driven tab, as a frame. */
async function framePixels(deps: ToolDeps, session: Session): Promise<Uint8Array | undefined> {
  const opts = { jpegQuality: FRAME.JPEG_QUALITY, cssScale: true };
  const leased = await deps.pool?.screenshotLease(session.id, opts);
  if (leased !== undefined) {
    return leased;
  }
  if (true !== (await deps.realInput?.isAvailableFor(session.url))) {
    return undefined;
  }
  return deps.realInput?.screenshot?.(session.url, opts);
}
