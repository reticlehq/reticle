import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RunAgentKind,
  RunFlowStatus,
  RunFramework,
  RunProfile,
  RunTrigger,
  ReticleDir,
  ReticleEnv,
  devServerRegistryFileName,
  type ReticleVerificationRun,
} from '@reticlehq/core';
import {
  buildVerificationRun,
  type VerificationRunInput,
} from '../../judgement/runs/artifact/build-verification-run.js';
import { ReticleRunner } from '../../judgement/runs/reticle-runner.js';
import { SessionManager } from '../../portal/session/session-manager.js';
import { FLOW_CONFLICT_CODE } from '../../memory/cloud/sync-cycle.js';
import { handleVerify } from './cli-verify.js';

vi.mock('../../portal/input/real-input.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../portal/input/real-input.js')>()),
  LaunchedRealInputProvider: class {
    async navigate(): Promise<void> {}

    async dispose(): Promise<void> {}
  },
}));

const KEY_ENV = ReticleEnv.API_KEY;
const URL_ENV = ReticleEnv.CLOUD_URL;
const STATE_DIR_ENV = ReticleEnv.STATE_DIR;
const SYNC_PATH = '/v1/sync';
const RUN_PATH = '/v1/runs';
const savedEnv = new Map<string, string | undefined>();
let server: Server;
let cloudUrl = '';
let stateDir = '';
let runPosts: string[] = [];
let syncPosts: string[] = [];
let port = 48000;
let registryPort = 5200;
let originalCwd = '';
let currentRoot = '';
let siblingRoot = '';

function projectRoot(prefix: string): string {
  return join(mkdtempSync(join(tmpdir(), prefix)), ReticleDir.ROOT);
}

function linkProject(reticleRoot: string, projectId: string): void {
  mkdirSync(reticleRoot, { recursive: true });
  writeFileSync(
    join(reticleRoot, ReticleDir.CLOUD_LINK_FILE),
    JSON.stringify({ projectId, url: cloudUrl }),
  );
  const homeRoot = join(process.env.USERPROFILE ?? process.env.HOME ?? '', ReticleDir.ROOT);
  mkdirSync(homeRoot, { recursive: true });
  const credentialsPath = join(homeRoot, 'credentials.json');
  let credentials: Record<string, string> = {};
  try {
    credentials = JSON.parse(readFileSync(credentialsPath, 'utf8')) as Record<string, string>;
  } catch {
    // The test starts with an empty credential store.
  }
  credentials[`${cloudUrl}::${projectId}`] = 'rk_test';
  writeFileSync(credentialsPath, JSON.stringify(credentials));
}

function announceProject(reticleRoot: string, projectId: string): void {
  registryPort += 1;
  writeFileSync(
    join(stateDir, devServerRegistryFileName(registryPort)),
    JSON.stringify({
      port: registryPort,
      pid: process.pid,
      root: dirname(reticleRoot),
      url: `http://localhost:${String(registryPort)}`,
      startedAt: 1,
      projectId,
    }),
  );
}

function verifyRun(): ReticleVerificationRun {
  const input: VerificationRunInput = {
    runId: 'cli-verify-final-run',
    durationMs: 1,
    profile: RunProfile.PROD_PREVIEW,
    project: {
      name: 'current-project',
      framework: RunFramework.OTHER,
      previewUrl: 'http://localhost:3000',
    },
    agent: { id: 'reticle-cli', kind: RunAgentKind.OEM_PIPELINE },
    trigger: { kind: RunTrigger.OEM },
    changedFiles: [],
    flows: [
      {
        name: 'checkout',
        status: RunFlowStatus.PASS,
        steps: 1,
        durationMs: 1,
      },
    ],
    checks: [],
    risks: [],
    evidence: { consoleErrors: [], networkAnomalies: [], stateAssertions: [], timeline: [] },
  };
  return buildVerificationRun(input, () => 1);
}

