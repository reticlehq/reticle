import { VITE_IMPORT } from '../patch/vite-config.js';
import { describe, expect, it } from 'vitest';
import { buildPlan, frameworkPackages, StepStatus, type PlanInput } from './plan.js';
import { StepTitle } from './connect-steps.js';
import { Framework, PackageManager, UiLibrary, type Detection } from '@/detect/detect.js';
import { NodePlatform } from '@/detect/platform.js';
import { cursorRuleFile } from '@/project/agent-rules.js';
import { McpClient } from '@/register/mcp-clients.js';
import { RETICLE_VERSION } from '@/version.js';

const CLAUDE_STEP = 'MCP server (Claude, global)';
const CURSOR_STEP = 'MCP server (Cursor)';

function cursorClient(existing: string | null = null) {
  return { id: McpClient.CURSOR, configPath: '/home/u/.cursor/mcp.json', existing };
}
const MCP_STEP = 'MCP server (global)';
const WINDOWS_MCP_STEP = 'Windows MCP spawn';
const CONFIG_STEP = 'Reticle config';

function detection(
  framework: Framework,
  reactMajor = 19,
  uiLibrary: UiLibrary = UiLibrary.REACT,
): Detection {
  return {
    framework,
    uiLibrary,
    typescript: true,
    reactMajor,
    needsSourceMapping: reactMajor >= 19,
    packageManager: PackageManager.PNPM,
  };
}

function input(partial: Partial<PlanInput>): PlanInput {
  return {
    detection: partial.detection ?? detection(Framework.VITE),
    ...(partial.nodeModulesLinked === undefined
      ? {}
      : { nodeModulesLinked: partial.nodeModulesLinked }),
    claudeCli: partial.claudeCli ?? true,
    mcpExists: partial.mcpExists ?? false,
    ...(partial.platform === undefined ? {} : { platform: partial.platform }),
    cursorProjectPresent: partial.cursorProjectPresent,
    detectedClients: partial.detectedClients,
    hooks: partial.hooks,
    claudeSettingsContent: partial.claudeSettingsContent,
    viteConfig: partial.viteConfig ?? null,
    electronViteConfig: partial.electronViteConfig,
    electronPreload: partial.electronPreload,
    electronMain: partial.electronMain,
    astroConfig: partial.astroConfig,
    astroLayout: partial.astroLayout,
    ...(partial.astroEnvDts === undefined ? {} : { astroEnvDts: partial.astroEnvDts }),
    nextConfigFile: partial.nextConfigFile ?? null,
    nextConfigSource: partial.nextConfigSource,
    nextLayout: partial.nextLayout,
    nextReticleDevPath: partial.nextReticleDevPath,
    nextReticleDevImport: partial.nextReticleDevImport,
    testids: partial.testids,
    storeHints: partial.storeHints,
    viteDevModuleExists: partial.viteDevModuleExists,
    nextReticleDevExists: partial.nextReticleDevExists ?? false,
    nextReticleDevSource: partial.nextReticleDevSource,
    claudeMdContent: partial.claudeMdContent,
    agentsMdContent: partial.agentsMdContent,
    cursorRuleContent: partial.cursorRuleContent,
    ...(partial.reticleConfigExists === undefined
      ? {}
      : { reticleConfigExists: partial.reticleConfigExists }),
    reticleConfigSource: partial.reticleConfigSource,
    copiedIdSources: partial.copiedIdSources,
    ...(partial.craEntry === undefined ? {} : { craEntry: partial.craEntry }),
    ...(partial.craEnv === undefined ? {} : { craEnv: partial.craEnv }),
    ...(partial.pairingToken === undefined ? {} : { pairingToken: partial.pairingToken }),
    ...(partial.agentFileRoot === undefined ? {} : { agentFileRoot: partial.agentFileRoot }),
    agentRootConfigSource: partial.agentRootConfigSource,
    mcpLauncher: partial.mcpLauncher,
    options: partial.options ?? { port: undefined, mcp: true, install: false },
  };
}

function maybeStep(plan: ReturnType<typeof buildPlan>, title: string) {
  return plan.steps.find((x) => x.title === title);
}

const VITE_SRC = `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({ plugins: [react()] });
`;

function step(plan: ReturnType<typeof buildPlan>, title: string) {
  const s = plan.steps.find((x) => x.title === title);
  if (s === undefined) throw new Error(`no step ${title}`);
  return s;
}

const AGENT_RULE_STEP = 'Agent verification rule';

describe('buildPlan — agent verification rule (makes the agent USE Reticle)', () => {
  it('writes the rule into CLAUDE.md when the Claude CLI is present', () => {
    const s = step(buildPlan(input({ claudeCli: true, claudeMdContent: null })), AGENT_RULE_STEP);
    expect(s.status).toBe(StepStatus.APPLY);
    expect(s.write?.path).toBe('CLAUDE.md');
    expect(s.write?.content).toContain('Verifying with Reticle');
    expect(s.write?.content).toContain('npx @reticlehq/server gate');
  });

  it('appends to an existing CLAUDE.md, preserving it', () => {
    const s = step(
      buildPlan(input({ claudeCli: true, claudeMdContent: '# House rules\n\nBe terse.\n' })),
      AGENT_RULE_STEP,
    );
    expect(s.status).toBe(StepStatus.APPLY);
    expect(s.write?.content.startsWith('# House rules')).toBe(true);
  });

  it('is ALREADY (idempotent) when CLAUDE.md already carries the managed block', () => {
    // Seed a CLAUDE.md that already contains the block by round-tripping one apply.
    const first = step(
      buildPlan(input({ claudeCli: true, claudeMdContent: null })),
      AGENT_RULE_STEP,
    ).write?.content;
    const s = step(
      buildPlan(input({ claudeCli: true, claudeMdContent: first ?? '' })),
      AGENT_RULE_STEP,
    );
    expect(s.status).toBe(StepStatus.ALREADY);
  });

  /**
   * A CLAUDE.md that imports AGENTS.md (#1680). Claude Code reads AGENTS.md through the import, so
   * the copy init writes there already reaches it; a second copy in CLAUDE.md loaded the rule twice.
   */
  describe('a CLAUDE.md that imports AGENTS.md', () => {
    const fileStep = (plan: ReturnType<typeof buildPlan>, target: string) =>
      plan.steps.find((s) => s.title === AGENT_RULE_STEP && s.target === target);

    it.each([
      ['only the import', '@AGENTS.md\n'],
      ['the ./ form', '@./AGENTS.md\n'],
      ['the import beside other content', '# House rules\n\n@AGENTS.md\n\nBe terse.\n'],
      ['CRLF line endings and spaces', '# House rules\r\n  @AGENTS.md  \r\n'],
    ])('with %s, CLAUDE.md is left alone and AGENTS.md still gets the rule', (_label, claudeMd) => {
      const plan = buildPlan(
        input({ claudeCli: true, claudeMdContent: claudeMd, agentsMdContent: null }),
      );
      const claude = fileStep(plan, 'CLAUDE.md');
      expect(claude?.status).toBe(StepStatus.ALREADY);
      expect(claude?.write).toBeUndefined();
      expect(claude?.detail).toContain('imports AGENTS.md');
      const agents = fileStep(plan, 'AGENTS.md');
      expect(agents?.status).toBe(StepStatus.APPLY);
      expect(agents?.write?.content).toContain('Verifying with Reticle');
    });

    it.each([
      ['an import of another file', '@docs/AGENTS.md\n'],
      ['AGENTS.md named inside a sentence', 'Read @AGENTS.md before you start.\n'],
    ])('with %s, CLAUDE.md still gets the rule', (_label, claudeMd) => {
      const claude = fileStep(
        buildPlan(input({ claudeCli: true, claudeMdContent: claudeMd })),
        'CLAUDE.md',
      );
      expect(claude?.status).toBe(StepStatus.APPLY);
      expect(claude?.write?.content).toContain('Verifying with Reticle');
    });
  });

  it('writes a Cursor .mdc rule when Cursor is present', () => {
    const s = step(
      buildPlan(
        input({ claudeCli: false, detectedClients: [cursorClient()], cursorRuleContent: null }),
      ),
      AGENT_RULE_STEP,
    );
    expect(s.status).toBe(StepStatus.APPLY);
    expect(s.write?.path).toBe('.cursor/rules/reticle.mdc');
    expect(s.write?.content).toContain('alwaysApply: true');
  });

  it('Cursor rule step is ALREADY only when the .mdc holds the CURRENT rule', () => {
    const current = cursorRuleFile();
    const s = step(
      buildPlan(
        input({ claudeCli: false, detectedClients: [cursorClient()], cursorRuleContent: current }),
      ),
      AGENT_RULE_STEP,
    );
    expect(s.status).toBe(StepStatus.ALREADY);
  });

  /**
   * The Cursor rule was gated on the file EXISTING, while CLAUDE.md compares content and refreshes.
   * So a Cursor project that ran init once kept that release's rule text forever — a rule about a
   * field introduced later (`version_skew`) could never reach it, on the only agent surface those
   * projects have.
   */
  it('refreshes a STALE Cursor rule instead of calling it done', () => {
    const s = step(
      buildPlan(
        input({
          claudeCli: false,
          detectedClients: [cursorClient()],
          cursorRuleContent: '---\nalwaysApply: true\n---\n\n## Verifying with Reticle\n\nold text',
        }),
      ),
      AGENT_RULE_STEP,
    );
    expect(s.status).toBe(StepStatus.APPLY);
    expect(s.write?.content).toContain('version_skew');
  });

  it('falls back to AGENTS.md when neither Claude nor Cursor is detected', () => {
    const s = step(buildPlan(input({ claudeCli: false, agentsMdContent: null })), AGENT_RULE_STEP);
    expect(s.status).toBe(StepStatus.APPLY);
    expect(s.write?.path).toBe('AGENTS.md');
  });

  it('is skipped entirely under --no-mcp (rule rides with the tool wiring)', () => {
    const plan = buildPlan(
      input({ options: { port: undefined, mcp: false, install: false }, claudeCli: false }),
    );
    expect(maybeStep(plan, AGENT_RULE_STEP)).toBeUndefined();
  });
});

