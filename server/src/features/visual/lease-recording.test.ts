import { describe, expect, it } from 'vitest';
import {
  LeaseRecording,
  RECORDING_LIMITS,
  type RecordingCast,
  type RecordingDeps,
} from './lease-recording.js';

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
    dir: '/p/.reticle/recordings/r1',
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
  JSON.parse(String(written.get('/p/.reticle/recordings/r1/manifest.json'))) as {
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
    expect(summary).toMatchObject({ frames: 3, dir: '/p/.reticle/recordings/r1' });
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

  it('stops keeping frames at the cap, and says how many it dropped', async () => {
    const h = harness();
    const rec = await LeaseRecording.start({ ...h.deps, maxFrames: 2 });
    if ('string' === typeof rec) {
      throw new Error(rec);
    }
    h.frame(5);
    await rec.stop();
    const m = manifestOf(h.written);
    expect(m.frames).toHaveLength(2);
    expect(m.dropped.overCap).toBe(3);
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
});
