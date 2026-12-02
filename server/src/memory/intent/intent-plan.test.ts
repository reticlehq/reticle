/**
 * `plan` on reticle_intent declare: the agent's steps reach its tab, so the run bar says "4 of 9".
 */
import { describe, expect, it } from 'vitest';
import { ReticleCommand } from '@reticlehq/core';
import { createMemoryFs } from '@/memory/project/memory-fs.js';
import type { ToolDeps } from '@/surface/tools/tools.js';
import { INTENT_TOOLS } from './intent-tools.js';

const pushed: { name: string; args: object }[] = [];

function deps(tab: boolean): ToolDeps {
  const { fs } = createMemoryFs();
  return {
    fs,
    reticleRoot: '/repo/.reticle',
    now: () => 1,
    sessions: {
      resolve: () => {
        if (!tab) {
          throw new Error('no session');
        }
        return { pushView: (name: string, args: object) => void pushed.push({ name, args }) };
      },
      count: () => (tab ? 1 : 0),
    },
  } as unknown as ToolDeps;
}

const intentTool = INTENT_TOOLS[0];
const steps = ['Open checkout', 'Pay with the test card', 'See the receipt'];

describe('plan on reticle_intent', () => {
  it('a plan alone is sent to the tab, and the answer says it was shown', async () => {
    pushed.length = 0;
    const out = await intentTool?.handler(deps(true), { action: 'declare', plan: steps });
    expect(out).toMatchObject({ plan: { steps: 3, shown: true } });
    expect(pushed).toEqual([{ name: ReticleCommand.AGENT_PLAN, args: { steps } }]);
  });

  it('goes beside a request and intents, and nothing else changes', async () => {
    const out = (await intentTool?.handler(deps(true), {
      action: 'declare',
      request: 'make checkout work',
      plan: steps,
      intents: [{ id: 'pay', statement: 'paying shows the receipt with the order number' }],
    })) as { intents: unknown[]; plan: unknown };
    expect(out.intents).toHaveLength(1);
    expect(out.plan).toEqual({ steps: 3, shown: true });
  });

  it('with no tab open, says so instead of failing', async () => {
    const out = await intentTool?.handler(deps(false), { action: 'declare', plan: steps });
    expect(out).toMatchObject({ plan: { steps: 3, shown: false } });
  });

  it('refuses an empty plan, so a wrong call is not read as a plan of zero steps', async () => {
    await expect(
      intentTool?.handler(deps(true), { action: 'declare', plan: [] }),
    ).rejects.toThrow();
  });
});