describe('buildPlan — MCP (global, per detected agent)', () => {
  it('registers with Claude via an exec step when the claude CLI is present', () => {
    const s = step(buildPlan(input({ claudeCli: true, mcpExists: false })), CLAUDE_STEP);
    expect(s.status).toBe(StepStatus.APPLY);
    expect(s.exec?.command).toBe('claude');
    expect(s.exec?.args).toEqual([
      'mcp',
      'add',
      'reticle',
      '-s',
      'user',
      '--',
      'npx',
      `@reticlehq/server@${RETICLE_VERSION}`,
      'mcp',
    ]);
  });

  it('registers the installed launcher for Claude and Cursor, on Windows too', () => {
    const launcher =
      'C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@reticlehq\\server\\bin\\reticle.js';
    const plan = buildPlan(
      input({
        claudeCli: true,
        detectedClients: [cursorClient()],
        platform: NodePlatform.WINDOWS,
        mcpLauncher: launcher,
      }),
    );
    const claude = step(plan, CLAUDE_STEP).exec?.args ?? [];
    expect(claude.slice(claude.indexOf('--') + 1)).toEqual(['node', launcher, 'mcp']);
    expect(step(plan, CURSOR_STEP).write?.content).toContain(JSON.stringify(launcher));
  });

  // Agent feedback: "Reticle MCP startup timed out during a local isolated qualification run." With
  // an empty npm cache, `npx @reticlehq/server@<v> mcp` downloads the server before it can answer:
  // 8 s measured on a fast line, against 1 s warm, and a client stops waiting at about 10 s. Init
  // runs the same package spec once, so the first start of the agent finds it in the cache.
  it('warms the npx copy of the server once, when a registration uses npx', () => {
    const plan = buildPlan(input({ claudeCli: true, mcpExists: false }));
    const warm = plan.steps.filter((s) => s.title === StepTitle.MCP_WARM);
    expect(warm).toHaveLength(1);
    expect(warm[0]?.status).toBe(StepStatus.APPLY);
    expect(warm[0]?.exec?.command).toBe('npx');
    expect(warm[0]?.exec?.args).toEqual([
      '-y',
      `@reticlehq/server@${RETICLE_VERSION}`,
      '--version',
    ]);
  });

  it('warms nothing for an installed launcher, or when nothing is registered', () => {
    const launcher = '/usr/local/lib/node_modules/@reticlehq/server/bin/reticle.js';
    const installed = buildPlan(
      input({ claudeCli: true, mcpExists: false, mcpLauncher: launcher }),
    );
    const already = buildPlan(input({ claudeCli: true, mcpExists: true }));
    for (const plan of [installed, already]) {
      expect(plan.steps.some((s) => s.title === StepTitle.MCP_WARM)).toBe(false);
    }
  });

  it('Claude step is ALREADY (idempotent) when reticle is already registered', () => {
    const s = step(buildPlan(input({ claudeCli: true, mcpExists: true })), CLAUDE_STEP);
    expect(s.status).toBe(StepStatus.ALREADY);
  });

  it('registers with Cursor by writing its global config when Cursor is present', () => {
    const plan = buildPlan(input({ claudeCli: false, detectedClients: [cursorClient()] }));
    const s = step(plan, CURSOR_STEP);
    expect(s.status).toBe(StepStatus.APPLY);
    expect(s.write?.path).toBe('/home/u/.cursor/mcp.json');
    expect(s.write?.content).toContain('@reticlehq/server');
  });

  it('registers with BOTH agents when both are present', () => {
    const plan = buildPlan(input({ claudeCli: true, detectedClients: [cursorClient()] }));
    expect(maybeStep(plan, CLAUDE_STEP)).toBeDefined();
    expect(maybeStep(plan, CURSOR_STEP)).toBeDefined();
  });

  it('Cursor step is ALREADY when reticle is already in its config', () => {
    const existing = JSON.stringify({ mcpServers: { reticle: { command: 'x' } } });
    const plan = buildPlan(input({ claudeCli: false, detectedClients: [cursorClient(existing)] }));
    expect(step(plan, CURSOR_STEP).status).toBe(StepStatus.ALREADY);
  });

  it('falls back to a single manual step when no agent is detected', () => {
    const plan = buildPlan(input({ claudeCli: false }));
    const s = step(plan, MCP_STEP);
    expect(s.status).toBe(StepStatus.MANUAL);
    expect(s.detail).toContain('-s user');
  });

  it('skips under --no-mcp', () => {
    const s = step(
      buildPlan(input({ options: { port: undefined, mcp: false, install: false } })),
      MCP_STEP,
    );
    expect(s.status).toBe(StepStatus.SKIP);
  });

  /**
   * Reported from Windows: `claude mcp add` wrote a bare-npx registration, init reported clean,
   * zero tools appeared, the daemon never started. The cmd fallback lived only in mcpManual, which
   * that path never prints. A NOTICE on every Windows init is how the fallback becomes visible
   * without changing the majority-platform launch command.
   */
  it('prints the cmd fallback on Windows even when claude already registered us', () => {
    const plan = buildPlan(
      input({ claudeCli: true, mcpExists: true, platform: NodePlatform.WINDOWS }),
    );
    const s = step(plan, WINDOWS_MCP_STEP);
    expect(s.status).toBe(StepStatus.NOTICE);
    expect(s.detail).toContain('cmd');
    expect(s.detail).toContain('/c');
    expect(s.detail).toContain('npx');
  });

  it('does not print the Windows fallback on other platforms', () => {
    const plan = buildPlan(
      input({ claudeCli: true, mcpExists: true, platform: NodePlatform.MACOS }),
    );
    expect(maybeStep(plan, WINDOWS_MCP_STEP)).toBeUndefined();
  });

  it('does not print the Windows fallback under --no-mcp', () => {
    const plan = buildPlan(
      input({
        claudeCli: true,
        platform: NodePlatform.WINDOWS,
        options: { port: undefined, mcp: false, install: false },
      }),
    );
    expect(maybeStep(plan, WINDOWS_MCP_STEP)).toBeUndefined();
  });

  it('does not duplicate the Windows fallback when the manual step already carries it', () => {
    const plan = buildPlan(input({ claudeCli: false, platform: NodePlatform.WINDOWS }));
    expect(maybeStep(plan, WINDOWS_MCP_STEP)).toBeUndefined();
    expect(step(plan, MCP_STEP).detail).toContain('cmd');
  });

  it('keeps both agents’ registration portless — the port lives in .reticle.json, not the global config', () => {
    const plan = buildPlan(
      input({
        claudeCli: true,
        detectedClients: [cursorClient()],
        options: { port: 5000, mcp: true, install: false },
      }),
    );
    // The global MCP registration must NOT pin a port — one entry serves every project.
    expect(step(plan, CLAUDE_STEP).exec?.args).not.toContain('5000');
    expect(step(plan, CLAUDE_STEP).exec?.args).not.toContain('--port');
    expect(step(plan, CURSOR_STEP).write?.content).not.toContain('5000');
    expect(step(plan, CURSOR_STEP).write?.content).not.toContain('--port');
    // Instead the port is written to the per-project .reticle.json.
    expect(step(plan, CONFIG_STEP).write?.content).toContain('5000');
  });
});

