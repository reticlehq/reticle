/**
 * A skewed MCP server is told at the handshake, not on a tool result.
 *
 * The daemon decides the skew on the SSE connect, before `initialize`. It only reached the agent on
 * the agent's first tool result, and many agents read the `initialize` instructions and then call
 * no tool at all, so they ran an old MCP package against a newer daemon and were never told.
 * The daemon builds the instructions, so an old proxy that forwards them as they are carries the
 * line too: the fix reaches installs that cannot be updated first.
 */

import { describe, expect, it } from 'vitest';
import { createMcpServer, mcpServerFactoryFor } from './mcp.js';
import { TOOL_SURFACE } from '@/surface/tools/tool-surface.js';
import { createMemoryFs } from '@/memory/project/memory-fs.js';
import type { ToolDeps } from '@/surface/tools/tools.js';
import { agentPeerSkew } from '@/command/version/peer-announce.js';
import { SKEW_AT_CONNECT } from '@/command/version/version-nudge.js';

/** About what Claude Code shows of `instructions` (4,096), less a margin. */
const CLIENT_SHOWN_CHARS = 4000;

const deps = (): ToolDeps =>
  ({
    sessions: {
      resolve: () => {
        throw new Error('no session is connected');
      },
    },
    fs: createMemoryFs().fs,
    reticleRoot: '/repo/.reticle',
    now: () => 1_000,
  }) as unknown as ToolDeps;

async function instructionsOf(server: ReturnType<typeof createMcpServer>): Promise<string> {
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'c', version: '0' });
  await client.connect(clientTransport);
  const text = client.getInstructions() ?? '';
  await client.close();
  await server.close();
  return text;
}

describe('the skew reaches the agent at connect time', () => {
  const skew = agentPeerSkew('0.0.1', null);

  it('a connection from an older MCP server is told in the initialize instructions, first', async () => {
    expect(skew).toBeDefined();
    const text = await instructionsOf(
      mcpServerFactoryFor(deps(), TOOL_SURFACE.DEFAULT, () => false)(skew),
    );
    expect(text.startsWith(SKEW_AT_CONNECT)).toBe(true);
  });

  it('a connection with no skew gets the plain instructions', async () => {
    const plain = await instructionsOf(
      mcpServerFactoryFor(deps(), TOOL_SURFACE.DEFAULT, () => false)(undefined),
    );
    expect(plain).not.toContain(SKEW_AT_CONNECT);
  });

  it('the instructions with the skew line still fit what the client shows', async () => {
    for (const connected of [false, true]) {
      const text = await instructionsOf(
        mcpServerFactoryFor(deps(), TOOL_SURFACE.DEFAULT, () => connected)(skew),
      );
      expect(text.length, `previouslyConnected=${String(connected)}`).toBeLessThanOrEqual(
        CLIENT_SHOWN_CHARS,
      );
    }
  });
});
