import { ActionType, ReticleCommand } from '@reticlehq/core';
import { describe, expect, it } from 'vitest';

import type { CaptureHow, UiDriver, UiRead } from '../driver.js';
import { UiRole } from '../ui-node.js';
import type { UiNode } from '../ui-node.js';
import { PeerCommands } from './commands.js';

function node(role: UiRole, name: string, more: Partial<UiNode> = {}): UiNode {
  return { role, name, states: [], children: [], ...more };
}

const DMG: readonly [number, number, number, number] = [0, 0, 900, 700];
const RETICLE: readonly [number, number, number, number] = [100, 100, 400, 300];

/** Finder with two windows: the first one in the tree is in front, the second is not the largest. */
function finder(): UiRead {
  const root = node(UiRole.APPLICATION, 'Finder', {
    children: [
      node(UiRole.WINDOW, 'Reticle', {
        frame: RETICLE,
        children: [node(UiRole.BUTTON, 'Open', { frame: [120, 120, 60, 20] })],
      }),
      node(UiRole.WINDOW, 'dmg', {
        frame: DMG,
        children: [node(UiRole.BUTTON, 'Eject', { frame: [800, 600, 60, 20] })],
      }),
    ],
  });
  return { root, unread: 0, unmapped: [] };
}

function picturing(): { commands: PeerCommands; asked: (CaptureHow | undefined)[] } {
  const asked: (CaptureHow | undefined)[] = [];
  const driver: UiDriver = {
    subject: () => ({ app: 'Finder', pid: 9 }),
    read: () => Promise.resolve(finder()),
    reach: () => Promise.resolve({ reach: 'yes' }),
    act: () =>
      Promise.resolve({
        delivered: true,
        reachable: true,
        settled: true,
        before: finder(),
        after: finder(),
      }),
    capture: (how) => {
      asked.push(how);
      return Promise.resolve({ ok: true, path: '/tmp/x.png', window: [0, 0, 1, 1], scale: 1 });
    },
  };
  return { commands: new PeerCommands({ driver, emit: () => undefined }), asked };
}

async function refOf(commands: PeerCommands, name: string): Promise<string> {
  const found = (await commands.answer(ReticleCommand.QUERY, { role: UiRole.BUTTON, name })) as {
    elements: { ref: string }[];
  };
  return found.elements[0]?.ref ?? '';
}

// A Finder session's step pictures showed a stale "dmg" window while the agent acted on another
// window: the helper took the largest window of the application, not the one acted on.
describe('the picture of a step', () => {
  it('is of the window of the element the last action was on', async () => {
    const { commands, asked } = picturing();
    await commands.answer(ReticleCommand.ACT, {
      ref: await refOf(commands, 'Eject'),
      action: ActionType.CLICK,
    });
    await commands.answer(ReticleCommand.CAPTURE, {});
    expect(asked.at(-1)?.window).toEqual(DMG);
  });

  it('is of the front window of the application when no action named an element', async () => {
    const { commands, asked } = picturing();
    await commands.answer(ReticleCommand.CAPTURE, {});
    expect(asked.at(-1)?.window).toEqual(RETICLE);
  });
});