/**
 * An existing `.reticle.json` was treated as a correct one.
 *
 * Reported from the field (#317): a project carried `"port": 3000`, its own Vite dev-server port,
 * which is the confusion SKILL.md names as the top setup failure. The step branched on existence
 * alone, printed `.reticle.json already exists`, and moved on — so `init` could never repair it, and
 * a `·` told the reader there was nothing to look at.
 *
 * It hid because a daemon on `127.0.0.1:3000` and Vite on `[::1]:3000` split the port by address
 * family, so nothing reported a conflict: the same address-family behaviour behind the loopback
 * loopback defect, arriving from the other direction.
 */
describe('an existing config is read, not assumed correct', () => {
  it('reports a dev-server port as a NOTICE, not as already done', () => {
    const plan = buildPlan(
      input({
        reticleConfigExists: true,
        reticleConfigSource: '{\n  "framework": "vite",\n  "port": 3000\n}\n',
      }),
    );
    expect(step(plan, CONFIG_STEP).status).toBe(StepStatus.NOTICE);
    expect(step(plan, CONFIG_STEP).detail).toContain('3000');
    // The thing to DO about it, not just a description of the world.
    expect(step(plan, CONFIG_STEP).detail).toMatch(/remove/i);
  });

  it('leaves a config with a sane bridge port alone', () => {
    const plan = buildPlan(
      input({
        reticleConfigExists: true,
        reticleConfigSource: '{ "framework": "vite", "port": 4401 }',
      }),
    );
    expect(step(plan, CONFIG_STEP).status).toBe(StepStatus.ALREADY);
  });

  it('leaves a config with no port at all alone — that is the normal shape', () => {
    const plan = buildPlan(
      input({ reticleConfigExists: true, reticleConfigSource: '{ "framework": "vite" }' }),
    );
    expect(step(plan, CONFIG_STEP).status).toBe(StepStatus.ALREADY);
  });

  it('says the file could not be read rather than calling it done', () => {
    const plan = buildPlan(input({ reticleConfigExists: true, reticleConfigSource: 'not json {' }));
    expect(step(plan, CONFIG_STEP).status).toBe(StepStatus.NOTICE);
  });

  it('still writes the file when there is none', () => {
    const plan = buildPlan(input({ reticleConfigExists: false }));
    expect(step(plan, CONFIG_STEP).status).toBe(StepStatus.APPLY);
  });
});

/*
 * A copied repository keeps the original's `.reticle.json`, and with it the original's project id.
 * Re-running init kept the id on disk, so nothing gave the copy an id of its own and every session it
 * served was refused as ambiguous. `--new-id` rewrites the id, and only the id, in this checkout.
 */
describe('init --new-id gives this checkout its own project id', () => {
  const COPIED = '{\n  "framework": "vite",\n  "projectId": "shop-aaaaaaaa",\n  "port": 4401\n}\n';
  const NEW_ID = 'shop-bbbbbbbb';

  it('rewrites the project id and keeps every other field', () => {
    const plan = buildPlan(
      input({
        reticleConfigExists: true,
        reticleConfigSource: COPIED,
        options: { port: undefined, mcp: true, install: false, projectId: NEW_ID, newId: true },
      }),
    );
    const config = step(plan, CONFIG_STEP);
    expect(config.status).toBe(StepStatus.APPLY);
    expect(config.detail).toContain('shop-aaaaaaaa');
    expect(config.detail).toContain(NEW_ID);
    expect(JSON.parse(config.write?.content ?? '{}')).toEqual({
      framework: 'vite',
      projectId: NEW_ID,
      port: 4401,
    });
  });

  it('rewrites the copy at the agent root that names the old id', () => {
    const plan = buildPlan(
      input({
        reticleConfigExists: true,
        reticleConfigSource: COPIED,
        agentFileRoot: '/code/shop-copy',
        agentRootConfigSource: COPIED,
        options: { port: undefined, mcp: true, install: false, projectId: NEW_ID, newId: true },
      }),
    );
    const root = step(plan, 'Reticle config (agent root)');
    expect(root.status).toBe(StepStatus.APPLY);
    expect(projectIdIn(root.write?.content)).toBe(NEW_ID);
  });

  it('keeps the id on disk without the flag', () => {
    const plan = buildPlan(
      input({
        reticleConfigExists: true,
        reticleConfigSource: COPIED,
        options: { port: undefined, mcp: true, install: false, projectId: NEW_ID },
      }),
    );
    expect(step(plan, CONFIG_STEP).status).toBe(StepStatus.ALREADY);
  });

  /*
   * A copy whose app named its id by hand in `connect({ projectId })` kept sending its evidence to
   * the ORIGINAL checkout after `--new-id`: the config moved, the literal did not.
   */
  it('rewrites the old id where the app names it by hand, and only the id', () => {
    const MAIN =
      "import { connect } from '@reticlehq/browser';\nconnect({ projectId: 'shop-aaaaaaaa' });\n" +
      "const label = 'shop-aaaaaaaa-old';\n";
    const plan = buildPlan(
      input({
        reticleConfigExists: true,
        reticleConfigSource: COPIED,
        copiedIdSources: [{ path: 'src/main.tsx', source: MAIN }],
        options: { port: undefined, mcp: true, install: false, projectId: NEW_ID, newId: true },
      }),
    );
    const site = plan.steps.find((s) => 'src/main.tsx' === s.target);
    expect(site?.status).toBe(StepStatus.APPLY);
    expect(site?.detail).toContain('shop-aaaaaaaa');
    expect(site?.write?.content).toBe(
      "import { connect } from '@reticlehq/browser';\nconnect({ projectId: 'shop-bbbbbbbb' });\n" +
        "const label = 'shop-aaaaaaaa-old';\n",
    );
  });
});

function projectIdIn(content: string | undefined): unknown {
  return (JSON.parse(content ?? '{}') as Record<string, unknown>)['projectId'];
}

describe('buildPlan — Vite', () => {
  it('patches the vite config; no separate entry-file step (plugin injects connect)', () => {
    const plan = buildPlan(input({ viteConfig: { path: 'vite.config.ts', source: VITE_SRC } }));
    expect(step(plan, 'Vite plugin').status).toBe(StepStatus.APPLY);
    expect(step(plan, 'Vite plugin').write?.content).toContain('@reticlehq/vite-plugin');
    expect(plan.steps.some((s) => s.title.includes('entry'))).toBe(false);
  });

  // A plain Vite app needs no config file, and `npm create vite` ships the vanilla template
  // without one. Init answered that with a paste-this-yourself step and a non-zero exit, on the
  // simplest app there is.
  it('creates the vite config when a plain Vite app has none', () => {
    const plan = buildPlan(input({ viteConfig: null }));
    const s = step(plan, 'Vite plugin');
    expect(s.status).toBe(StepStatus.APPLY);
    expect(s.write?.path).toBe('vite.config.ts');
    expect(s.write?.content).toContain("from 'vite'");
    expect(s.write?.content).toContain(VITE_IMPORT);
    expect(s.write?.content).toContain('plugins: [reticle()]');
  });

  it('imports the sensor, the package it installed, in a plain Vite app with no renderer', () => {
    const plan = buildPlan(
      input({ viteConfig: null, detection: detection(Framework.VITE, 19, UiLibrary.UNKNOWN) }),
    );
    const module = step(plan, 'Capabilities + store').write?.content ?? '';
    expect(module).toContain("from '@reticlehq/browser'");
    expect(module).not.toContain('@reticlehq/react');
  });

  it('creates a JavaScript config, with the port, in a JavaScript app', () => {
    const plan = buildPlan(
      input({
        viteConfig: null,
        detection: { ...detection(Framework.VITE), typescript: false },
        options: { port: 4471, mcp: true, install: false },
      }),
    );
    const s = step(plan, 'Vite plugin');
    expect(s.write?.path).toBe('vite.config.mjs');
    expect(s.write?.content).toContain('reticle({ port: 4471 })');
  });

  it('still bails to manual for a Vite-based framework whose config is missing', () => {
    // Those frameworks ship their own plugin in that file; a config without it would not boot.
    const plan = buildPlan(
      input({ viteConfig: null, detection: detection(Framework.REACT_ROUTER) }),
    );
    expect(step(plan, 'Vite plugin').status).toBe(StepStatus.MANUAL);
  });

  it('bakes --port into the patched reticle() call (bridge/SDK port agree)', () => {
    const plan = buildPlan(
      input({
        viteConfig: { path: 'vite.config.ts', source: VITE_SRC },
        options: { port: 5000, mcp: true, install: false },
      }),
    );
    expect(step(plan, 'Vite plugin').write?.content).toContain('port: 5000');
  });
});

