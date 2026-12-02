// Per-client MCP compatibility: is the entry `init` or `setup` writes for this client actually RUNNABLE?
//
//   node apps/e2e/client-compat.mjs [--only cursor] [--json <path>] [--emit-dir <dir>]
//
// The release matrix needs one fact per client: does Reticle work there. That splits cleanly into a
// half a machine can check and a half it cannot, and conflating them is how a matrix becomes
// decoration.
//
//   MACHINE-CHECKABLE (this script). init/setup writes a config at the path the client documents,
//   in the shape that client parses, and the command inside it — extracted exactly the way the
//   client would extract it — starts and speaks MCP. That is the half that actually breaks: a
//   `{command, args}` entry written into OpenCode's `mcp` key is well-formed JSON that will never
//   run.
//
//   NOT MACHINE-CHECKABLE HERE. Whether the client READS that path and key at all. Nothing short of
//   running the real client proves that, and the clients are GUI apps or need credentials. That is
//   the submitted half of the matrix — see docs/matrix/README.md.
//
// So a green from this script is precisely "we wrote something runnable in the documented place",
// never "this client works". Saying the stronger thing is the failure this file is shaped to avoid.
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, release as osRelease } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MCP_CLIENTS,
  ConfigFormat,
  mergeClientConfig,
  ClientMergeStatus,
  clientSnippet,
} from '../../init/dist/register/mcp-clients.js';
import {
  AGENT_CLIENTS,
  AgentAction,
  AgentConfidence,
  joinFor,
  planAgentConfigs,
  platformKey,
} from '../../server/dist/command/setup/agent-configs.js';
import { applyAgentPlan } from '../../server/dist/command/setup/agent-writer.js';
import { freePortSafely, killTree } from './gate-harness.mjs';
import { Verdict } from './matrix.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(ROOT, 'server/bin/reticle.js');
const HANDSHAKE_TIMEOUT_MS = 20_000;
const TOOLS_TIMEOUT_MS = 10_000;

/** All supported client targets across `init` (`MCP_CLIENTS`) and `setup` (`AGENT_CLIENTS`). */
export function allClientTargets() {
  const fromInit = MCP_CLIENTS.map((spec) => ({
    source: 'init',
    id: spec.id,
    label: spec.label,
    format: spec.format,
    spec,
  }));
  const fromSetup = AGENT_CLIENTS.map((spec) => ({
    source: 'setup',
    id: spec.id,
    label: spec.name,
    format: spec.format,
    spec,
  }));
  return [...fromInit, ...fromSetup];
}

/**
 * Pull out the command the way THIS client would.
 *
 * The whole point of the exercise. A client that reads `mcp.command` as an array, one that reads
 * `command` + `args`, and one that reads Continue YAML cannot share an extractor, and writing the
 * wrong shape produces valid config that simply never launches.
 */
export function extractClientCommand(format, serversKey, content) {
  if ('yaml-manual' === format) {
    if ('string' !== typeof content) {
      return null;
    }
    if (!content.includes('name: reticle')) {
      return null;
    }
    const cmdMatch = /^\s*command:\s*(.+)$/m.exec(content);
    const argsMatch = /^\s*args:\s*(\[.*\])\s*$/m.exec(content);
    if (cmdMatch === null || argsMatch === null) {
      return null;
    }
    try {
      const args = JSON.parse(argsMatch[1]);
      if (!Array.isArray(args)) {
        return null;
      }
      return { cmd: cmdMatch[1].trim(), args };
    } catch {
      return null;
    }
  }
  const entry = content?.[serversKey]?.reticle;
  if (entry === undefined) {
    return null;
  }
  if (Array.isArray(entry.command)) {
    const [cmd, ...args] = entry.command;
    return 'string' === typeof cmd ? { cmd, args } : null;
  }
  if ('string' === typeof entry.command) {
    return { cmd: entry.command, args: Array.isArray(entry.args) ? entry.args : [] };
  }
  return null;
}

/** Convert a compatibility result into a submittable `docs/matrix/` record. */
export function toMatrixRecord(result, meta) {
  const checks = { ...result.checks };
  if (result.verdict === Verdict.BROKEN && (typeof checks.clientError !== 'string' || checks.clientError.trim() === '')) {
    checks.clientError = 'client-compat check failed to start or advertise MCP tools';
  }
  return {
    reticle: {
      version: meta.version,
      commit: meta.commit,
    },
    client: {
      id: result.client,
    },
    host: {
      os: meta.os,
      node: meta.node,
    },
    checks,
    verdict: result.verdict,
    by: 'machine (client-compat.mjs)',
    note: 'machine-checkable half only — nobody has run this client',
  };
}

