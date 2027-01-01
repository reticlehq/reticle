import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import {
  RETICLE_CAPTURE_FILE_PREFIX,
  COMPUTER_RUNTIME,
  ReticleCommand,
  ReticleTool,
  STEP_SCREENSHOT,
  ScreenshotSource,
} from '@reticlehq/core';
import { removeTempDir } from '@/machine/temp-dir.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import { withShotRun } from '@/judgement/runs/default-run-id.js';
import { driveRunId } from '@/judgement/runs/drive-run.js';
import type { ToolDeps } from '@/surface/tools/tool-kit.js';
import { readStepShots, shotsLanded } from '@/judgement/runs/artifact/run-store.js';
import { FRAME, filmNow, jpegSize, stopFilming, takeStepShot } from './step-shots.js';

/**
 * Every action leaves a picture of the page the moment its outcome was decided. The agent is handed
 * a PATH at once — never the image, and never a wait for the disk — and the file lands right after.
 */

/** The smallest JPEG `jpegSize` can read: SOI, one SOF0 frame header, EOI. */
function fakeJpeg(width: number, height: number, tag = 0): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x03,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    tag,
    0xff,
    0xd9,
  ]);
}

/** A complete PNG of one colour, as a desktop shell writes it. */
function solidPng(width: number, height: number): Uint8Array {
  const png = new PNG({ width, height });
  png.data.fill(255);
  return new Uint8Array(PNG.sync.write(png));
}

const dirs: string[] = [];
let tabs = 0;
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => removeTempDir(d)));
});

interface Fakes {
  render?: () => unknown;
  browser?: () => Uint8Array | undefined;
  /** Page SDK version, when the test is about a page older than this daemon. */
  sdkVersion?: string;
  /** What a leased-tab capture failed with, when this daemon drives the tab. */
  leaseError?: string;
  /** The commands the page declared when it connected. Absent: an SDK too old to say. */
  commands?: string[];
  /** The PNG file a desktop shell's `capture` answers with. */
  capturePath?: string;
  /** The runtime the session reported: a computer realm, for one. */
  runtime?: string;
  /** Holds every `render` until it settles: a page that is slow to draw itself. */
  renderGate?: Promise<void>;
}

async function setup(
  fakes: Fakes,
): Promise<{ deps: ToolDeps; root: string; sessionId: string; sent: string[] }> {
  const root = await mkdtemp(join(tmpdir(), 'step-shots-'));
  dirs.push(root);
  tabs += 1;
  const sessionId = `s${String(tabs)}`;
  const sent: string[] = [];
  const session = {
    id: sessionId,
    url: 'http://localhost:5173/',
    artifactRoot: root,
    isEnded: () => false,
    ...(fakes.sdkVersion === undefined ? {} : { sdkVersion: fakes.sdkVersion }),
    ...(fakes.commands === undefined ? {} : { commands: fakes.commands }),
    ...(fakes.runtime === undefined ? {} : { runtime: fakes.runtime }),
    command: (name: string) => {
      sent.push(name);
      if (name === ReticleCommand.CAPTURE && fakes.capturePath !== undefined) {
        return Promise.resolve({ ok: true, result: { ok: true, path: fakes.capturePath } });
      }
      if (name !== ReticleCommand.RENDER) {
        return Promise.resolve({ ok: false, error: 'no' });
      }
      const result = fakes.render?.();
      const answer =
        result === undefined
          ? { ok: false, error: 'page does not serve render' }
          : { ok: true, result };
      return (fakes.renderGate ?? Promise.resolve()).then(() => answer);
    },
  };
  const deps = {
    fs: createNodeFileSystem(),
    reticleRoot: root,
    sessions: { resolve: () => session },
    ...(fakes.browser === undefined
      ? {}
      : {
          realInput: {
            isAvailableFor: () => Promise.resolve(true),
            screenshot: () => Promise.resolve(fakes.browser?.()),
          },
        }),
    ...(fakes.leaseError === undefined
      ? {}
      : {
          pool: {
            screenshotLease: () => Promise.resolve(undefined),
            leaseCaptureError: () => fakes.leaseError,
            leasedSessionIds: () => [],
          },
        }),
  } as unknown as ToolDeps;
  return { deps, root, sessionId, sent };
}