describe('buildPlan — install', () => {
  // From the persona drives: `connect` ran init, whose `npm i` replaced the app's `node_modules`
  // symlink (a workspace's tree) with a fresh one. A linked tree is never installed into.
  it('never installs into a node_modules that is a link to another tree', () => {
    const linked = buildPlan(
      input({ options: { port: undefined, mcp: true, install: true }, nodeModulesLinked: true }),
    );
    expect(step(linked, 'Install dependencies').status).toBe(StepStatus.SKIP);
    expect(step(linked, 'Install dependencies').exec).toBeUndefined();
    expect(step(linked, 'Install dependencies').detail).toMatch(/link/);
  });

  // `--no-install` is the person's choice, not a step left undone: it printed "[⚠] Install
  // dependencies" on every scoped run. Skipped, still naming the command to run.
  it('makes install an exec step when enabled, a skipped one under --no-install', () => {
    const off = buildPlan(input({ options: { port: undefined, mcp: true, install: false } }));
    expect(step(off, 'Install dependencies').status).toBe(StepStatus.SKIP);
    expect(step(off, 'Install dependencies').detail).toMatch(/--no-install/);
    expect(step(off, 'Install dependencies').exec).toBeUndefined();

    const on = buildPlan(input({ options: { port: undefined, mcp: true, install: true } }));
    const s = step(on, 'Install dependencies');
    expect(s.status).toBe(StepStatus.APPLY);
    expect(s.exec?.command).toBe('pnpm');
    // Vite (the default): the React kit + the Vite build plugin — never the retired core umbrella.
    expect(s.exec?.args).toEqual(['add', '-D', '-E', '@reticlehq/react', '@reticlehq/vite-plugin']);
  });

  it('installs the kit + the framework build plugin, never the core umbrella', () => {
    const vite = buildPlan(
      input({
        detection: detection(Framework.VITE),
        options: { port: undefined, mcp: true, install: true },
      }),
    );
    const next = buildPlan(
      input({
        detection: detection(Framework.NEXT),
        options: { port: undefined, mcp: true, install: true },
      }),
    );
    expect(step(vite, 'Install dependencies').exec?.args).toEqual([
      'add',
      '-D',
      '-E',
      '@reticlehq/react',
      '@reticlehq/vite-plugin',
    ]);
    expect(step(next, 'Install dependencies').exec?.args).toEqual([
      'add',
      '-D',
      '-E',
      '@reticlehq/react',
      '@reticlehq/next',
    ]);
    // The retired umbrella must appear nowhere in either install plan.
    for (const plan of [vite, next]) {
      for (const s of plan.steps) {
        expect(s.exec?.args ?? []).not.toContain('@reticlehq/core');
        expect(s.write?.content ?? '').not.toContain('@reticlehq/core');
      }
    }
  });
});

/**
 * `✓ Capabilities + store` on an app where nothing will ever register.
 *
 * From #139: `hasCapabilities: false` on every session while `init` reported `✓ Capabilities +
 * store`. The report offered three hypotheses and asked for them to be separated before anyone
 * touched code. They now can be.
 *
 * It is NOT "the app never imports the generated module" — the Vite plugin resolves it at load
 * (`findDevModule`, `index.ts:634`) and `VITE_DEV_MODULE_PATH` is `src/reticle-dev.ts`, which is the
 * first candidate it looks for. And it is not a broken re-announce: a live drive of `apps/bench-app`
 * tonight reported `hasCapabilities: true`.
 *
 * The answer is simpler and is the artifact-versus-effect gap the report itself names. The generated
 * module always calls `registerCapabilities({ testids: [...], signals: [], stores: [] })`. On an app
 * with **no data-testid values and no detected store, that call registers nothing** — so
 * `hasCapabilities: false` is CORRECT, and the `✓` is what is wrong.
 *
 * bench-app is full of testids, which is why it reported true and the reporter's app did not.
 *
 * The step must stay APPLY — `run.ts:603` only writes APPLY steps, so demoting it would stop writing
 * the file. Same shape as the CRA token notice: a NOTICE beside the write, because `SKILL.md` tells
 * the reader to skip `✓` lines.
 */
describe('buildPlan — state Reticle cannot reach on its own is named', () => {
  const vitePlan = (partial: Partial<PlanInput> = {}) =>
    buildPlan(
      input({
        detection: detection(Framework.VITE),
        viteConfig: { path: 'vite.config.ts', source: 'export default {};' },
        ...partial,
      }),
    );

  const capsNotice = (plan: ReturnType<typeof buildPlan>) =>
    plan.steps.find((s) => s.status === StepStatus.NOTICE && /reticle_state/.test(s.detail));

  /** A module-scope store: nothing in the mounted tree points at it, so only the app can say where. */
  it('raises a NOTICE for a store the running app cannot reveal', () => {
    const plan = vitePlan({ testids: [], storeHints: ["registerStore('app', useStore)"] });
    const written = maybeStep(plan, 'Capabilities + store');
    expect(StepStatus.APPLY, 'the step must still WRITE the module').toBe(written?.status);
    expect(capsNotice(plan), 'nothing names the one store that will stay invisible').toBeDefined();
  });

  /**
   * Testids come from the DOM and a context-provided store registers itself, so an app with neither
   * a detected library nor a scanned testid has nothing anyone needs to be told to go and do.
   */
  it('stays quiet when there is nothing only the app could supply', () => {
    expect(capsNotice(vitePlan({ testids: [], storeHints: [] }))).toBeUndefined();
    expect(
      capsNotice(vitePlan({ testids: ['save-btn', 'row-1'], storeHints: [] })),
    ).toBeUndefined();
  });
});

