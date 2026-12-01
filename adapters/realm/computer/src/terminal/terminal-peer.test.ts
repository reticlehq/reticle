import { describe, expect, it } from 'vitest';
import { ActionType, ReticleCommand } from '@reticlehq/core';
import { PeerCommands } from '../peer/commands.js';
import { UiRole } from '../ui-node.js';
import { TerminalDriver, TerminalName, type ProcessEvents } from './terminal-driver.js';

/**
 * The bridge's own commands, answered for a running command by the peer that already answers them
 * for a desktop application. This is what makes `reticle_look`, `reticle_assert { text }` and
 * `reticle_act_and_wait` work on a terminal session with no new wire command.
 */
function session(): { commands: PeerCommands; events: () => ProcessEvents; written: string[] } {
  let ev: ProcessEvents | undefined;
  const written: string[] = [];
  const driver = new TerminalDriver({
    argv: ['npm', 'run', 'migrate'],
    start: (_argv, _cwd, events) => {
      ev = events;
      return { pid: 7, write: (t) => written.push(t), signal: () => undefined };
    },
  });
  const commands = new PeerCommands({ driver, emit: () => undefined });
  return {
    commands,
    events: () => {
      if (ev === undefined) {
        throw new Error('not started');
      }
      return ev;
    },
    written,
  };
}

describe('the computer peer answers the bridge for a terminal session', () => {
  it('a snapshot shows the command, its status and its output', async () => {
    const { commands, events } = session();
    events().onLine('stdout', 'Migrated 3 tables');
    const snap = (await commands.answer(ReticleCommand.SNAPSHOT, {})) as { tree: string };
    expect(snap.tree).toContain('npm run migrate');
    expect(snap.tree).toContain('Migrated 3 tables');
    expect(snap.tree).toContain('running');
  });

  it('a text match finds a line the command printed', async () => {
    const { commands, events } = session();
    const match = async (text: string): Promise<boolean> =>
      ((await commands.answer(ReticleCommand.MATCH, { query: { text } })) as { matched: boolean })
        .matched;
    expect(await match('Migrated')).toBe(false);
    events().onLine('stdout', 'Migrated 3 tables');
    expect(await match('Migrated')).toBe(true);
  });

  it('typing on the stdin box reaches the command', async () => {
    const { commands, written } = session();
    const found = (await commands.answer(ReticleCommand.QUERY, {
      role: UiRole.TEXTBOX,
      name: TerminalName.STDIN,
    })) as { elements: { ref: string }[] };
    const ref = found.elements[0]?.ref;
    expect(ref).toBeDefined();
    await commands.answer(ReticleCommand.ACT, {
      ref,
      action: ActionType.TYPE,
      args: { text: 'y' },
    });
    expect(written.join('')).toContain('y');
  });

  it('after the command exits, an action is refused in terminal words, not desktop words', async () => {
    const { commands, events } = session();
    const found = (await commands.answer(ReticleCommand.QUERY, {
      role: UiRole.TEXTBOX,
      name: TerminalName.STDIN,
    })) as { elements: { ref: string }[] };
    const ref = found.elements[0]?.ref;
    events().onExit(0, undefined);
    const refused = commands.answer(ReticleCommand.ACT, {
      ref,
      action: ActionType.TYPE,
      args: { text: 'late' },
    });
    await expect(refused).rejects.toThrow(/exited 0/);
    await expect(refused).rejects.not.toThrow(/is over it|X session|foreground/);
  });

  it('a line the command printed is visible, so a text check proves it on screen', async () => {
    const { commands, events } = session();
    events().onLine('stdout', 'Migrated 3 tables');
    const shown = (await commands.answer(ReticleCommand.MATCH, {
      query: { text: 'Migrated' },
      state: 'visible',
    })) as { matched: boolean };
    expect(shown.matched).toBe(true);
  });
});
