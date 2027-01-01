/**
 * `reticle drive` with no daemon and a self-booting `reticle verify` run through `start()`, which
 * never ran a sync cycle. Their runs, flows and screenshots waited on disk for a later daemon or a
 * `reticle sync` that nobody typed. `close()` now sends one bounded cycle, and only for a linked root.
 */
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { devServerRegistryFileName, ReticleDir, ReticleEnv } from '@reticlehq/core';
import { start } from './index.js';
import { PAIRING_TOKEN_DIR_ENV } from './portal/bridge/pairing-token.js';
import { FLOW_CONFLICT_CODE } from './memory/cloud/sync-cycle.js';

const KEY_ENV = 'RETICLE_API_KEY';
const URL_ENV = 'RETICLE_CLOUD_URL';
const HOME_ENV = 'HOME';
const USERPROFILE_ENV = 'USERPROFILE';
const STATE_DIR_ENV = ReticleEnv.STATE_DIR;
const SYNC_PATH = '/v1/sync';
const saved = new Map<string, string | undefined>();
let server: Server;
let hits = 0;
let syncPosts: string[] = [];
let cloudUrl = '';
let stateDir = '';
let port = 8700;
let registryPort = 5200;

beforeEach(async () => {
  for (const name of [
    KEY_ENV,
    URL_ENV,
    HOME_ENV,
    USERPROFILE_ENV,
    STATE_DIR_ENV,
    PAIRING_TOKEN_DIR_ENV,
  ])
    saved.set(name, process.env[name]);
  const home = mkdtempSync(join(tmpdir(), 'reticle-exit-sync-home-'));
  process.env[HOME_ENV] = home;
  process.env[USERPROFILE_ENV] = home;
  delete process.env[KEY_ENV];
  delete process.env[URL_ENV];
  stateDir = mkdtempSync(join(tmpdir(), 'reticle-exit-sync-state-'));
  process.env[STATE_DIR_ENV] = stateDir;
  process.env[PAIRING_TOKEN_DIR_ENV] = join(home, 'token');
  hits = 0;
  syncPosts = [];
  registryPort = 5200;
  server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', () => {
      if (String(req.url).startsWith(SYNC_PATH)) hits += 1;
      if ('POST' === req.method && String(req.url).startsWith(SYNC_PATH)) {
        syncPosts.push(body);
      }
      const requestBody = JSON.parse(body || '{}') as { runs?: unknown[]; flows?: unknown[] };
      const response =
        'POST' === req.method
          ? {
              runs: { accepted: requestBody.runs?.length ?? 0, rejected: [] },
              ...((requestBody.flows?.length ?? 0) > 0
                ? {
                    flows: {
                      accepted: 0,
                      rejected: [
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
                      ],
                      versions: {},
                    },
                  }
                : {}),
            }
          : {};
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(response));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  cloudUrl = `http://127.0.0.1:${String('object' === typeof address && address !== null ? address.port : 0)}`;
});

afterEach(async () => {
  for (const [name, value] of saved)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function projectRoot(prefix: string): string {
  return join(mkdtempSync(join(tmpdir(), prefix)), ReticleDir.ROOT);
}

function linkProject(reticleRoot: string, projectId: string): void {
  mkdirSync(reticleRoot, { recursive: true });
  writeFileSync(
    join(reticleRoot, ReticleDir.CLOUD_LINK_FILE),
    JSON.stringify({ projectId, url: cloudUrl }),
  );
  const reticleHome = join(
    process.env[USERPROFILE_ENV] ?? process.env[HOME_ENV] ?? '',
    ReticleDir.ROOT,
  );
  mkdirSync(reticleHome, { recursive: true });
  const credentialPath = join(reticleHome, 'credentials.json');
  let credentials: Record<string, string> = {};
  try {
    credentials = JSON.parse(readFileSync(credentialPath, 'utf8')) as Record<string, string>;
  } catch {
    // The test starts with an empty credential store.
  }
  credentials[`${cloudUrl}::${projectId}`] = 'rk_test';
  writeFileSync(credentialPath, JSON.stringify(credentials));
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

async function startAndClose(syncOtherRoots?: false, runId?: string): Promise<void> {
  port += 1;
  const reticleRoot = projectRoot('reticle-exit-sync-');
  if (runId !== undefined) {
    const runsDir = join(reticleRoot, ReticleDir.RUNS_SUBDIR);
    mkdirSync(runsDir, { recursive: true });
    writeFileSync(join(runsDir, `${runId}.json`), JSON.stringify({ runId }));
  }
  const options = {
    port,
    mcp: false,
    reticleRoot,
    pairingTokenDir: join(reticleRoot, 'token'),
    ...(false === syncOtherRoots ? { syncOtherRoots: false } : {}),
  };
  const running = await start(options);
  await running.close();
}

describe('start() sends one sync cycle on close', () => {
  it('reaches the cloud when the folder is linked', async () => {
    process.env[KEY_ENV] = 'rk_test';
    process.env[URL_ENV] = cloudUrl;
    await startAndClose();
    expect(hits).toBeGreaterThan(0);
  });

  it('sends nothing when the folder is not linked', async () => {
    delete process.env[KEY_ENV];
    process.env[URL_ENV] = cloudUrl;
    await startAndClose();
    expect(hits).toBe(0);
  });

  it('does not write a conflict copy into a sibling checkout during one-shot verify shutdown', async () => {
    process.env[KEY_ENV] = 'rk_test';
    process.env[URL_ENV] = cloudUrl;
    const siblingRoot = projectRoot('reticle-exit-sync-sibling-');
    linkProject(siblingRoot, 'sibling-project');
    announceProject(siblingRoot, 'sibling-project');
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

    await startAndClose(false, 'verify-run');

    expect(syncPosts.some((body) => body.includes('"runId":"verify-run"'))).toBe(true);
    expect(existsSync(join(flowDir, 'checkout-conflict-1.json'))).toBe(false);
    expect(readFileSync(join(flowDir, 'checkout.json'), 'utf8')).toContain('"mine":true');
  });
});