describe('buildPlan — CRA pairing token', () => {
  const TOKEN_STEP = 'Pairing token';
  const craPlan = (partial: Partial<PlanInput> = {}): ReturnType<typeof buildPlan> =>
    buildPlan(
      input({
        detection: detection(Framework.CRA),
        craEntry: { path: 'src/index.tsx', source: "import React from 'react';\n" },
        ...partial,
      }),
    );

  it('writes a .js connect module when the CRA app has no TypeScript (#675)', () => {
    const plan = craPlan({
      detection: { ...detection(Framework.CRA), typescript: false },
      craEntry: { path: 'src/index.js', source: "import React from 'react';\n" },
    });
    const mod = maybeStep(plan, 'Reticle connect module');
    expect(mod?.write?.path).toBe('src/reticle-dev.js');
    expect(mod?.write?.content).not.toContain('export {}');
    expect(plan.steps.find((s) => 'src/reticle-dev.ts' === s.write?.path)).toBeUndefined();
  });

  it('warns that the env file is gitignored, so a teammate cloning must run init too', () => {
    const written = maybeStep(craPlan({ pairingToken: 'tok-1' }), TOKEN_STEP);
    expect(StepStatus.APPLY).toBe(written?.status);
    expect(written?.detail).toContain('gitignored');
  });

  it('says the token is missing rather than reporting a clean install with no token step at all', () => {
    // No daemon has ever run, so ~/.reticle/pairing-token does not exist. The plan used to simply
    // omit the step: init read all-green and the app could never pair.
    const missing = maybeStep(craPlan({ pairingToken: '' }), TOKEN_STEP);
    expect(StepStatus.MANUAL).toBe(missing?.status);
    // Was `reticle start`, which this CLI does not dispatch — the test pinned the wrong command and
    // so kept it alive. `reticle serve` is the verb that starts a daemon; see
    // suggested-commands-exist.test.ts, which now catches the class rather than this instance.
    expect(missing?.detail).toContain('reticle serve');
  });

  it('stays quiet when the correct token is already in the env file', () => {
    const plan = craPlan({ pairingToken: 'tok-1', craEnv: 'REACT_APP_RETICLE_TOKEN=tok-1\n' });
    expect(undefined).toBe(maybeStep(plan, TOKEN_STEP));
  });

  /**
   * The caveat was already written — and attached to a line the reader is told to skip.
   *
   * `SKILL.md` instructs whoever reads the report: *"If every line is `✓`, `·` or `–`, skip to Step 4
   * and validate. The manual sections below exist for the `⚠` lines only."* The gitignore warning
   * lives in the `detail` of an APPLY step, which renders `[✓]`. So the install is documented as
   * conditional in a place the documented reading protocol says to ignore.
   *
   * That is why the report reached us as "4 OK marks and no warning": the words were on screen and
   * the reader was following instructions.
   *
   * The step itself must STAY `APPLY` — `run.ts:603` is `if (s.status !== StepStatus.APPLY) continue`,
   * so a NOTICE step never writes, and demoting it would silently stop writing the token and break
   * the install outright. The fix is a SEPARATE notice beside it, the same shape
   * `unverifiedUiLibraryNote` already uses.
   */
  it('raises a NOTICE beside the write, because a caveat on a ✓ line is one the reader is told to skip', () => {
    const plan = craPlan({ pairingToken: 'tok-1' });
    const written = maybeStep(plan, TOKEN_STEP);
    expect(StepStatus.APPLY, 'the step must still WRITE — only APPLY steps do').toBe(
      written?.status,
    );

    const notice = plan.steps.find((s) => s.status === StepStatus.NOTICE);
    expect(
      notice,
      'nothing tells a reader who skips ✓ lines that this install is per-machine',
    ).toBeDefined();
    expect(notice?.detail).toContain('gitignore');
    expect(notice?.detail, 'name the consequence: a fresh clone cannot pair').toMatch(
      /clone|teammate|CI/i,
    );
  });

  it('the notice does not appear when there is no token to write', () => {
    const plan = craPlan({ pairingToken: '', craEnv: null });
    const notice = plan.steps.find(
      (s) => s.status === StepStatus.NOTICE && s.detail.includes('gitignore'),
    );
    expect(
      notice,
      'nothing was written, so there is nothing per-machine to warn about',
    ).toBeUndefined();
  });
});

describe('buildPlan — Next', () => {
  const NEXT_CONFIG_SRC = 'const nextConfig = {};\nexport default nextConfig;\n';
  const LAYOUT_SRC =
    'export default function RootLayout({ children }) {\n  return <html><body>{children}</body></html>;\n}\n';

  const nextPlan = (partial: Partial<PlanInput> = {}): ReturnType<typeof buildPlan> =>
    buildPlan(
      input({
        detection: detection(Framework.NEXT),
        nextConfigFile: 'next.config.ts',
        nextConfigSource: NEXT_CONFIG_SRC,
        nextLayout: { path: 'app/layout.tsx', source: LAYOUT_SRC },
        ...partial,
      }),
    );

  it('wires all three Next files with no hand edits left', () => {
    const plan = nextPlan();
    expect(step(plan, 'ReticleDev component').status).toBe(StepStatus.APPLY);
    expect(step(plan, 'Next config (withReticle)').status).toBe(StepStatus.APPLY);
    expect(step(plan, 'Mount ReticleDev').status).toBe(StepStatus.APPLY);
  });

  it('the generated connect presents the pairing token — without it the bridge refuses', () => {
    const content = step(nextPlan(), 'ReticleDev component').write?.content ?? '';
    expect(content).toContain('NEXT_PUBLIC_RETICLE_TOKEN');
    expect(content).toContain('token');
  });

  it('puts the component next to the layout, so a --src-dir app imports something that exists', () => {
    const plan = nextPlan({
      nextLayout: { path: 'src/app/layout.tsx', source: LAYOUT_SRC },
      nextReticleDevPath: 'src/app/reticle-dev.tsx',
    });
    expect(step(plan, 'ReticleDev component').write?.path).toBe('src/app/reticle-dev.tsx');
    expect(step(plan, 'Mount ReticleDev').write?.path).toBe('src/app/layout.tsx');
  });

  it('falls back to the hand-edit instructions when a file is missing or unrecognised', () => {
    const plan = nextPlan({ nextConfigSource: null, nextLayout: null });
    expect(step(plan, 'Next config (withReticle)').status).toBe(StepStatus.MANUAL);
    expect(step(plan, 'Mount ReticleDev').status).toBe(StepStatus.MANUAL);
  });

  it('marks reticle-dev.tsx already when it exists', () => {
    expect(step(nextPlan({ nextReticleDevExists: true }), 'ReticleDev component').status).toBe(
      StepStatus.ALREADY,
    );
  });
});

describe('buildPlan — HTML', () => {
  it('registers MCP globally plus a manual connect snippet', () => {
    const plan = buildPlan(input({ detection: detection(Framework.HTML, 0) }));
    expect(step(plan, CLAUDE_STEP).status).toBe(StepStatus.APPLY);
    expect(step(plan, 'Connect snippet').status).toBe(StepStatus.MANUAL);
  });
});

describe('SvelteKit gets the Vite plugin, not only the client hook', () => {
  const svelteKit = (viteConfig: PlanInput['viteConfig']): ReturnType<typeof buildPlan> =>
    buildPlan(input({ detection: detection(Framework.SVELTEKIT, 0), viteConfig }));

  it('patches vite.config so .svelte components are actually stamped', () => {
    // `init` already installed @reticlehq/vite-plugin for SvelteKit and then never wired it in, so
    // it sat in package.json doing nothing — which is why a SvelteKit app connected fine and every
    // verdict came back with no file:line.
    const plan = svelteKit({ path: 'vite.config.ts', source: VITE_SRC });
    const step = maybeStep(plan, 'Vite plugin');
    expect(step?.status).toBe(StepStatus.APPLY);
    expect(step?.write?.content).toContain('reticle(');
    expect(step?.detail).toContain('data-reticle-source');
  });

  it('still wires the client hook, which is what registers the session', () => {
    const plan = svelteKit(null);
    expect(maybeStep(plan, 'Reticle client hook')).toBeDefined();
  });

  it('falls back to manual instructions when there is no vite config to patch', () => {
    expect(maybeStep(svelteKit(null), 'Vite plugin')?.status).toBe(StepStatus.MANUAL);
  });
});

/**
 * A Vue or Preact app used to get `@reticlehq/react` installed and an all-green report — the report
 * claimed support the project does not have. It now says so in the plan itself.
 */