/** Speak MCP to whatever that command starts. An entry that cannot answer `initialize` is not wired. */
async function speaksMcp(cmd, args, env) {
  const proc = spawn(cmd, args, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], env });
  let buf = '';
  let stderr = '';
  const seen = { initialize: false, tools: 0, stderr: '' };

  let resolveInit;
  let resolveTools;
  const initPromise = new Promise((resolve) => {
    resolveInit = resolve;
  });
  const toolsPromise = new Promise((resolve) => {
    resolveTools = resolve;
  });

  proc.stderr.on('data', (d) => {
    if (stderr.length < 2000) {
      stderr += String(d);
    }
  });

  proc.stdout.on('data', (d) => {
    buf += String(d);
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim().startsWith('{')) {
        continue;
      }
      try {
        const msg = JSON.parse(line);
        if (msg.id === 1 && msg.result?.serverInfo !== undefined) {
          seen.initialize = true;
          resolveInit(true);
        }
        if (msg.id === 2 && Array.isArray(msg.result?.tools)) {
          seen.tools = msg.result.tools.length;
          resolveTools(true);
        }
      } catch {
        /* partial line */
      }
    }
  });

  const send = (o) => {
    if (!proc.killed && proc.stdin.writable) {
      proc.stdin.write(`${JSON.stringify(o)}\n`);
    }
  };

  try {
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'client-compat', version: '1' },
      },
    });

    const gotInit = await Promise.race([
      initPromise,
      new Promise((resolve) => setTimeout(() => resolve(false), HANDSHAKE_TIMEOUT_MS)),
    ]);

    if (gotInit) {
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
      await Promise.race([
        toolsPromise,
        new Promise((resolve) => setTimeout(() => resolve(false), TOOLS_TIMEOUT_MS)),
      ]);
    }
  } finally {
    seen.stderr = stderr.trim();
    killTree(proc.pid);
  }
  return seen;
}

async function cleanupDaemon(port, stateDir) {
  const pidPath = join(stateDir, `daemon-${String(port)}.pid`);
  const ownedPids = [];
  if (existsSync(pidPath)) {
    const raw = Number(readFileSync(pidPath, 'utf8').trim());
    if (Number.isInteger(raw) && raw > 0) {
      ownedPids.push(raw);
    }
  }
  await freePortSafely(port, { ownedPids });
}

function repoMetadata() {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  let commit = 'unknown';
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
    }).trim();
  } catch {
    /* outside git worktree */
  }
  return {
    version: String(pkg.version),
    commit,
    os: `${process.platform} ${osRelease()}`,
    node: process.version,
  };
}

function readArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 ? process.argv[idx + 1] : undefined;
}

