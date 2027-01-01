import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LeaseRecording,
  RECORDING_LIMITS,
  blurRulesOf,
  chaptersOf,
  type RecordingCast,
  type RecordingDeps,
} from './lease-recording.js';

// Built with `join`, as the code builds them: Windows uses `\`.
const DIR = join('/p', '.reticle', 'recordings', 'r1');
const MANIFEST = join(DIR, 'manifest.json');

type On = Parameters<RecordingCast['start']>[0];

function harness(over: Partial<RecordingDeps> = {}, castOk = true) {
  let on: On | undefined;
  let stopped = false;
  const written = new Map<string, Uint8Array | string>();
  const cast: RecordingCast = {
    start: (handlers) => {
      on = handlers;
      return Promise.resolve(castOk);
    },
    stop: () => {
      stopped = true;
      return Promise.resolve();
    },
  };
  let redactAnswers: (boolean | undefined)[] = [];
  const deps: RecordingDeps = {
    cast,
    dir: DIR,
    redact: () => {
      const next = redactAnswers.length > 0 ? redactAnswers.shift() : true;
      return Promise.resolve(true === next ? { fields: 1, shown: 2, rules: 0 } : undefined);
    },
    now: () => 1000,
    sleep: () => Promise.resolve(),
    mkdir: () => Promise.resolve(),
    write: (path, data) => {
      written.set(path, data);
      return Promise.resolve();
    },
    remove: () => Promise.resolve(),
    ...over,
  };
  return {
    deps,
    written,
    frame: (n = 1, at = 0, gap = 1000) => {
      for (let i = 0; i < n; i += 1) {
        on?.frame(new Uint8Array([1, 2, 3]), at + i * gap);
      }
    },
    navigate: () => on?.navigated(),
    stopped: () => stopped,
    answers: (a: (boolean | undefined)[]) => void (redactAnswers = a),
  };
}

const manifestOf = (written: Map<string, Uint8Array | string>) =>
  JSON.parse(String(written.get(MANIFEST))) as {
    frames: { file: string; at: number }[];
    dropped: { overCap: number; unconfirmed: number; throttled: number };
    redacted: { fields: number; shown: number; rules: number };
  };