describe('buildPlan — non-React apps are marked unverified', () => {
  const libStep = (lib: UiLibrary) =>
    maybeStep(
      buildPlan(input({ detection: detection(Framework.VITE, 0, lib) })),
      `${lib} is UNVERIFIED`,
    );
  const gatedLibStep = (framework: Framework, lib: UiLibrary) =>
    maybeStep(
      buildPlan(input({ detection: detection(framework, 0, lib) })),
      `${lib} setup verified, drive unverified`,
    );

  it('flags Vue and Preact apps as a NOTICE — worth reading, but not work to do', () => {
    for (const lib of [UiLibrary.VUE, UiLibrary.PREACT] as const) {
      const s = libStep(lib) ?? gatedLibStep(Framework.VITE, lib);
      // Not MANUAL: the app is wired and working, it is just not covered by a gate. Counting this as
      // an outstanding step made "steps remaining" a number that could never reach zero.
      expect(s?.status).toBe(StepStatus.NOTICE);
    }
    // The note has to be TRUE per library, and it was not. It used to promise every non-React app
    // that source `file:line` works "regardless of UI library", which is right for Preact and wrong
    // for Vue: the plugin stamps JSX and, separately, Svelte components, and a Vue single-file
    // component is neither. Measured on pristine scaffolds — a Svelte counter reports
    // `src/lib/Counter.svelte:5` and the identical drive on Vue reports no `source` at all — so this
    // assertion was pinning a promise a Vue reader could not collect on.
    expect(libStep(UiLibrary.PREACT)?.detail).toContain('does too');
    expect(gatedLibStep(Framework.VITE, UiLibrary.VUE)?.detail).toContain('does NOT come through');
  });

  /**
   * Nuxt was labelled "vue is UNVERIFIED" while the install gate scaffolds Nuxt (and Vite + Vue) from
   * scratch on every change. The label has to match the gate's scaffold list: the SETUP is proven
   * there, the drive is not, and the title says both.
   */
  it('says the setup is verified for a stack the install gate scaffolds', () => {
    for (const framework of [Framework.NUXT, Framework.VITE]) {
      const s = gatedLibStep(framework, UiLibrary.VUE);
      expect(s?.status, framework).toBe(StepStatus.NOTICE);
      expect(s?.detail, framework).toContain('install gate');
      expect(
        maybeStep(
          buildPlan(input({ detection: detection(framework, 0, UiLibrary.VUE) })),
          'vue is UNVERIFIED',
        ),
        framework,
      ).toBeUndefined();
    }
  });

  it('still calls a stack the gate does not scaffold UNVERIFIED', () => {
    const astroVue = maybeStep(
      buildPlan(input({ detection: detection(Framework.ASTRO, 0, UiLibrary.VUE) })),
      'vue is UNVERIFIED',
    );
    expect(astroVue?.detail).toContain('No CI gate covers vue');
    expect(libStep(UiLibrary.PREACT)).toBeDefined();
  });

  it('an UNVERIFIED stack still reports zero manual steps when everything applied', () => {
    const plan = buildPlan(
      input({
        detection: detection(Framework.VITE, 0, UiLibrary.PREACT),
        viteConfig: { path: 'vite.config.ts', source: VITE_SRC },
        options: { port: undefined, mcp: true, install: true },
      }),
    );
    expect(plan.steps.filter((s) => s.status === StepStatus.MANUAL)).toEqual([]);
  });

  it('says nothing for React, and does not double up on SvelteKit (which has its own note)', () => {
    expect(libStep(UiLibrary.REACT)).toBeUndefined();
    expect(
      maybeStep(
        buildPlan(input({ detection: detection(Framework.SVELTEKIT, 0, UiLibrary.SVELTE) })),
        'svelte is UNVERIFIED',
      ),
    ).toBeUndefined();
  });
});

describe('buildPlan — the Cursor rule is a project file, not a machine-wide one', () => {
  const rule = (partial: Partial<PlanInput>) =>
    maybeStep(buildPlan(input({ detectedClients: [cursorClient()], ...partial })), AGENT_RULE_STEP);

  it('is not written into a Claude Code project just because ~/.cursor exists', () => {
    expect(rule({ claudeCli: true, cursorProjectPresent: false })?.write?.path).toBe('CLAUDE.md');
    const steps = buildPlan(
      input({ detectedClients: [cursorClient()], claudeCli: true, cursorProjectPresent: false }),
    ).steps;
    expect(steps.some((s) => '.cursor/rules/reticle.mdc' === s.write?.path)).toBe(false);
  });

  it('is written when the repo itself has a .cursor dir', () => {
    const steps = buildPlan(
      input({ detectedClients: [cursorClient()], claudeCli: true, cursorProjectPresent: true }),
    ).steps;
    expect(steps.some((s) => '.cursor/rules/reticle.mdc' === s.write?.path)).toBe(true);
  });

  it('is written when Cursor is the only agent found', () => {
    expect(rule({ claudeCli: false, cursorProjectPresent: false })?.write?.path).toBe(
      '.cursor/rules/reticle.mdc',
    );
  });
});

describe('buildPlan — Astro', () => {
  /**
   * Astro was the last gated stack whose wiring `init` printed and did not apply — the only ⚠ left
   * on a supported framework. With a config and exactly one layout in hand, both halves are written.
   */
  it('APPLIES both halves when there is a config and exactly one layout', () => {
    const plan = buildPlan(
      input({
        detection: detection(Framework.ASTRO, 19),
        astroConfig: {
          path: 'astro.config.mjs',
          source:
            "import { defineConfig } from 'astro/config';\nexport default defineConfig({});\n",
        },
        astroLayout: {
          path: 'src/layouts/Layout.astro',
          source: '<html><body><slot /></body></html>\n',
        },
      }),
    );
    const config = step(plan, 'Astro config (build target)');
    expect(config.status).toBe(StepStatus.APPLY);
    expect(config.write?.content).toContain('reticle-vite-owning');
    expect(config.write?.content).not.toContain('__RETICLE_TOKEN__');
    const layout = step(plan, 'Connect snippet (Astro)');
    expect(layout.status).toBe(StepStatus.APPLY);
    expect(layout.write?.path).toBe('src/layouts/Layout.astro');
    expect(layout.write?.content).toContain('connectReticle');
    expect(layout.write?.content).toContain('reticle-pairing-token');
    expect(layout.write?.content).not.toContain('await import(');
    const dev = step(plan, 'Astro ReticleDev module');
    expect(dev.status).toBe(StepStatus.APPLY);
    expect(dev.write?.path).toBe('src/components/ReticleDev.ts');
    expect(dev.write?.content).toContain('reticle.connect');
    expect(dev.write?.content).toContain("from '@reticlehq/react'");
    // #677: without this, create-astro's `astro check && astro build` fails on undeclared names.
    const env = step(plan, 'Astro env types (window token)');
    expect(env.status).toBe(StepStatus.APPLY);
    expect(env.write?.path).toBe('src/env.d.ts');
    expect(env.write?.content).toContain('__RETICLE_TOKEN__');
    expect(env.write?.content).toContain('__RETICLE_ROOT__');
  });

  it('falls back to the printed recipe when the layout is ambiguous', () => {
    const plan = buildPlan(
      input({
        detection: detection(Framework.ASTRO, 19),
        astroConfig: { path: 'astro.config.mjs', source: 'export default defineConfig({});\n' },
        astroLayout: null, // zero or several candidates — not init's decision to make
      }),
    );
    expect(step(plan, 'Connect snippet (Astro)').status).toBe(StepStatus.MANUAL);
  });

  it('gets Astro-specific instructions, not the generic HTML connect snippet', () => {
    const plan = buildPlan(input({ detection: detection(Framework.ASTRO, 19) }));
    expect(maybeStep(plan, 'Connect snippet')).toBeUndefined();
    const s = step(plan, 'Connect snippet (Astro)');
    expect(s.status).toBe(StepStatus.MANUAL);
    // The three things that are Astro-specific and wrong in the generic advice.
    expect(s.detail).toContain('__RETICLE_TOKEN__');
    expect(s.detail).toContain('reticle-pairing-token');
    expect(s.detail).toContain('es2022');
    expect(s.detail).toContain('<script>');
    expect(s.detail).toContain('src/components/ReticleDev.ts');
    expect(s.detail).toContain('connectReticle');
    // #677: the manual recipe must name env.d.ts too.
    expect(s.detail).toContain('src/env.d.ts');
  });

  it('installs the kit but no bundler plugin — Astro owns its own Vite', () => {
    const s = step(
      buildPlan(input({ detection: detection(Framework.ASTRO, 19) })),
      'Install dependencies',
    );
    expect(s.detail).toContain('@reticlehq/react');
    expect(s.detail).not.toContain('@reticlehq/vite-plugin');
  });
});

/**
 * `pnpm add -D @reticlehq/react` once installed an older release in one project while npm and yarn
 * took the current one in the next — a stale registry metadata cache, invisible to everyone. A
 * version-skewed SDK against a newer daemon is the -32000 path: the app connects, the protocol
 * disagrees, and nothing names a version.
 */
