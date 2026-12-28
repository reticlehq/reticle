/**
 * A replayed step's screenshot shows the page when that step ended, not after the next step (#2793).
 */
import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ActionType,
  QueryBy,
  ReplayStatus,
  ReticleCommand,
  ReticleTool,
  type CommandResult,
  type FlowReplayResult,
} from '@reticlehq/core';
import { shotsLanded } from '@/judgement/runs/artifact/run-store.js';
import { driveRunId } from '@/judgement/runs/drive-run.js';
import { removeTempDir } from '@/machine/temp-dir.js';
import { BaselineStore } from '@/memory/project/baselines.js';
import { createNodeFileSystem } from '@/memory/project/fs/fs-port.js';
import { ProjectStore } from '@/memory/project/project-store.js';
import type { Session } from '@/portal/session/session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';
import { TOOLS, type ToolDeps } from '@/surface/tools/tools.js';
import { FlowStore } from './flows.js';
import { RecordingStore, type RecordedStep } from './recording/tape/recordings.js';
import { AnnotationStore } from './stores/annotation-store.js';

/** How long the page takes to draw itself: longer than a step's own work. */
const DRAW_MS = 150;
const SESSION_ID = 'replay-shot-moment';
const FLOW = 'three-clicks';
const clock = { now: (): number => 1234 };

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => removeTempDir(d)));
});

/** Where `pictureOf` keeps the page's state. */
const STATE_AT = 20;

/** The smallest JPEG the capture accepts (8 by 6), with the page's state in its last component. */
function pictureOf(state: number): Uint8Array {
  const header = 'ffd8ffc000110800060008030122000211010311';
  return new Uint8Array([...Buffer.from(header, 'hex'), state, 0xff, 0xd9]);
}

/** A page whose state is the number of clicks so far, and which takes time to draw itself. */
function countingSession(root: string): Partial<Session> {
  let clicks = 0;
  const answer = (result: unknown): CommandResult => ({
    kind: 'command_result',
    id: 'c',
    ok: true,
    result,
  });
  return {
    id: SESSION_ID,
    url: 'http://localhost:4312/',
    artifactRoot: root,
    isEnded: () => false,
    elapsed: () => 0,
    eventsSince: () => [],
    onEvent: () => () => undefined,
    command: async (name: string): Promise<CommandResult> => {
      if (ReticleCommand.RENDER === name) {
        await new Promise((r) => setTimeout(r, DRAW_MS));
        const chunk = Buffer.from(pictureOf(clicks)).toString('base64');
        return answer({ ok: true, width: 8, height: 6, chunks: [chunk] });
      }
      if (ReticleCommand.ACT === name) {
        clicks += 1;
      }
      return answer(ReticleCommand.QUERY === name ? { elements: [{ ref: 'e1' }] } : {});
    },
  };
}

it("shows each replayed step's page before the next step changed it", async () => {
  const root = await mkdtemp(join(tmpdir(), 'replay-shot-moment-'));
  dirs.push(root);
  const fs = createNodeFileSystem();
  const session = countingSession(root);
  const sessions: Partial<SessionManager> = { resolve: () => session as Session };
  const flows = new FlowStore(fs, root, clock);
  const click: RecordedStep = {
    tool: ReticleTool.ACT,
    stable: true,
    args: { by: QueryBy.TESTID, value: 'go', action: ActionType.CLICK, args: {} },
  };
  await flows.save({ name: FLOW, version: 1, steps: [click, click, click] });
  const deps: ToolDeps = {
    sessions: sessions as SessionManager,
    baselines: new BaselineStore(),
    recordings: new RecordingStore(),
    flows,
    project: new ProjectStore(fs, root, clock),
    annotations: new AnnotationStore(),
    fs,
    reticleRoot: root,
    now: clock.now,
  };
  const replay = TOOLS.find((t) => t.name === ReticleTool.FLOW_REPLAY);
  if (replay === undefined) {
    throw new Error('no flow_replay tool');
  }

  const result = (await replay.handler(deps, { flowName: FLOW })) as FlowReplayResult;
  await shotsLanded(root, driveRunId(SESSION_ID));

  expect(result.status).toBe(ReplayStatus.OK);
  const shown = await Promise.all(
    result.steps.map(async ({ screenshot }) => {
      if (screenshot === undefined || !('path' in screenshot)) {
        return screenshot;
      }
      return new Uint8Array(await readFile(screenshot.path))[STATE_AT];
    }),
  );
  expect(shown).toEqual([1, 2, 3]);
});