describe('LeaseRecording: a recording only keeps frames the page confirmed blurred', () => {
  it('refuses to record when the page does not confirm its blur', async () => {
    const h = harness();
    h.answers([undefined]);
    const started = await LeaseRecording.start(h.deps);
    expect(started).toBeTypeOf('string');
    expect('string' === typeof started ? started : '').toMatch(/blur/);
  });

  it('refuses when the page cannot cast', async () => {
    const h = harness({}, false);
    expect(await LeaseRecording.start(h.deps)).toBeTypeOf('string');
  });

  it('keeps frames, stops the cast, and writes a manifest that says what it hid', async () => {
    const h = harness();
    const rec = await LeaseRecording.start(h.deps);
    if ('string' === typeof rec) {
      throw new Error(rec);
    }
    h.frame(3);
    const summary = await rec.stop();
    expect(h.stopped()).toBe(true);
    expect(summary).toMatchObject({ frames: 3, dir: DIR });
    const m = manifestOf(h.written);
    expect(m.frames.map((f) => f.file)).toEqual([
      'frame-000001.jpg',
      'frame-000002.jpg',
      'frame-000003.jpg',
    ]);
    expect(m.redacted).toEqual({ fields: 1, shown: 2, rules: 0 });
    expect(m.dropped).toEqual({ overCap: 0, unconfirmed: 0, throttled: 0 });
  });

  it('after a navigation, drops frames until the new page confirms its blur, and counts them', async () => {
    const h = harness();
    const rec = await LeaseRecording.start(h.deps);
    if ('string' === typeof rec) {
      throw new Error(rec);
    }
    h.answers([undefined, undefined, true]);
    h.navigate();
    h.frame(2); // the new document, before it confirmed: never written
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    h.frame(1); // confirmed again
    await rec.stop();
    const m = manifestOf(h.written);
    expect(m.frames).toHaveLength(1);
    expect(m.dropped.unconfirmed).toBe(2);
  });

  it('a page that never confirms again records nothing more', async () => {
    const h = harness();
    const rec = await LeaseRecording.start(h.deps);
    if ('string' === typeof rec) {
      throw new Error(rec);
    }
    h.answers(Array.from({ length: RECORDING_LIMITS.REARM_TRIES + 1 }, () => undefined));
    h.navigate();
    for (let i = 0; i < 5; i += 1) {
      await new Promise((r) => setTimeout(r, 0));
    }
    h.frame(4);
    await rec.stop();
    expect(manifestOf(h.written).frames).toHaveLength(0);
    expect(manifestOf(h.written).dropped.unconfirmed).toBe(4);
  });

  // The cap used to stop the recording: on a busy page, a run longer than about 5 minutes lost its
  // END, which is where a failure usually is. At the cap, every other kept frame goes instead, so
  // the whole run stays covered at a lower rate.
  it('at the cap, thins the kept frames so the end of a long run is still recorded', async () => {
    const removed: string[] = [];
    const h = harness({
      remove: (path) => {
        removed.push(path);
        return Promise.resolve();
      },
    });
    const rec = await LeaseRecording.start({ ...h.deps, maxFrames: 4 });
    if ('string' === typeof rec) {
      throw new Error(rec);
    }
    h.frame(10, 0, 1000); // 10 frames, 1 s apart: 0 .. 9000
    await rec.stop();
    const m = manifestOf(h.written);
    expect(m.frames.length).toBeLessThanOrEqual(4);
    expect(m.frames[0]?.at).toBe(0);
    expect(m.frames.at(-1)?.at).toBe(9000);
    // Each frame left out says so, and its file is gone from the disk.
    expect(m.dropped.overCap).toBe(6);
    expect(removed).toHaveLength(6);
    const kept = m.frames.map((f) => join(DIR, f.file));
    expect(removed.some((path) => kept.includes(path))).toBe(false);
    expect(new Set(m.frames.map((f) => f.file)).size).toBe(m.frames.length);
  });

  it('keeps at most one frame per interval, and always the last of a burst', async () => {
    const h = harness();
    const rec = await LeaseRecording.start(h.deps);
    if ('string' === typeof rec) {
      throw new Error(rec);
    }
    h.frame(1, 0); // kept
    h.frame(5, 10, 10); // a burst at 10..50 ms: only its last (50) is kept, after the interval
    h.frame(1, 1000); // kept, and the burst's last frame is written before it
    h.frame(3, 1100, 20); // a final burst: its last is kept on stop
    await rec.stop();
    const m = manifestOf(h.written);
    expect(m.frames.map((f) => f.at)).toEqual([0, 50, 1000, 1140]);
    expect(m.dropped.throttled).toBe(6);
  });

  it('writes the steps of the agent as chapters, inside the recording, with no values', async () => {
    const h = harness();
    const rec = await LeaseRecording.start(h.deps);
    if ('string' === typeof rec) {
      throw new Error(rec);
    }
    await rec.stop([
      { at: 900, tool: 'reticle_act', action: 'click' },
      { at: 1000, tool: 'reticle_act', action: 'fill' },
      { at: 1000, tool: 'reticle_navigate' },
    ]);
    const m = JSON.parse(String(h.written.get(MANIFEST))) as {
      chapters: unknown[];
    };
    expect(m.chapters).toEqual([
      { at: 1000, tool: 'reticle_act', action: 'fill' },
      { at: 1000, tool: 'reticle_navigate' },
    ]);
  });
});