async function runCli() {
  const ONLY = readArgValue('--only');
  const JSON_OUT = readArgValue('--json');
  const EMIT_DIR = readArgValue('--emit-dir');
  const PORT = Number(process.env.CLIENT_COMPAT_PORT ?? '4795');

  const stateDir = mkdtempSync(join(tmpdir(), 'reticle-client-state-'));
  process.env.RETICLE_STATE_DIR = stateDir;
  process.env.RETICLE_PAIRING_TOKEN_DIR = stateDir;

  let pass = 0;
  let fail = 0;
  const chk = (label, ok, detail = '') => {
    console.log(`   ${ok ? '✅' : '❌'} ${label}${detail ? '  — ' + detail : ''}`);
    if (ok) {
      pass += 1;
    } else {
      fail += 1;
    }
  };

  console.log('\n=== CLIENT COMPAT: is the entry init/setup writes actually runnable? ===');
  await freePortSafely(PORT);

  const targets = allClientTargets();
  const chosen = targets.filter((t) => ONLY === undefined || t.id === ONLY);
  if (chosen.length === 0) {
    console.error(`no client '${String(ONLY)}' — have: ${targets.map((t) => t.id).join(', ')}`);
    process.exit(1);
  }

  const records = [];
  const platform = platformKey(process.platform);

  try {
    for (const target of chosen) {
      const { source, spec } = target;
      const record = { client: target.id, label: target.label, format: target.format, checks: {} };
      console.log(`\n──────── ${target.id} (${source}) ────────`);

      if ('init' === source) {
        console.log(`   · ${spec.label} — ${spec.scope}:${spec.relPath || '(cli)'}  [${spec.format}]`);
        if (spec.format === ConfigFormat.CLI) {
          const snippet = clientSnippet(spec);
          const ok = snippet.includes('claude mcp add') && snippet.includes('mcp');
          chk('registration is a documented CLI command', ok, snippet.trim());
          record.checks.snippet = ok;
          record.verdict = ok ? Verdict.RUNNABLE_UNVERIFIED : Verdict.BROKEN;
          if (!ok) {
            record.checks.clientError = 'claude mcp add snippet did not include expected command';
          }
          records.push(record);
          continue;
        }

        const merged = mergeClientConfig(spec, null);
        const wrote = merged.status === ClientMergeStatus.APPLY;
        chk(
          'init produces a config for this client',
          wrote || spec.format === ConfigFormat.TOML,
          `status=${merged.status}`,
        );
        record.checks.writes = wrote;

        if (spec.format === ConfigFormat.TOML) {
          const snippet = clientSnippet(spec);
          const ok = snippet.includes(`[${spec.serversKey}.reticle]`);
          chk(
            '  and a paste-able TOML block, since we will not edit TOML blind',
            ok,
            snippet.split('\n')[0],
          );
          record.checks.snippet = ok;
          record.verdict = ok ? Verdict.MANUAL_SNIPPET : Verdict.BROKEN;
          if (!ok) {
            record.checks.clientError = 'TOML snippet did not contain [mcp_servers.reticle]';
          }
          records.push(record);
          continue;
        }

        const home = mkdtempSync(join(tmpdir(), `reticle-client-${spec.id}-`));
        try {
          const targetFile = join(home, spec.relPath);
          mkdirSync(dirname(targetFile), { recursive: true });
          writeFileSync(targetFile, merged.content);
          const parsed = JSON.parse(readFileSync(targetFile, 'utf8'));
          const command = extractClientCommand(spec.format, spec.serversKey, parsed);
          chk(
            `  and the entry parses under this client's own key (${spec.serversKey})`,
            command !== null,
            command === null
              ? `nothing at ${spec.serversKey}.reticle`
              : `${command.cmd} ${command.args.join(' ')}`,
          );
          record.checks.parses = command !== null;

          if (command !== null) {
            const isNpx = command.cmd === 'npx';
            const spawnCmd = isNpx ? process.execPath : command.cmd;
            const spawnArgs = isNpx ? [CLI, 'mcp', '--port', String(PORT)] : command.args;
            const seen = await speaksMcp(spawnCmd, spawnArgs, {
              ...process.env,
              RETICLE_PORT: String(PORT),
              RETICLE_TELEMETRY: '0',
            });
            chk('  and that command answers initialize', seen.initialize);
            chk('  and advertises tools', seen.tools > 0, `${seen.tools} tools`);
            record.checks.initialize = seen.initialize;
            record.checks.tools = seen.tools;
            record.verdict =
              seen.initialize && seen.tools > 0 ? Verdict.RUNNABLE_UNVERIFIED : Verdict.BROKEN;
            if (record.verdict === Verdict.BROKEN) {
              record.checks.clientError = seen.stderr || 'MCP server failed initialize or tools/list';
            }
            await cleanupDaemon(PORT, stateDir);
          } else {
            record.verdict = Verdict.BROKEN;
            record.checks.clientError = `failed to extract command under ${spec.serversKey}.reticle`;
          }
        } finally {
          rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
        records.push(record);
        continue;
      }

      // ── setup / AGENT_CLIENTS path ─────────────────────────────────────────────────────────────
      console.log(`   · ${spec.name} — ${spec.paths[platform]}  [${spec.format}, key=${spec.key}]`);
      const home = mkdtempSync(join(tmpdir(), `reticle-agent-${spec.id}-`));
      try {
        const joinOs = joinFor(platform);
        if (spec.confidence === AgentConfidence.COMMUNITY && spec.parentMarker !== undefined) {
          // Prove first that without host layout, community path is safely skipped.
          const emptyPlan = planAgentConfigs({
            home,
            platform,
            exists: (p) => existsSync(p),
            readFile: (p) => (existsSync(p) ? readFileSync(p, 'utf8') : ''),
          });
          const skipped = emptyPlan.find((s) => s.id === spec.id)?.action === AgentAction.SKIP;
          chk('refuses community path when host layout is absent', skipped);
          mkdirSync(joinOs(home, spec.parentMarker[platform]), { recursive: true });
        }

        const fsIo = {
          exists: (p) => existsSync(p),
          readFile: (p) => (existsSync(p) ? readFileSync(p, 'utf8') : ''),
          writeFile: (p, content) => writeFileSync(p, content),
          mkdirp: (d) => mkdirSync(d, { recursive: true }),
        };
        const plan = planAgentConfigs({ home, platform, ...fsIo });
        const writeResults = applyAgentPlan(plan, fsIo);
        const step = writeResults.find((r) => r.id === spec.id);
        const wrote = step?.action === 'created' || step?.action === 'merged';
        chk('setup writes a config for this client', wrote, `action=${String(step?.action)}`);
        record.checks.writes = wrote;

        const targetFile = step?.file;
        let command = null;
        if (wrote && targetFile !== undefined && existsSync(targetFile)) {
          const raw = readFileSync(targetFile, 'utf8');
          const content = 'json' === spec.format ? JSON.parse(raw) : raw;
          command = extractClientCommand(spec.format, spec.key, content);
        }
        chk(
          `  and the entry parses under this client's own key (${spec.key})`,
          command !== null,
          command === null
            ? `nothing extractable at ${spec.key}`
            : `${command.cmd} ${command.args.join(' ')}`,
        );
        record.checks.parses = command !== null;

        if (command !== null) {
          const isNpx = command.cmd === 'npx';
          const spawnCmd = isNpx ? process.execPath : command.cmd;
          const spawnArgs = isNpx ? [CLI, 'mcp', '--port', String(PORT)] : command.args;
          const seen = await speaksMcp(spawnCmd, spawnArgs, {
            ...process.env,
            RETICLE_PORT: String(PORT),
            RETICLE_TELEMETRY: '0',
          });
          chk('  and that command answers initialize', seen.initialize);
          chk('  and advertises tools', seen.tools > 0, `${seen.tools} tools`);
          record.checks.initialize = seen.initialize;
          record.checks.tools = seen.tools;
          record.verdict =
            seen.initialize && seen.tools > 0 ? Verdict.RUNNABLE_UNVERIFIED : Verdict.BROKEN;
          if (record.verdict === Verdict.BROKEN) {
            record.checks.clientError = seen.stderr || 'MCP server failed initialize or tools/list';
          }
          await cleanupDaemon(PORT, stateDir);
        } else {
          record.verdict = Verdict.BROKEN;
          record.checks.clientError = `failed to extract command under ${spec.key}`;
        }
      } finally {
        rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
      records.push(record);
    }
  } finally {
    rmSync(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  console.log('\n──────── summary ────────');
  for (const r of records) {
    const mark = r.verdict === Verdict.BROKEN ? '❌' : '✅';
    console.log(`   ${mark} ${r.client.padEnd(15)} ${r.verdict}`);
  }
  console.log(
    '\n   NOTE: "runnable-unverified" means we wrote something runnable where the client documents it.',
  );
  console.log(
    '   It does NOT mean the client reads it — only running the real client proves that, and that',
  );
  console.log('   is the submitted half of the matrix (docs/matrix/README.md).');

  if (JSON_OUT !== undefined) {
    writeFileSync(JSON_OUT, `${JSON.stringify({ records }, null, 2)}\n`);
    console.log(`\n   · wrote ${JSON_OUT}`);
  }

  if (EMIT_DIR !== undefined) {
    const meta = repoMetadata();
    mkdirSync(EMIT_DIR, { recursive: true });
    for (const r of records) {
      const outPath = join(EMIT_DIR, `${r.client}-machine.json`);
      writeFileSync(outPath, `${JSON.stringify(toMatrixRecord(r, meta), null, 2)}\n`);
    }
    console.log(`\n   · emitted ${String(records.length)} matrix record(s) to ${EMIT_DIR}`);
  }

  console.log(
    `\n${fail === 0 ? '✅ CLIENT COMPAT PASSED' : '❌ CLIENT COMPAT FAILED'} (${pass} passed, ${fail} failed)`,
  );
  process.exit(fail === 0 ? 0 : 1);
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runCli();
}
