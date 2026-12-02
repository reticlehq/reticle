import { describe, expect, it } from 'vitest';
import { VIDEO_FILE, concatList, encodeVideo } from './recording-video.js';

const frames = [
  { file: 'frame-000001.jpg', at: 1000 },
  { file: 'frame-000002.jpg', at: 1200 },
  { file: 'frame-000003.jpg', at: 1700 },
];

describe('concatList: each frame shows until the next one, so the video plays at real speed', () => {
  it('gives each frame the time to the next frame, and the last one the time to the end', () => {
    expect(concatList(frames, 2700)).toBe(
      [
        "file 'frame-000001.jpg'",
        'duration 0.200',
        "file 'frame-000002.jpg'",
        'duration 0.500',
        "file 'frame-000003.jpg'",
        'duration 1.000',
        // ffmpeg reads the last duration only when the last file is listed again.
        "file 'frame-000003.jpg'",
        '',
      ].join('\n'),
    );
  });

  it('a last frame at the very end still shows for a moment', () => {
    expect(concatList(frames.slice(0, 1), 1000)).toContain('duration 0.040');
  });
});

describe('encodeVideo: an .mp4 video when ffmpeg is there, a reason when it is not', () => {
  it('writes the list and runs ffmpeg into recording.mp4', async () => {
    const calls: string[][] = [];
    const out = await encodeVideo('/r', frames, 2700, {
      write: () => Promise.resolve(),
      run: (args) => {
        calls.push(args);
        return Promise.resolve();
      },
    });
    expect(out).toEqual({ video: VIDEO_FILE });
    expect(calls[0]?.at(-1)).toMatch(/recording\.mp4$/);
  });

  it('says so when ffmpeg is not installed, and records nothing false', async () => {
    const missing = Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' });
    const out = await encodeVideo('/r', frames, 2700, {
      write: () => Promise.resolve(),
      run: () => Promise.reject(missing),
    });
    expect(out).toEqual({
      videoSkipped: expect.stringMatching(/ffmpeg is not installed/) as unknown,
    });
  });

  it('says so when ffmpeg fails', async () => {
    const out = await encodeVideo('/r', frames, 2700, {
      write: () => Promise.resolve(),
      run: () => Promise.reject(new Error('Invalid data found when processing input')),
    });
    expect(out).toEqual({ videoSkipped: expect.stringMatching(/ffmpeg failed/) as unknown });
  });

  it('no frames, no video', async () => {
    const out = await encodeVideo('/r', [], 2700, {
      write: () => Promise.resolve(),
      run: () => Promise.resolve(),
    });
    expect(out).toEqual({ videoSkipped: expect.stringMatching(/no frame/) as unknown });
  });
});
