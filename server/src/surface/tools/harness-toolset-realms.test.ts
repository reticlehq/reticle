import { describe, expect, it } from 'vitest';
import { ReticleTool } from '@reticlehq/core';
import type { ToolDeps } from './tools.js';
import { reticleToolset } from './harness-toolset.js';

/** The dependency bag is never reached: every assertion here is about the ADVERTISED surface. */
const NO_DEPS = {} as unknown as ToolDeps;

/*
 * Seen from Reticle Desktop: "Open Granola, copy the last meeting, and give it to Claude Desktop" was
 * answered "I cannot control Claude Desktop". A drive the platform plans in the person's apps needs
 * to open each app, read it and act in it, and to name the app session each call is for. It must not
 * get what a remote caller is never given (other tabs, deleting saved work, the local model).
 */
describe('the tools of a drive in the person’s apps', () => {
  const tools = reticleToolset(NO_DEPS, { realms: true }).tools;
  const named = tools.map((t) => t.name);

  it('open, read, act in and close an app', () => {
    for (const name of [
      ReticleTool.OPEN_REALM,
      ReticleTool.CLOSE_REALM,
      ReticleTool.SNAPSHOT,
      ReticleTool.QUERY,
      ReticleTool.ACT,
      ReticleTool.ACT_AND_WAIT,
      ReticleTool.ASSERT,
    ]) {
      expect(named).toContain(name);
    }
  });

  it('name the app session each call is for', () => {
    const act = tools.find((t) => ReticleTool.ACT_AND_WAIT === t.name);
    expect(JSON.stringify(act?.inputSchema)).toContain('sessionId');
  });

  it('never reach what a remote caller is never given', async () => {
    const reached = await reticleToolset(NO_DEPS, { realms: true }).invoke(ReticleTool.RUN, {
      tool: ReticleTool.FEEDBACK,
      args: {},
    });
    const refused = reached as { error: string; available: string[] };
    expect(refused.error).toContain('unknown tool');
    const available = refused.available;
    expect(available).not.toContain(ReticleTool.SESSION);
    expect(available).toContain(ReticleTool.OPEN_REALM);
  });
});