async function availablePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  if (null === address || 'string' === typeof address) {
    throw new Error('Could not allocate a test port');
  }
  const available = address.port;
  await new Promise<void>((resolve, reject) => {
    probe.close((error) => {
      if (error !== undefined) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
  return available;
}

beforeEach(async () => {
  originalCwd = process.cwd();
  for (const name of [KEY_ENV, URL_ENV, ReticleEnv.STATE_DIR, 'HOME', 'USERPROFILE']) {
    savedEnv.set(name, process.env[name]);
  }
  const home = mkdtempSync(join(tmpdir(), 'reticle-cli-verify-home-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  stateDir = mkdtempSync(join(tmpdir(), 'reticle-cli-verify-state-'));
  process.env[STATE_DIR_ENV] = stateDir;
  process.env[KEY_ENV] = 'rk_test';
  runPosts = [];
  syncPosts = [];
  registryPort = 5200;
  currentRoot = projectRoot('reticle-cli-verify-current-');
  siblingRoot = projectRoot('reticle-cli-verify-sibling-');
  process.chdir(dirname(currentRoot));

  server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', () => {
      const requestPath = String(req.url);
      if ('POST' === req.method && requestPath.startsWith(RUN_PATH)) {
        runPosts.push(body);
      }
      if ('POST' === req.method && requestPath.startsWith(SYNC_PATH)) {
        syncPosts.push(body);
      }
      let response: Record<string, unknown> = {};
      if ('POST' === req.method && requestPath.startsWith(SYNC_PATH)) {
        const requestBody = JSON.parse(body || '{}') as { runs?: unknown[]; flows?: unknown[] };
        const siblingFlow = (requestBody.flows ?? []).some((flow) =>
          JSON.stringify(flow).includes('"mine":true'),
        );
        response = {
          runs: { accepted: requestBody.runs?.length ?? 0, rejected: [] },
          ...((requestBody.flows?.length ?? 0) > 0
            ? {
                flows: {
                  accepted: siblingFlow ? 0 : (requestBody.flows?.length ?? 0),
                  rejected: siblingFlow
                    ? [
                        {
                          index: 0,
                          reason: 'saved elsewhere',
                          code: FLOW_CONFLICT_CODE,
                          current: {
                            version: 'v-theirs',
                            flow: {
                              version: 2,
                              name: 'checkout',
                              steps: [{ tool: 'reticle_act', theirs: true }],
                            },
                          },
                        },
                      ]
                    : [],
                  versions: {},
                },
              }
            : {}),
        };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(response));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  cloudUrl = `http://127.0.0.1:${String('object' === typeof address && address !== null ? address.port : 0)}`;
  process.env[URL_ENV] = cloudUrl;
  port = await availablePort();
  linkProject(currentRoot, 'current-project');
  linkProject(siblingRoot, 'sibling-project');
  announceProject(siblingRoot, 'sibling-project');

  const currentFlowDir = join(currentRoot, ReticleDir.FLOWS_SUBDIR);
  mkdirSync(currentFlowDir, { recursive: true });
  writeFileSync(
    join(currentFlowDir, 'checkout.json'),
    JSON.stringify({
      version: 2,
      name: 'checkout',
      steps: [{ tool: 'reticle_act', current: true }],
    }),
  );
  const flowDir = join(siblingRoot, ReticleDir.FLOWS_SUBDIR);
  mkdirSync(flowDir, { recursive: true });
  writeFileSync(
    join(flowDir, 'checkout.json'),
    JSON.stringify({
      version: 2,
      name: 'checkout',
      steps: [{ tool: 'reticle_act', mine: true }],
    }),
  );

  vi.spyOn(SessionManager.prototype, 'count').mockReturnValue(1);
  vi.spyOn(ReticleRunner.prototype, 'verify').mockResolvedValue(verifyRun());
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  for (const [name, value] of savedEnv) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('one-shot verify exit sync', () => {
  it('uploads the final run without syncing a sibling project', async () => {
    const exited = new Promise<number>((resolve) => {
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        resolve(code ?? 0);
        return undefined as never;
      }) as never);
    });

    handleVerify({
      url: 'http://localhost:3000',
      headless: true,
      timeoutMs: 1000,
      port,
    });

    await expect(exited).resolves.toBe(0);

    expect(runPosts.some((body) => body.includes('"runId":"cli-verify-final-run"'))).toBe(true);
    expect(syncPosts.some((body) => body.includes('"runId":"cli-verify-final-run"'))).toBe(true);
    const flowDir = join(siblingRoot, ReticleDir.FLOWS_SUBDIR);
    expect(existsSync(join(flowDir, 'checkout-conflict-1.json'))).toBe(false);
    expect(readFileSync(join(flowDir, 'checkout.json'), 'utf8')).toContain('"mine":true');
  }, 15_000);
});
