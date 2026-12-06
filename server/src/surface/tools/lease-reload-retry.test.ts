import { describe, expect, it } from 'vitest';
import { ReticleTool } from '@reticlehq/core';
import type { SessionManager } from '@/portal/session/session-manager.js';
import { STEP_MAY_HAVE_RUN } from '@/portal/session/session-reconnect.js';
import type { ToolDef } from './tool-kit.js';
import type { ToolDeps } from './tools.js';
import { runTool } from './invoke-tool.js';

const OPEN =
  "no connected session with id 'lease-1'. Lease 'lease-1' is still open on https://a.test/login, but that page has no Reticle reader";

/** A tool that fails once with the open-lease refusal, the way a call in a page load's gap does. */
function failingOnce(name: string, calls: { n: number }): ToolDef {
  const tool: ToolDef = {
    name,
    description: 'test tool',
    inputSchema: {},
    handler: () => {
      calls.n += 1;
      if (1 === calls.n) {
        return Promise.reject(new Error(OPEN));
      }
      return Promise.resolve({ ok: true });
    },
  };
  return tool;
}

/** Deps whose lease tab is back on the first poll after the failure. */
function deps(): ToolDeps {
  let polls = 0;
  const sessions: Partial<SessionManager> = {
    resolve: () => {
      throw new Error(OPEN);
    },
    get: () => (++polls >= 1 ? ({ id: 'lease-1' } as never) : undefined),
    list: () => [] as ReturnType<SessionManager['list']>,
  };
  return { sessions: sessions as SessionManager, now: () => 0 } as unknown as ToolDeps;
}

// Seen on two of five long tasks: a call that landed while a leased tab loaded a page ended the
// drive. A side agent's review of the first fix: retrying ANY step could click "Pay" twice, because
// the action may have run before the page loaded. Only a tool that reads is called again.
describe('a call that lands while its leased tab loads a page', () => {
  it('is called again when it only reads', async () => {
    const calls = { n: 0 };
    const result = await runTool(failingOnce(ReticleTool.LOOK, calls), deps(), {
      sessionId: 'lease-1',
    });
    expect(calls.n).toBe(2);
    expect(JSON.stringify(result)).toContain('ok');
  });

  it('is never called again when it acts, and says the step may have run', async () => {
    const calls = { n: 0 };
    const result = await runTool(failingOnce(ReticleTool.ACT, calls), deps(), {
      sessionId: 'lease-1',
      ref: 'e1',
      action: 'click',
    }).catch((error: unknown) => error);
    expect(calls.n).toBe(1);
    expect(JSON.stringify(result instanceof Error ? result.message : result)).toContain(
      STEP_MAY_HAVE_RUN.slice(0, 40),
    );
  });
});