const rendered = (bytes: Uint8Array) => () => ({
  ok: true,
  width: 8,
  height: 6,
  chunks: [Buffer.from(bytes).toString('base64')],
});

const limitations =
  'Rendered screenshots omit cross-origin images, canvas pixels and shadow roots. Images that are not ready or exceed the size limit can also be missing.';

describe('takeStepShot', () => {
  it('names the path at once, then lands the file and its record under the drive run', async () => {
    const image = fakeJpeg(8, 6);
    const { deps, root, sessionId } = await setup({ render: rendered(image) });

    const shot = await takeStepShot(deps, sessionId, 'reticle_act');

    expect(shot).toEqual({
      path: join(root, 'visual', 'runs', driveRunId(sessionId), '0001-act.jpg'),
      source: ScreenshotSource.RENDERED,
      limitations,
    });
    await shotsLanded(root, driveRunId(sessionId));
    expect(new Uint8Array(await readFile('path' in shot ? shot.path : ''))).toEqual(image);
    expect(await readStepShots(deps.fs, root, driveRunId(sessionId))).toEqual([
      {
        seq: 1,
        file: '0001-act.jpg',
        tool: 'reticle_act',
        source: ScreenshotSource.RENDERED,
        limitations,
        width: 8,
        height: 6,
        sha256: createHash('sha256').update(image).digest('hex'),
      },
    ]);
  });

  it("names the action a verdict's picture was taken for, so the run can pair it", async () => {
    const { deps, root, sessionId } = await setup({ render: rendered(fakeJpeg(8, 6)) });
    Object.assign(deps.sessions.resolve(sessionId), { lastActionId: 'a7' });

    await takeStepShot(deps, sessionId, 'reticle_assert', { verdict: true });
    await shotsLanded(root, driveRunId(sessionId));

    const [shot] = await readStepShots(deps.fs, root, driveRunId(sessionId));
    expect(shot).toMatchObject({ verdict: true, actionId: 'a7' });
  });

  it('takes a real browser screenshot when the tab has one, and numbers each step', async () => {
    const { deps, root, sessionId } = await setup({
      browser: () => fakeJpeg(1280, 720),
      render: rendered(fakeJpeg(8, 6)),
    });

    const first = await takeStepShot(deps, sessionId, 'reticle_act_and_wait');
    const second = await takeStepShot(deps, sessionId, 'reticle_assert');

    expect(first).toMatchObject({ source: ScreenshotSource.BROWSER });
    expect('path' in second ? second.path.endsWith('0002-assert.jpg') : false).toBe(true);
    await shotsLanded(root, driveRunId(sessionId));
    const shots = await readStepShots(deps.fs, root, driveRunId(sessionId));
    expect(shots.map((s) => [s.file, s.width, s.height])).toEqual([
      ['0001-act_and_wait.jpg', 1280, 720],
      ['0002-assert.jpg', 1280, 720],
    ]);
  });

  it('falls back to drawing the page when the browser capture fails, and records which', async () => {
    const { deps, root, sessionId } = await setup({
      browser: () => undefined,
      render: rendered(fakeJpeg(8, 6)),
    });

    await takeStepShot(deps, sessionId, 'reticle_act');
    await shotsLanded(root, driveRunId(sessionId));

    const [shot] = await readStepShots(deps.fs, root, driveRunId(sessionId));
    expect(shot?.source).toBe(ScreenshotSource.RENDERED);
    // The next prediction follows what actually worked.
    expect(await takeStepShot(deps, sessionId, 'reticle_act')).toMatchObject({
      source: ScreenshotSource.RENDERED,
    });
  });

  /*
   * From a persona drive: the first recorded act had no screenshot — its path was named, but the
   * file never landed (shots.jsonl started at 2). The first capture of a tab is the one nothing has
   * vouched for yet (the in-page renderer loads on first use), so it is waited for, tried again
   * once, and the answer is a path that landed or the reason it did not.
   */
  it('makes the first capture of a fresh tab land, trying again once', async () => {
    let calls = 0;
    const image = fakeJpeg(8, 6);
    const { deps, root, sessionId } = await setup({
      render: () => {
        calls += 1;
        return 1 === calls ? undefined : rendered(image)();
      },
    });
    const first = await takeStepShot(deps, sessionId, 'reticle_act');
    expect(first).toMatchObject({ source: ScreenshotSource.RENDERED });
    expect(new Uint8Array(await readFile('path' in first ? first.path : ''))).toEqual(image);
    expect((await readStepShots(deps.fs, root, driveRunId(sessionId))).map((s) => s.seq)).toEqual([
      1,
    ]);
  });

  // #2429: a path without `pending` promises a file that is on disk. A write that failed named one.
  it('says why, and names no path, when the first capture of a tab could not be written', async () => {
    const { deps, sessionId } = await setup({ render: rendered(fakeJpeg(8, 6)) });
    const fs = deps.fs;
    const failing = {
      ...fs,
      mkdir: fs.mkdir.bind(fs),
      writeFileBytes: () => Promise.reject(new Error('EACCES: permission denied')),
    } as unknown as ToolDeps['fs'];
    const shot = await takeStepShot({ ...deps, fs: failing }, sessionId, 'reticle_assert');
    expect(shot).not.toHaveProperty('path');
    expect(shot).toMatchObject({
      error: expect.stringContaining('could not be written') as unknown,
    });
    expect(JSON.stringify(shot)).toContain('EACCES');
  });

  it('names an old page SDK, and keeps the reason a lease capture failed', async () => {
    const { deps, sessionId } = await setup({ sdkVersion: '3.6.2', leaseError: 'renderer busy' });

    const shot = await takeStepShot(deps, sessionId, 'reticle_assert');
    const error = 'error' in shot ? shot.error : '';

    expect(error).toContain('3.6.2');
    expect(error).toContain('reticle update');
    expect(error).toContain('renderer busy');
  });

  it('does not ask a page SDK older than render to draw itself', async () => {
    const { deps, sessionId, sent } = await setup({
      sdkVersion: '3.6.2',
      render: rendered(fakeJpeg(8, 6)),
    });

    const shot = await takeStepShot(deps, sessionId, 'reticle_assert');
    const error = 'error' in shot ? shot.error : '';

    expect(sent).toEqual([]);
    expect(error).toContain('needs page SDK 3.7.0 or newer');
    expect(error).toContain('reticle update');
  });

  it('still asks a page SDK 3.7.0 that declares no commands to render', async () => {
    const { deps, sessionId, sent } = await setup({
      sdkVersion: '3.7.0',
      render: rendered(fakeJpeg(8, 6)),
    });

    const shot = await takeStepShot(deps, sessionId, 'reticle_assert');

    expect(shot).toMatchObject({ source: ScreenshotSource.RENDERED });
    expect(sent).toEqual([ReticleCommand.RENDER]);
  });

  it('asks for render when the page declares it', async () => {
    const image = fakeJpeg(8, 6);
    const { deps, sessionId, sent } = await setup({
      render: rendered(image),
      commands: [ReticleCommand.SNAPSHOT, ReticleCommand.CAPTURE, ReticleCommand.RENDER],
    });

    const shot = await takeStepShot(deps, sessionId, 'reticle_act');

    expect(shot).toMatchObject({ source: ScreenshotSource.RENDERED });
    expect(sent).toEqual([ReticleCommand.RENDER]);
  });

  it('asks an older page for its capture command when it declares no render', async () => {
    // An SDK before 3.7 has no `render`. It declares `capture`, which a desktop shell answers with
    // a PNG of its own window.
    const dir = await mkdtemp(join(tmpdir(), RETICLE_CAPTURE_FILE_PREFIX));
    dirs.push(dir);
    const capturePath = join(dir, `${RETICLE_CAPTURE_FILE_PREFIX}shot.png`);
    const png = solidPng(7, 5);
    await writeFile(capturePath, png);
    const { deps, root, sessionId, sent } = await setup({
      sdkVersion: '3.6.0',
      commands: [ReticleCommand.SNAPSHOT, ReticleCommand.CAPTURE],
      capturePath,
    });

    const shot = await takeStepShot(deps, sessionId, 'reticle_assert');

    expect(sent).toEqual([ReticleCommand.CAPTURE]);
    expect(shot).toEqual({
      path: join(root, 'visual', 'runs', driveRunId(sessionId), '0001-assert.png'),
      source: ScreenshotSource.BROWSER,
    });
    expect(new Uint8Array(await readFile('path' in shot ? shot.path : ''))).toEqual(png);
    expect(await readStepShots(deps.fs, root, driveRunId(sessionId))).toMatchObject([
      { file: '0001-assert.png', width: 7, height: 5 },
    ]);
  });

  // The pictures of a computer session said "source": "browser". No browser took them: the computer
  // realm took a picture of the application's window.
  it('names the desktop as the source of a picture of a computer session', async () => {
    const dir = await mkdtemp(join(tmpdir(), RETICLE_CAPTURE_FILE_PREFIX));
    dirs.push(dir);
    const capturePath = join(dir, `${RETICLE_CAPTURE_FILE_PREFIX}finder.png`);
    await writeFile(capturePath, solidPng(4, 3));
    const { deps, root, sessionId } = await setup({
      commands: [ReticleCommand.SNAPSHOT, ReticleCommand.CAPTURE],
      capturePath,
      runtime: COMPUTER_RUNTIME,
    });

    const shot = await takeStepShot(deps, sessionId, 'reticle_act');

    expect(shot).toMatchObject({ source: 'desktop' });
    expect(await readStepShots(deps.fs, root, driveRunId(sessionId))).toMatchObject([
      { file: '0001-act.png', source: 'desktop' },
    ]);
  });

  it('names the update at once, and sends nothing, when the page declares no capture command', async () => {
    const { deps, sessionId, sent } = await setup({
      sdkVersion: '3.0.0',
      commands: [ReticleCommand.SNAPSHOT, ReticleCommand.MATCH],
    });

    const shot = await takeStepShot(deps, sessionId, 'reticle_assert');
    const error = 'error' in shot ? shot.error : '';

    expect(sent).toEqual([]);
    expect(error).toContain('3.0.0');
    expect(error).toContain('reticle update');
  });

  it('says why when no picture could be taken, rather than leaving the field out', async () => {
    const { deps, root, sessionId } = await setup({});

    // The first capture of a tab is waited for, so its answer is the reason already.
    const first = await takeStepShot(deps, sessionId, 'reticle_act');
    expect('error' in first ? first.error : '').toContain('render');
    await shotsLanded(root, driveRunId(sessionId));

    // Nothing worked last time, so this one waits for the capture and reports what happened.
    const answer = await takeStepShot(deps, sessionId, 'reticle_act');
    expect('error' in answer ? answer.error : '').toContain('render');
    expect(await readStepShots(deps.fs, root, driveRunId(sessionId))).toEqual([]);
  });

  it('sets pending: true on the fast path so callers know the file may not be on disk yet', async () => {
    // The first capture is always waited for. On subsequent captures the path is returned while
    // the write is still in flight — pending: true signals that the file may not exist yet.
    const { deps, sessionId } = await setup({ render: rendered(fakeJpeg(8, 6)) });

    // First capture: no prior source vouched for, so the file lands before the result returns.
    const first = await takeStepShot(deps, sessionId, 'reticle_act');
    expect('pending' in first ? first.pending : undefined).toBeUndefined();

    // Second capture: prediction kicks in (fast path), so the result returns before the file lands.
    const second = await takeStepShot(deps, sessionId, 'reticle_act');
    expect('path' in second && second.pending).toBe(true);
    expect(second).toMatchObject({ limitations });
  });

  it('names the picture it took, not the one it expected, when it waits until it is taken', async () => {
    const dir = await mkdtemp(join(tmpdir(), RETICLE_CAPTURE_FILE_PREFIX));
    dirs.push(dir);
    const capturePath = join(dir, `${RETICLE_CAPTURE_FILE_PREFIX}1.png`);
    await writeFile(capturePath, solidPng(8, 6));
    let looks = 0;
    const { deps, sessionId } = await setup({
      // The browser answers the first look only. The next picture comes from the desktop shell.
      browser: () => (1 === ++looks ? fakeJpeg(8, 6) : undefined),
      commands: [ReticleCommand.CAPTURE],
      capturePath,
      runtime: COMPUTER_RUNTIME,
    });
    expect(await takeStepShot(deps, sessionId, 'reticle_act')).toMatchObject({
      source: ScreenshotSource.BROWSER,
    });

    const shot = await takeStepShot(deps, sessionId, 'reticle_act', { untilTaken: true });

    expect(shot).toMatchObject({ source: ScreenshotSource.DESKTOP, pending: true });
    expect('path' in shot ? shot.path : '').toMatch(/0002-act\.png$/);
  });

  // Seen in CI (#2872): a suite replay that took 11 s took 43 s and then timed out. Each replayed
  // step waits until its picture is taken (#2801), and a page slow to draw itself held a step for as
  // long as its render command took. The wait is bounded; past it the step goes on, and the shot says
  // that it may show a later step.
  it('does not hold a replayed step past the bound when the picture is slow, and says so', async () => {
    const fakes = { render: rendered(fakeJpeg(8, 6)) } as {
      render: () => unknown;
      renderGate?: Promise<void>;
    };
    const { deps, sessionId } = await setup(fakes);
    // The first picture of a tab is waited for in full; it also proves that the page draws.
    expect(await takeStepShot(deps, sessionId, 'reticle_replay')).toMatchObject({
      source: ScreenshotSource.RENDERED,
    });
    fakes.renderGate = new Promise<void>(() => undefined);

    const shot = await takeStepShot(deps, sessionId, 'reticle_replay', {
      untilTaken: true,
      untilTakenMs: 20,
    });

    expect(shot).toMatchObject({ pending: true, takenLate: true });
  });

  it('files a replay step under the run being verified, with the step it belongs to', async () => {
    const { deps, root, sessionId } = await setup({ render: rendered(fakeJpeg(8, 6)) });

    const shot = await withShotRun('run-1', () =>
      takeStepShot(deps, sessionId, 'reticle_replay', { step: 'checkout#2' }),
    );

    expect(shot).toMatchObject({ path: join(root, 'visual', 'runs', 'run-1', '0001-replay.jpg') });
    await shotsLanded(root, 'run-1');
    expect(await readStepShots(deps.fs, root, 'run-1')).toMatchObject([{ step: 'checkout#2' }]);
  });

  it('at the per-run limit, says what still works and where pictures come from next', async () => {
    const { deps, root, sessionId } = await setup({ render: rendered(fakeJpeg(8, 6)) });
    // A run that already holds the most one run keeps.
    const full = join(root, 'visual', 'runs', driveRunId(sessionId));
    await mkdir(full, { recursive: true });
    await writeFile(
      join(full, STEP_SCREENSHOT.MANIFEST_FILE),
      `${JSON.stringify({ seq: STEP_SCREENSHOT.MAX_PER_RUN })}\n`,
    );

    const refused = await takeStepShot(deps, sessionId, 'reticle_act');

    const error = 'error' in refused ? refused.error : '';
    expect(error).toContain(`already holds ${String(STEP_SCREENSHOT.MAX_PER_RUN)}`);
    expect(error).toContain('still give verdicts');
    expect(error).toContain(ReticleTool.FLOW_REPLAY);
    // It never sends the agent to end its session: an end is final, mid-drive.
    expect(error).not.toContain('"end"');
    // What the text promises: a replay gets its own run, from its first picture.
    const replayed = await withShotRun('run-replay', () =>
      takeStepShot(deps, sessionId, 'reticle_replay'),
    );
    expect(replayed).toMatchObject({
      path: join(root, 'visual', 'runs', 'run-replay', '0001-replay.jpg'),
    });
  });
});

