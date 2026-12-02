/**
 * Asked for (4.0): the control panel shows every step an agent takes, in every realm. Each action
 * tool that runs through the dispatcher says a `step` on the hook bus, with the session it acts in,
 * the page, and the agent. A typed value is never in it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HookEvent, type HookPayload } from '@reticlehq/core/hooks';
import { ReticleTool, SessionState } from '@reticlehq/core';
import type { Session } from '@/portal/session/session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';
import { onHook, resetHooks } from '@/hooks/hook-bus.js';
import { runTool } from './invoke-tool.js';
import type { ToolDef, ToolDeps } from './tool-kit.js';

afterEach(() => resetHooks());

const known: Record<string, unknown> = {
  id: 'tab-1',
  url: 'http://localhost:3000/checkout',
  getState: () => SessionState.ACTIVE,
  inboxSize: () => 0,
  drainInbox: () => [],
  health: () => ({ lastSeenMs: 0, throttled: false, focused: true }),
  throttled: () => false,
  isEnded: () => false,
  versionSkew: undefined,
  sdkVersion: undefined,
  runtime: undefined,
};
// Every other part of a session the dispatcher reaches for answers nothing: this test is about the step.
const tab = new Proxy(known, {
  get: (target, key: string) => (key in target ? target[key] : () => undefined),
}) as unknown as Session;

const deps = {
  sessions: { resolve: () => tab, all: () => [tab] } as unknown as SessionManager,
  reticleRoot: '/tmp/reticle-step-hook/.reticle',
  now: () => 0,
  attachId: 'agent-a',
} as unknown as ToolDeps;

const act: ToolDef = {
  name: ReticleTool.ACT,
  description: 'test',
  inputSchema: {},
  handler: () => Promise.resolve({ dispatched: true }),
};

describe('a step on the hook bus for each action', () => {
  it('names the action, the session, the page and the agent, never the typed text', async () => {
    const steps: HookPayload[] = [];
    onHook(HookEvent.STEP, (p) => steps.push(p));
    await runTool(act, deps, {
      action: 'fill',
      target: { label: 'Card' },
      args: { value: '4242' },
    });
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      tool: ReticleTool.ACT,
      sessionId: 'tab-1',
      url: 'http://localhost:3000/checkout',
      agent: 'agent-a',
    });
    expect(JSON.stringify(steps[0])).not.toContain('4242');
  });
});
