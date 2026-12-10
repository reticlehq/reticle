/**
 * `look { action: "page", limit }` caps the tree (founder decision for 4.0, after #1536).
 *
 * The MCP instructions say `limit` caps descriptors on every tool, so agents sent it to the page
 * too. It was refused there, because the page never read it. Now the page reads it: the browser
 * stops its walk at `limit` elements and says so with `truncated` and the refs it did not read
 * (`unread`), so a capped tree is never mistaken for the whole page. An older page SDK ignores the
 * cap; the answer then says the tree is bigger than asked, instead of passing it off as capped.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ReticleCommand, ReticleTool } from '@reticlehq/core';
import type { ToolDeps } from './tool-kit.js';
import { MERGED_TOOLS, TOOLS } from './tools.js';

function look(result: Record<string, unknown>) {
  const sent: { name: string; args: Record<string, unknown> }[] = [];
  const session = {
    id: 's1',
    url: 'http://localhost:3000/',
    command: (name: string, args: Record<string, unknown>) => {
      sent.push({ name, args });
      return Promise.resolve({ kind: 'command_result', id: 'c', ok: true, result });
    },
  };
  const deps = { sessions: { resolve: () => session } } as unknown as ToolDeps;
  const tool = MERGED_TOOLS.find((t) => t.name === ReticleTool.LOOK);
  if (tool === undefined) {
    throw new Error('no look tool');
  }
  return { sent, call: (args: Record<string, unknown>) => tool.handler(deps, args) };
}

describe('look { action: "page", limit }: a capped tree that says it is capped', () => {
  it('asks the page for at most `limit` elements', async () => {
    const { sent, call } = look({ tree: '- button "Pay"', nodes: 5, truncated: true });
    await call({ action: 'page', limit: 5 });
    const snapshot = sent.find((c) => ReticleCommand.SNAPSHOT === c.name);
    expect(snapshot?.args['maxNodes']).toBe(5);
  });

  it('asks for no cap of its own when no limit is given', async () => {
    const { sent, call } = look({ tree: '- main', nodes: 1 });
    await call({ action: 'page' });
    expect(sent.find((c) => ReticleCommand.SNAPSHOT === c.name)?.args).not.toHaveProperty(
      'maxNodes',
    );
  });

  it('says so when the page sent more than asked (an SDK that does not know the cap)', async () => {
    const { call } = look({ tree: '- a\n- b\n- c', nodes: 40 });
    const result = (await call({ action: 'page', limit: 5 })) as { note?: string };
    expect(result.note).toContain('limit');
  });

  it('forwards unreadElements and declares it on the snapshot outputSchema (#2648)', async () => {
    const payload = {
      tree: '- button "Pay"',
      nodes: 1,
      truncated: true,
      unread: ['e2', 'e3'],
      unreadElements: 52,
      unreadElementsCapped: true,
      unreadOverflow: true,
    };
    const { call } = look(payload);
    const result = (await call({ action: 'page', limit: 1 })) as {
      unread?: string[];
      unreadElements?: number;
      unreadOverflow?: boolean;
    };
    expect(result.unread).toEqual(['e2', 'e3']);
    expect(result.unreadElements).toBe(52);
    expect(result.unreadOverflow).toBe(true);

    const snapshotTool = TOOLS.find((t) => ReticleTool.SNAPSHOT === t.name);
    if (snapshotTool?.outputSchema === undefined) {
      throw new Error('no snapshot outputSchema');
    }
    const parsed = z.object(snapshotTool.outputSchema).parse(result);
    expect(parsed['unreadElements']).toBe(52);
    expect(parsed['unreadElementsCapped']).toBe(true);
    expect(parsed['unreadOverflow']).toBe(true);
  });
});