describe('jpegSize', () => {
  it('reads the frame size, and refuses bytes that are not a JPEG', () => {
    expect(jpegSize(fakeJpeg(1600, 900))).toEqual({ width: 1600, height: 900 });
    expect(jpegSize(new Uint8Array([1, 2, 3]))).toBeUndefined();
  });
});

/**
 * A run had a picture per step and nothing between them, so the cloud replay jumped from one step
 * to the next. A tab Reticle drives is now filmed about once a second into the same run, as `frame`
 * shots, and a frame budget keeps a long run under the platform's per-run limit.
 */
/** Hundreds of real file writes: a generous ceiling for a slow runner, never a duration assertion. */
const FRAME_BUDGET_TIMEOUT_MS = 60_000;

describe('frames between steps', () => {
  // A film also ticks itself every FRAME.EVERY_MS. On a slow runner that tick fired inside a test:
  // the test's own filmNow found the film busy and filmed nothing, and the tick used up a fake
  // image, so a Windows run saw one frame where two were due. Each test here drives filmNow
  // itself, so the interval is faked and never fires on its own.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });
  afterEach(() => {
    for (let i = 0; i <= tabs; i += 1) {
      stopFilming(`s${String(i)}`);
    }
    vi.useRealTimers();
  });

  it('films a driven tab into the run of its last step, and skips a page that did not change', async () => {
    let n = 0;
    const { deps, root, sessionId } = await setup({
      browser: () => fakeJpeg(8, 6, Math.floor(n++ / 2)),
    });
    await takeStepShot(deps, sessionId, 'reticle_act');
    await filmNow(sessionId);
    await filmNow(sessionId);
    await filmNow(sessionId);
    await shotsLanded(root, driveRunId(sessionId));
    const shots = await readStepShots(deps.fs, root, driveRunId(sessionId));
    expect(shots.map((s) => s.tool)).toEqual(['reticle_act', FRAME.TOOL, FRAME.TOOL]);
    expect(shots.map((s) => s.file)).toEqual(['0001-act.jpg', '0002-frame.jpg', '0003-frame.jpg']);
  });

  // A blinking caret made every tick a "new" frame: 16 frames held 2 distinct images.
  it('keeps a page that flips between two looks once per look, not once per tick', async () => {
    let n = 0;
    const { deps, root, sessionId } = await setup({ browser: () => fakeJpeg(8, 6, n++ % 2) });
    await takeStepShot(deps, sessionId, 'reticle_act');
    for (let i = 0; i < 20; i += 1) {
      await filmNow(sessionId);
    }
    await shotsLanded(root, driveRunId(sessionId));
    const shots = await readStepShots(deps.fs, root, driveRunId(sessionId));
    expect(shots.filter((s) => FRAME.TOOL === s.tool).length).toBeLessThanOrEqual(2);
  });

  // An unchanged page was captured every second for the life of the session, then thrown away.
  it('captures an unchanged page less and less often', async () => {
    let captures = 0;
    const { deps, sessionId } = await setup({
      browser: () => {
        captures += 1;
        return fakeJpeg(8, 6, 1);
      },
    });
    await takeStepShot(deps, sessionId, 'reticle_act');
    const afterStep = captures;
    for (let i = 0; i < 64; i += 1) {
      await filmNow(sessionId);
    }
    expect(captures - afterStep).toBeLessThanOrEqual(8);
  });

  it('films nothing on a tab Reticle does not drive', async () => {
    const { deps, root, sessionId } = await setup({ render: rendered(fakeJpeg(8, 6)) });
    await takeStepShot(deps, sessionId, 'reticle_act');
    await filmNow(sessionId);
    await shotsLanded(root, driveRunId(sessionId));
    const shots = await readStepShots(deps.fs, root, driveRunId(sessionId));
    expect(shots.map((s) => s.tool)).toEqual(['reticle_act']);
  });

  it(
    'keeps at most the frame budget in one run, and the steps still get their pictures',
    async () => {
      let n = 0;
      const { deps, root, sessionId } = await setup({ browser: () => fakeJpeg(8, 6, n++ % 250) });
      await takeStepShot(deps, sessionId, 'reticle_act');
      for (let i = 0; i < 2_000; i += 1) {
        await filmNow(sessionId);
      }
      await takeStepShot(deps, sessionId, 'reticle_act');
      await shotsLanded(root, driveRunId(sessionId));
      const shots = await readStepShots(deps.fs, root, driveRunId(sessionId));
      expect(shots.filter((s) => FRAME.TOOL === s.tool)).toHaveLength(FRAME.MAX_PER_RUN);
      expect(shots.filter((s) => 'reticle_act' === s.tool)).toHaveLength(2);
    },
    FRAME_BUDGET_TIMEOUT_MS,
  );
});