describe('buildPlan — the SDK is pinned to the CLI version', () => {
  const installStepOf = (sdkVersion?: string) =>
    step(
      buildPlan(
        input({
          detection: detection(Framework.VITE),
          options: {
            port: undefined,
            mcp: true,
            install: true,
            ...(sdkVersion !== undefined ? { sdkVersion } : {}),
          },
        }),
      ),
      'Install dependencies',
    );

  it('asks for the exact version, so a stale cache cannot pick a different one', () => {
    const s = installStepOf('2.3.1');
    expect(s.detail).toContain('@reticlehq/react@2.3.1');
    expect(s.detail).toContain('@reticlehq/vite-plugin@2.3.1');
    expect(s.exec?.args).toContain('@reticlehq/react@2.3.1');
  });

  it('falls back to unpinned when no version is known, rather than installing garbage', () => {
    expect(installStepOf(undefined).detail).toContain('@reticlehq/react');
    expect(installStepOf(undefined).detail).not.toContain('@undefined');
  });
});

/**
 * Every fixture app got the SAME retry note, whatever its package manager and whatever actually went
 * wrong: it blamed pnpm's `minimumReleaseAge` and offered `pnpm config set minimumReleaseAgeExclude`.
 * Two lies in one sentence — the real cause was that the version did not exist yet, and the remedy
 * was a `pnpm config` command handed to a yarn 1 project that will never read it.
 *
 * The note cannot learn the true cause here: it is built at plan time, before anything runs, and
 * `io.exec` returns a bare boolean so the apply layer has no failure text to pass back either. What
 * it CAN stop doing is asserting a cause it does not know, and it can get the remedy right, because
 * `pm` is in scope at the call site and the sibling `installFailureHint(pm)` already branches on it.
 */
describe('the unpinned-retry note does not assert a cause it cannot know', () => {
  const noteFor = (pm: PackageManager): string => {
    const s = step(
      buildPlan(
        input({
          detection: { ...detection(Framework.VITE), packageManager: pm },
          options: { port: undefined, mcp: true, install: true, sdkVersion: '2.5.0' },
        }),
      ),
      'Install dependencies',
    );
    // The unpinned attempt is the LAST rung of the ladder — the one that gives up the pin.
    return s.retries?.at(-1)?.note ?? '';
  };

  it('says the pinned install failed, not WHY, since it cannot know why', () => {
    const note = noteFor(PackageManager.NPM);
    expect(note).toContain('2.5.0');
    expect(
      note,
      'minimumReleaseAge is one possible cause among several — "the version does not exist yet" was the real one',
    ).not.toContain('minimumReleaseAge holds new releases back');
  });

  it('does not hand an npm project a pnpm config command', () => {
    expect(noteFor(PackageManager.NPM)).not.toContain('pnpm config set');
    expect(noteFor(PackageManager.YARN)).not.toContain('pnpm config set');
    expect(noteFor(PackageManager.BUN)).not.toContain('pnpm config set');
  });

  it('still gives pnpm users the remedy that IS theirs', () => {
    expect(noteFor(PackageManager.PNPM)).toContain('minimumReleaseAgeExclude');
  });

  it('always warns about the skew, whichever manager — that is the part that bites', () => {
    for (const pm of [PackageManager.NPM, PackageManager.PNPM, PackageManager.YARN]) {
      expect(noteFor(pm)).toContain('reticle_sessions');
    }
  });
});

/**
 * The generated connect component ships into a JavaScript project as `.jsx`, where SWC parses it as
 * plain JS. A TypeScript cast in the body — `(globalThis as Record<string, unknown>)` — therefore
 * failed to compile and every route served 500: installing Reticle stopped the app booting, for the
 * second time, in the same file. The extension was fixed; the BODY was not. So assert on the body.
 */
describe('the generated Next component is valid JavaScript', () => {
  const body = (): string => {
    const plan = buildPlan(
      input({
        detection: detection(Framework.NEXT),
        nextConfigFile: 'next.config.js',
        nextConfigSource: 'module.exports = {};\n',
        nextLayout: {
          path: 'pages/_app.js',
          source:
            'export default function App({ Component, pageProps }) {\n  return <Component {...pageProps} />;\n}\n',
        },
        nextReticleDevPath: 'components/reticle-dev.jsx',
      }),
    );
    return step(plan, 'ReticleDev component').write?.content ?? '';
  };

  it('contains no TypeScript-only syntax', () => {
    const src = body();
    expect(src, 'an `as` cast does not parse as JavaScript').not.toMatch(
      /\bas\s+(Record|any|unknown|string)\b/,
    );
    expect(src, 'a type annotation does not parse as JavaScript').not.toMatch(
      /:\s*Record<|:\s*string\b|<[A-Z]\w*>/,
    );
  });

  it('carries the capabilities scaffold too — only the Vite path used to get one', () => {
    const plan = buildPlan(
      input({
        detection: detection(Framework.NEXT),
        nextConfigFile: 'next.config.ts',
        nextConfigSource: 'export default {};\n',
        nextLayout: { path: 'app/layout.tsx', source: '<html><body>{children}</body></html>' },
        testids: ['pay', 'nav-home'],
        storeHints: ["registerStore('app', store)"],
      }),
    );
    const src = step(plan, 'ReticleDev component').write?.content ?? '';
    expect(src).toContain('registerCapabilities');
    expect(src).toContain("'pay'");
    // Commented, for the same reason as everywhere else: we cannot know which module exports it.
    for (const line of src.split('\n')) {
      if (line.includes('registerStore')) expect(line.trimStart().startsWith('//')).toBe(true);
    }
  });

  it('still passes the root through, just as a connect option instead of a global assignment', () => {
    const src = body();
    expect(src).toContain('NEXT_PUBLIC_RETICLE_ROOT');
    expect(src).toContain('root');
    expect(src).not.toContain('globalThis');
  });
});

/**
 * The install talks to a REGISTRY, and the fallback never said so.
 *
 * Offline, behind a proxy that blocks npmjs, or pointed at a corporate mirror that is down: the
 * install fails and the hint talked about version pinning and pnpm's maturity window. Both are real
 * causes and neither is this one, so the reader goes hunting through their own dependency versions
 * for a problem that is entirely about reachability.
 *
 * The registry is worth naming for every package manager, because every one of them fetches.
 */
describe('a failed dependency install names the registry', () => {
  const installFallback = (pm: PackageManager): string => {
    const plan = buildPlan(
      input({
        detection: { ...detection(Framework.VITE), packageManager: pm },
        // The fallback only exists on an APPLY step — a manual step prints the command instead.
        options: { port: undefined, mcp: true, install: true },
      }),
    );
    return plan.steps.find((s) => 'Install dependencies' === s.title)?.exec?.fallback ?? '';
  };

  it('names the registry whatever the package manager', () => {
    for (const pm of [PackageManager.NPM, PackageManager.PNPM, PackageManager.YARN]) {
      expect(installFallback(pm)).toContain('registry');
    }
  });

  // Still says the pnpm-specific thing: the maturity hold is a real cause and this does not replace it.
  it('keeps the pnpm maturity hint beside it', () => {
    expect(installFallback(PackageManager.PNPM)).toContain('minimumReleaseAge');
  });

  // #683: a symlinked pnpm store (a git worktree, or an A/B harness) fails with
  // ERR_PNPM_UNEXPECTED_VIRTUAL_STORE, a cause the hint did not name at all.
  it('names the symlinked virtual-store cause on pnpm', () => {
    expect(installFallback(PackageManager.PNPM)).toContain('ERR_PNPM_UNEXPECTED_VIRTUAL_STORE');
  });

  it('does not hand a non-pnpm project a pnpm virtual-store remedy', () => {
    for (const pm of [PackageManager.NPM, PackageManager.YARN]) {
      expect(installFallback(pm)).not.toContain('ERR_PNPM_UNEXPECTED_VIRTUAL_STORE');
    }
  });
});

/**
 * An ERESOLVE peer conflict must not be the end of the install.
 *
 * Reported from a Create React App repo: `init` ran a plain `npm i -D @reticlehq/react`, npm died on
 * ERESOLVE, and because the install failed the connect module and the entry snippet were skipped
 * too — the first run produced no wiring at all. That repo requires `--legacy-peer-deps`, documented
 * in its own agent rules and used by every CI buildspec it has.
 *
 * Detecting it up front does not work, and that is worth stating: when `legacy-peer-deps=true` IS in
 * an `.npmrc`, npm already applies it on its own and the first attempt succeeds. The repos that fail
 * are exactly the ones carrying the requirement somewhere npm does not read. So the signal is the
 * FAILURE, and the retry ladder is the right place for it.
 *
 * Ordered by how much it gives up. `--legacy-peer-deps` keeps the version pin and only relaxes peer
 * resolution; the unpinned retry gives up the pin, which is the thing that keeps SDK and daemon in
 * step. Trying the cheaper concession first means a peer conflict no longer costs the pin as well.
 */
