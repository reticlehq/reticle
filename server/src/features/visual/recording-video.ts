import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * A recording's frames as one .mp4 video, when `ffmpeg` is installed (the founder: optional, never a
 * dependency). Each frame shows until the next one was taken, so the video plays at the speed the
 * run had: a long wait stays long, a burst of clicks stays quick.
 *
 * Without ffmpeg the recording is still whole (frames and manifest); the answer says why there is
 * no video, so nothing reads the missing file as a failed run.
 */
export const VIDEO_FILE = 'recording.mp4';
const runFile = promisify(execFile);
const LIST_FILE = 'frames.txt';

/** A frame that is the last thing recorded still shows for one frame of 25 fps. */
const MIN_LAST_SECONDS = 0.04;
/** ffmpeg gets this long for a whole recording; 3000 frames encode in well under it. */
const ENCODE_TIMEOUT_MS = 120_000;

/**
 * The concat-demuxer list: each frame and how long it shows. ffmpeg reads the duration of the last
 * entry only when that file is listed once more after it.
 */
export function concatList(
  frames: readonly { file: string; at: number }[],
  endedAt: number,
): string {
  const lines: string[] = [];
  frames.forEach((frame, i) => {
    const next = frames[i + 1]?.at ?? endedAt;
    const seconds = Math.max(MIN_LAST_SECONDS, (next - frame.at) / 1000);
    lines.push(`file '${frame.file}'`, `duration ${seconds.toFixed(3)}`);
  });
  const last = frames.at(-1);
  if (last !== undefined) {
    lines.push(`file '${last.file}'`);
  }
  return `${lines.join('\n')}\n`;
}

export interface VideoDeps {
  write: (path: string, text: string) => Promise<void>;
  /** Run ffmpeg with these arguments in the recording's folder. */
  run: (args: string[]) => Promise<void>;
}

const nodeVideoDeps = (dir: string): VideoDeps => ({
  write: (path, text) => writeFile(path, text),
  run: async (args) => {
    await runFile('ffmpeg', args, { cwd: dir, timeout: ENCODE_TIMEOUT_MS });
  },
});

const WORDS = {
  NO_FRAMES: 'no video: the recording kept no frame.',
  NO_FFMPEG:
    'no video: ffmpeg is not installed. Install ffmpeg for recording.mp4; the frames and manifest are complete.',
  failed: (why: string) =>
    `no video: ffmpeg failed (${why}). The frames and manifest are complete.`,
} as const;

/** Encode the frames into `recording.mp4` in `dir`, or say why there is none. Never throws. */
export async function encodeVideo(
  dir: string,
  frames: readonly { file: string; at: number }[],
  endedAt: number,
  deps: VideoDeps = nodeVideoDeps(dir),
): Promise<{ video: string } | { videoSkipped: string }> {
  if (0 === frames.length) {
    return { videoSkipped: WORDS.NO_FRAMES };
  }
  try {
    await deps.write(join(dir, LIST_FILE), concatList(frames, endedAt));
    await deps.run([
      '-y',
      '-loglevel',
      'error',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      LIST_FILE,
      '-fps_mode',
      'vfr',
      // H.264 needs even sides; a screencast can be odd.
      '-vf',
      'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      join(dir, VIDEO_FILE),
    ]);
    return { video: VIDEO_FILE };
  } catch (error) {
    if ('ENOENT' === (error as { code?: unknown }).code) {
      return { videoSkipped: WORDS.NO_FFMPEG };
    }
    const first = (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '';
    return { videoSkipped: WORDS.failed(first.slice(0, 160)) };
  }
}
