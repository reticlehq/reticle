import { ReticleCommand } from '@reticlehq/core';
import { describe, expect, it } from 'vitest';

import type { UiDriver, UiRead } from '../driver.js';
import { UiRole } from '../ui-node.js';
import type { UiNode } from '../ui-node.js';
import { PeerCommands } from './commands.js';

function node(role: UiRole, name: string, more: Partial<UiNode> = {}): UiNode {
  return { role, name, states: [], children: [], ...more };
}

/** Finder with two windows, each with pictures of its files. */
function finder(): UiRead {
  const window = (name: string, x: number): UiNode =>
    node(UiRole.WINDOW, name, {
      frame: [x, 0, 300, 300],
      children: [
        node(UiRole.IMAGE, `${name} a`, { frame: [x + 10, 10, 40, 40] }),
        node(UiRole.IMAGE, `${name} b`, { frame: [x + 60, 10, 40, 40] }),
      ],
    });
  const root = node(UiRole.APPLICATION, 'Finder', {
    children: [window('Documents', 0), window('Downloads', 400)],
  });
  return { root, unread: 0, unmapped: [] };
}

function looking(read: () => UiRead = finder): PeerCommands {
  const driver: UiDriver = {
    subject: () => ({ app: 'Finder', pid: 9 }),
    read: () => Promise.resolve(read()),
    reach: () => Promise.resolve({ reach: 'yes' }),
    act: () => Promise.reject(new Error('this test does not act')),
  };
  return new PeerCommands({ driver, emit: () => undefined });
}

async function windowRef(commands: PeerCommands, name: string): Promise<string> {
  const found = (await commands.answer(ReticleCommand.QUERY, { role: UiRole.WINDOW, name })) as {
    elements: { ref: string }[];
  };
  return found.elements[0]?.ref ?? '';
}

// `find` with `scope` set to one Finder window gave the pictures of every window of the app.
describe('scope on a computer session', () => {
  it('limits a find to the subtree of the ref', async () => {
    const commands = looking();
    const scope = await windowRef(commands, 'Downloads');
    const found = (await commands.answer(ReticleCommand.QUERY, {
      by: 'role',
      value: UiRole.IMAGE,
      scope,
    })) as { elements: { name: string }[]; count: number };
    expect(found.elements.map((e) => e.name)).toEqual(['Downloads a', 'Downloads b']);
    expect(found.count).toBe(2);
  });

  it('limits a look at the page to the subtree of the ref', async () => {
    const commands = looking();
    const scope = await windowRef(commands, 'Documents');
    const page = (await commands.answer(ReticleCommand.SNAPSHOT, { scope })) as {
      tree: string;
      nodes: number;
    };
    expect(page.tree).toContain('Documents a');
    expect(page.tree).not.toContain('Downloads');
    expect(page.nodes).toBe(3);
  });

  it('says that a scope names nothing, and does not give the whole tree', async () => {
    const commands = looking();
    const page = (await commands.answer(ReticleCommand.SNAPSHOT, { scope: 'e999' })) as {
      tree: string;
      scopeMissing?: boolean;
    };
    expect(page.scopeMissing).toBe(true);
    expect(page.tree).toBe('');
  });
});

// A look with `limit: 60` gave the whole tree of 403 elements, and the note said the SDK does not
// know `limit`. The realm owns this tree, so it cuts it, and says what it left out.
describe('limit on a computer session', () => {
  it('gives a document-order prefix, says it is cut, and lists the refs it did not enter', async () => {
    const commands = looking();
    const downloads = await windowRef(commands, 'Downloads');
    const page = (await commands.answer(ReticleCommand.SNAPSHOT, { maxNodes: 3 })) as {
      tree: string;
      nodes: number;
      truncated: boolean;
      unread?: string[];
    };
    expect(page.nodes).toBe(3);
    expect(page.tree.split('\n')).toHaveLength(3);
    expect(page.truncated).toBe(true);
    expect(page.tree).not.toContain('Downloads');
    expect(page.unread).toContain(downloads);
  });

  // A real window cut at 60 elements answered unread: []: each element after the cut was a group
  // with no name, which got no ref, so the list named nothing the agent could read with scope.
  it('names a ref for each part it did not enter, also for a group with no name', async () => {
    const page = (): UiRead => ({
      root: node(UiRole.APPLICATION, 'Dia', {
        children: [
          node(UiRole.WINDOW, 'Task', {
            frame: [0, 0, 300, 300],
            children: [
              node(UiRole.GROUP, '', {
                frame: [0, 0, 300, 300],
                children: [node(UiRole.BUTTON, 'Go', { frame: [10, 10, 40, 20] })],
              }),
            ],
          }),
        ],
      }),
      unread: 0,
      unmapped: [],
    });
    const commands = looking(page);
    const cut = (await commands.answer(ReticleCommand.SNAPSHOT, { maxNodes: 2 })) as {
      truncated: boolean;
      unread?: string[];
    };
    expect(cut.truncated).toBe(true);
    expect(cut.unread).toHaveLength(1);
    const inside = (await commands.answer(ReticleCommand.SNAPSHOT, {
      scope: cut.unread?.[0],
    })) as { tree: string };
    expect(inside.tree).toContain('button "Go"');
  });

  it('is not cut when the tree is smaller than the limit', async () => {
    const page = (await looking().answer(ReticleCommand.SNAPSHOT, { maxNodes: 60 })) as {
      truncated: boolean;
      unread?: string[];
    };
    expect(page.truncated).toBe(false);
    expect(page.unread).toBeUndefined();
  });
});

// A Finder session with its windows on another Space: find gave 0 elements and no reason.
describe('an application whose windows are on another Space', () => {
  const away = (): UiRead => ({
    root: node(UiRole.APPLICATION, 'Finder'),
    unread: 0,
    unmapped: [],
    windowsNotOnScreen: 2,
  });

  it('says so in the answer to a find, with the count and what to do', async () => {
    const found = (await looking(away).answer(ReticleCommand.QUERY, {
      by: 'role',
      value: UiRole.IMAGE,
    })) as { count: number; readable?: boolean; why?: string };
    expect(found.count).toBe(0);
    expect(found.readable).toBe(false);
    expect(found.why).toContain('2 window(s)');
    expect(found.why).toContain('restore');
  });

  it('says so in a look at the page', async () => {
    const page = (await looking(away).answer(ReticleCommand.SNAPSHOT, {})) as {
      windows: number;
      readable?: boolean;
    };
    expect(page.windows).toBe(0);
    expect(page.readable).toBe(false);
  });
});