describe('a peer-dependency conflict gets its own retry before the pin is given up', () => {
  const retriesFor = (pm: PackageManager): { args: string[]; note: string }[] => {
    const s = step(
      buildPlan(
        input({
          detection: { ...detection(Framework.VITE), packageManager: pm },
          options: { port: undefined, mcp: true, install: true, sdkVersion: '2.5.0' },
        }),
      ),
      'Install dependencies',
    );
    return (s.retries ?? []).map((r) => ({ args: r.args, note: r.note }));
  };

  it('tries --legacy-peer-deps on npm, and tries it FIRST', () => {
    const retries = retriesFor(PackageManager.NPM);
    const legacy = retries.findIndex((r) => r.args.includes('--legacy-peer-deps'));
    expect(legacy, 'npm must get a peer-conflict retry at all').toBeGreaterThanOrEqual(0);
    expect(legacy, 'it concedes less than dropping the pin, so it goes first').toBe(0);
  });

  it('keeps the version pin on the peer-conflict retry', () => {
    const legacy = retriesFor(PackageManager.NPM).find((r) =>
      r.args.includes('--legacy-peer-deps'),
    );
    expect(
      legacy?.args.some((a) => a.includes('@2.5.0')),
      'the whole point is conceding peers WITHOUT conceding the version',
    ).toBe(true);
  });

  it('says what it relaxed, because a silent peer override is a lie by omission', () => {
    const legacy = retriesFor(PackageManager.NPM).find((r) =>
      r.args.includes('--legacy-peer-deps'),
    );
    expect(legacy?.note).toContain('peer');
  });

  it('does not offer it to package managers that do not have the flag', () => {
    for (const pm of [PackageManager.PNPM, PackageManager.YARN, PackageManager.BUN]) {
      expect(
        retriesFor(pm).some((r) => r.args.includes('--legacy-peer-deps')),
        `${pm} has no --legacy-peer-deps`,
      ).toBe(false);
    }
  });

  it('still ends with the unpinned attempt, for every manager', () => {
    for (const pm of [PackageManager.NPM, PackageManager.PNPM, PackageManager.YARN]) {
      const last = retriesFor(pm).at(-1);
      expect(last?.note, `${pm} keeps its unpinned last resort`).toContain('reticle_sessions');
    }
  });
});

const ELECTRON_VITE_SRC = `import { defineConfig } from 'electron-vite';
import vue from '@vitejs/plugin-vue';
export default defineConfig({
  main: { plugins: [] },
  renderer: { plugins: [vue()] },
});
`;

const ELECTRON_PRELOAD_SRC = `import { contextBridge } from 'electron';
`;

const ELECTRON_MAIN_SRC = `import { BrowserWindow } from 'electron';
function createWindow() {
  const mainWindow = new BrowserWindow({ width: 800 });
  mainWindow.loadURL('http://localhost');
}
`;

describe('buildPlan — electron-vite', () => {
  const electronPlan = (): ReturnType<typeof buildPlan> =>
    buildPlan(
      input({
        detection: detection(Framework.ELECTRON_VITE, 0, UiLibrary.VUE),
        electronViteConfig: { path: 'electron.vite.config.ts', source: ELECTRON_VITE_SRC },
        electronPreload: { path: 'src/preload/index.ts', source: ELECTRON_PRELOAD_SRC },
        electronMain: { path: 'src/main/index.ts', source: ELECTRON_MAIN_SRC },
      }),
    );

  it('dispatches to the electron-vite steps, not the generic Vite path', () => {
    const plan = electronPlan();
    expect(plan.framework).toBe(Framework.ELECTRON_VITE);
    expect(step(plan, 'Vite plugin (electron-vite renderer)').status).toBe(StepStatus.APPLY);
    expect(step(plan, 'Vite plugin (electron-vite renderer)').write?.path).toBe(
      'electron.vite.config.ts',
    );
    expect(maybeStep(plan, 'Vite plugin')).toBeUndefined();
  });

  // `npm create vite --template vanilla-ts` was handed `@reticlehq/react`: a package that peers on
  // React, into an app with none.
  it('installs the sensor, not the React kit, into plain Vite with no known renderer', () => {
    const packages = frameworkPackages(Framework.VITE, UiLibrary.UNKNOWN);
    expect(packages).toEqual(['@reticlehq/browser', '@reticlehq/vite-plugin']);
  });

  it('keeps the kit for an unknown renderer where the framework implies React', () => {
    expect(frameworkPackages(Framework.NEXT, UiLibrary.UNKNOWN)).toContain('@reticlehq/react');
  });

  it('installs the sensor and the Electron helper, not the React kit, for Vue', () => {
    const packages = frameworkPackages(Framework.ELECTRON_VITE, UiLibrary.VUE);
    expect(packages).toContain('@reticlehq/browser');
    expect(packages).toContain('@reticlehq/vite-plugin');
    expect(packages).toContain('@reticlehq/electron');
    expect(packages).not.toContain('@reticlehq/react');
  });

  it('carries no MANUAL step for the conventional electron-vite shape', () => {
    const plan = electronPlan();
    const manual = plan.steps.filter(
      (s) => s.status === StepStatus.MANUAL && s.title !== 'Install dependencies',
    );
    expect(manual.map((s) => s.title)).toEqual([]);
    expect(step(plan, 'Electron preload (IPC shim)').status).toBe(StepStatus.APPLY);
    expect(step(plan, 'Electron capture (screenshots)').status).toBe(StepStatus.APPLY);
    const written = step(plan, 'Vite plugin (electron-vite renderer)').write?.content ?? '';
    expect(written).toContain('desktop: true');
    expect(written.slice(written.indexOf('renderer:'))).toContain('reticle(');
    expect(written.slice(written.indexOf('main:'), written.indexOf('renderer:'))).not.toContain(
      'reticle(',
    );
  });
});

describe('init --hooks', () => {
  const HOOK_STEP = 'Claude Code Stop hook';

  it('adds the Stop hook step only when asked', () => {
    const asked = buildPlan(input({ hooks: true, claudeSettingsContent: null }));
    expect(asked.steps.find((s) => s.title === HOOK_STEP)?.status).toBe(StepStatus.APPLY);
  });

  // The install gate diffs the plan against a recorded baseline, so the default must not move.
  it('leaves the default plan exactly as it was', () => {
    expect(buildPlan(input({})).steps.some((s) => s.title === HOOK_STEP)).toBe(false);
  });
});

describe('Next ReticleDev component planning in buildPlan', () => {
  it('produces a NOTICE step and no connect MANUAL step when only SDK version read is missing (exit 0 candidate)', () => {
    const plan = buildPlan(
      input({
        detection: detection(Framework.NEXT),
        nextConfigFile: 'next.config.mjs',
        nextConfigSource: 'export default {};',
        nextReticleDevExists: true,
        nextReticleDevSource:
          'const url = process.env.NEXT_PUBLIC_RETICLE_URL; reticle.connect({ ...(url ? { url } : {}) });',
      }),
    );
    const devStep = plan.steps.find((s) => StepTitle.RETICLE_DEV_COMPONENT === s.title);
    expect(devStep?.status).toBe(StepStatus.ALREADY);
    const noticeStep = plan.steps.find(
      (s) => StepTitle.RETICLE_DEV_COMPONENT === s.title && StepStatus.NOTICE === s.status,
    );
    expect(noticeStep).toBeDefined();
    expect(noticeStep?.detail).toContain('NEXT_PUBLIC_RETICLE_SDK_VERSION');

    // A connect-blocking manual step would fail the run / exit non-zero; ensure none exists
    const manualConnectSteps = plan.steps.filter(
      (s) => StepStatus.MANUAL === s.status && StepTitle.RETICLE_DEV_COMPONENT === s.title,
    );
    expect(manualConnectSteps).toHaveLength(0);
  });
});