describe('chaptersOf: the steps in the journal, as times a viewer can jump to', () => {
  it('turns each action into a chapter at its start, and keeps only an action name', async () => {
    const session = {
      elapsed: () => 5000,
      readJournalActions: () =>
        Promise.resolve([
          {
            tool: 'reticle_act',
            args: { action: 'fill', value: 'hunter2' },
            tRange: { from: 1200, to: 1300 },
          },
          {
            tool: 'reticle_act',
            args: { action: 'Click me now, with spaces' },
            tRange: { from: 2000, to: 2100 },
          },
        ]),
    };
    const chapters = await chaptersOf(session, () => 105_000);
    expect(chapters).toEqual([
      { at: 101_200, tool: 'reticle_act', action: 'fill' },
      { at: 102_000, tool: 'reticle_act' },
    ]);
    expect(JSON.stringify(chapters)).not.toContain('hunter2');
  });

  it('a chapter carries the verdict of its step: the claim, how it came out, and the source', async () => {
    const session = {
      elapsed: () => 5000,
      readJournalActions: () =>
        Promise.resolve([
          {
            tool: 'reticle_act_and_wait',
            args: { action: 'click' },
            tRange: { from: 1200 },
            effect: { claim: 'the receipt shows', verified: 'no', source: 'src/Pay.tsx:41' },
          },
          {
            tool: 'reticle_act',
            args: { action: 'click' },
            tRange: { from: 1500 },
            effect: { dispatched: true },
          },
        ]),
    };
    const [proved, plain] = await chaptersOf(session, () => 105_000);
    expect(proved).toEqual({
      at: 101_200,
      tool: 'reticle_act_and_wait',
      action: 'click',
      verified: 'no',
      claim: 'the receipt shows',
      source: 'src/Pay.tsx:41',
    });
    expect(plain).toEqual({ at: 101_500, tool: 'reticle_act', action: 'click' });
  });

  it('no session, no chapters', async () => {
    expect(await chaptersOf(undefined, () => 0)).toEqual([]);
  });
});

describe('blurRulesOf: the CSS selectors .reticle.json says to blur in every recording', () => {
  it('reads recording.blur, a list of selectors', () => {
    expect(blurRulesOf({ blur: ['.patient-name', '[data-ssn]'] })).toEqual({
      rules: ['.patient-name', '[data-ssn]'],
      ignored: 0,
    });
  });

  it('a missing or malformed setting is no rules and never throws, and what it ignored is counted', () => {
    expect(blurRulesOf(undefined)).toEqual({ rules: [], ignored: 0 });
    expect(blurRulesOf({ blur: '.one' })).toEqual({ rules: [], ignored: 1 });
    expect(blurRulesOf({ blur: [1, '.two', ''] })).toEqual({ rules: ['.two'], ignored: 2 });
  });

  it('keeps at most 50 selectors of at most 200 characters', () => {
    const many = Array.from({ length: 60 }, (_, i) => `.r${String(i)}`);
    expect(blurRulesOf({ blur: many })).toMatchObject({ ignored: 10 });
    expect(blurRulesOf({ blur: many }).rules).toHaveLength(50);
    expect(blurRulesOf({ blur: ['x'.repeat(201)] })).toEqual({ rules: [], ignored: 1 });
  });
});

describe('LeaseRecording: the video beside the frames', () => {
  it('names the video in the manifest and the answer when one was made', async () => {
    const h = harness({
      encode: () => Promise.resolve({ video: 'recording.mp4' }),
    });
    const rec = await LeaseRecording.start(h.deps);
    if ('string' === typeof rec) {
      throw new Error(rec);
    }
    h.frame(2);
    const summary = await rec.stop();
    expect(summary).toMatchObject({ video: 'recording.mp4' });
    expect(JSON.parse(String(h.written.get(MANIFEST)))).toMatchObject({ video: 'recording.mp4' });
  });

  it('says why there is no video, and the manifest names none', async () => {
    const h = harness({
      encode: () => Promise.resolve({ videoSkipped: 'no video: ffmpeg is not installed.' }),
    });
    const rec = await LeaseRecording.start(h.deps);
    if ('string' === typeof rec) {
      throw new Error(rec);
    }
    h.frame(1);
    const summary = await rec.stop();
    expect(summary).toMatchObject({ videoSkipped: 'no video: ffmpeg is not installed.' });
    expect(
      (JSON.parse(String(h.written.get(MANIFEST))) as { video?: string }).video,
    ).toBeUndefined();
  });
});
