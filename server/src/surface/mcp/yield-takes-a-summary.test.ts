/**
 * `reticle_session { action: "yield" }` takes the summary that agents send with it.
 *
 * Measured in the field on current releases: the most common refused call was a yield with
 * `summary`, often with `claim` and a `mode` outside `waiting|ask` ("done"). Those are the arguments
 * of `end`, which shares the merged tool. The refusal cost the agent a turn at the moment it
 * finished its work, and some agents stopped there without handing the tab back.
 *
 * A yield only hands the tab back, and the next call revives it, so the call now goes through:
 * `summary` shows on the panel like `note`, a `mode` that is not `ask` reads as `waiting`, and a
 * `claim` is not graded. The answer says what it read and what it did not use (rule 11).
 */
import { describe, expect, it } from 'vitest';
import { ReticleTool } from '@reticlehq/core';
import { createMcpServer } from './mcp.js';
import { TOOL_SURFACE } from '@/surface/tools/tool-surface.js';
import type { ToolDeps } from '@/surface/tools/tools.js';

/** No tab connected: yield then answers without a session, which is enough to pass validation. */
const deps = (): ToolDeps =>
  ({
    sessions: {
      count: () => 0,
      resolve: () => {
        throw new Error('no session is connected');
      },
    },
  }) as unknown as ToolDeps;

async function callYield(args: Record<string, unknown>): Promise<{ error: boolean; text: string }> {
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const server = createMcpServer(deps(), TOOL_SURFACE.DEFAULT);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'c', version: '0' });
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: ReticleTool.SESSION,
      arguments: { action: 'yield', ...args },
    });
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content
      .map((b) => {
        const text = (b as { text?: unknown }).text;
        return 'string' === typeof text ? text : '';
      })
      .join(' ');
    return { error: true === result.isError, text };
  } finally {
    await client.close();
    await server.close();
  }
}

describe('a yield with the arguments of end', () => {
  it('goes through with a summary, a claim and a mode that is not a mode', async () => {
    const answer = await callYield({
      mode: 'done',
      summary: 'Added the Reset button.',
      claim: 'pass',
    });
    expect(answer.text).not.toMatch(/Unknown parameter|Invalid option/i);
    expect(answer.error).toBe(false);
    expect(answer.text).toContain('"yielded":true');
  });

  it('says that the mode it did not know was read as waiting, and that the claim was not graded', async () => {
    const answer = await callYield({ mode: 'done', claim: 'pass' });
    expect(answer.text).toContain('"mode":"waiting"');
    expect(answer.text).toMatch(/done/);
    expect(answer.text).toMatch(/claim/);
    expect(answer.text).toMatch(/end/);
  });

  it('still takes the documented call as it was', async () => {
    const answer = await callYield({ mode: 'ask', note: 'Which colour?' });
    expect(answer.error).toBe(false);
    expect(answer.text).toContain('"mode":"ask"');
  });
});
