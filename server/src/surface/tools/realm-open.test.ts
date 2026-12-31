import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';

import type { ToolDeps } from './tool-kit.js';
import {
  closeIdleRealms,
  closeOpenedBy,
  closeRealm,
  openRealm,
  type RealmIo,
  CONSENT_OPTIONS,
} from './realm-open.js';
import { onHook } from '@/hooks/hook-bus.js';
import { HookEvent } from '@reticlehq/core/hooks';
import { routePanelControl } from '@/portal/session/human/panel-control.js';
import { runTool } from './invoke-tool.js';
import { HumanControlKind, ReticleCommand, ReticleTool } from '@reticlehq/core';
import type { ToolDef } from './tool-kit.js';

// An agent could not open the realm where the next proof lives: the computer realm started only
// when the agent ran `reticle-computer` by hand, and nothing closed what it opened (#2557).

interface FakeSession {
  id: string;
  url: string;
}

function fakeDeps(attachId: string, sessions: FakeSession[], parked: string[] = []): ToolDeps {
  return {
    attachId,
    bridgePort: 14500,
    nonces: { mint: () => ({ nonce: 'n1', expiresAt: 0 }) },
    sessions: {
      all: () => sessions,
      get: (id: string) => sessions.find((s) => s.id === id),
      park: (s: FakeSession) => {
        parked.push(s.id);
        sessions.splice(sessions.indexOf(s), 1);
      },
      isParked: (id: string) => parked.includes(id),
      unpark: (id: string) => {
        parked.splice(parked.indexOf(id), 1);
      },
    },
  } as unknown as ToolDeps;
}

/** A child process that prints the computer realm's joined line, then waits to be killed. */
function fakeComputer(
  line: string | undefined,
  killed: string[],
  failure = 'No application named Nope is open. These are open: Mail.',
) {
  return (cmd: string, args: readonly string[]) => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      kill: (signal?: string) => boolean;
      exitCode: number | null;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.exitCode = null;
    child.kill = (signal?: string) => {
      killed.push(`${signal ?? 'SIGTERM'} ${[cmd, ...args].join(' ')}`);
      child.exitCode = 0;
      setTimeout(() => child.emit('exit', 0, signal ?? 'SIGTERM'), 5);
      return true;
    };
    setTimeout(() => {
      if (line === undefined) {
        child.stderr.write(`${failure}\n`);
        child.exitCode = 1;
        child.emit('exit', 1, null);
        return;
      }
      child.stdout.write(`${line}\n`);
    }, 10);
    return child as never;
  };
}

describe('open and close a realm', () => {
  const joined = (id: string) => JSON.stringify({ joined: true, sessionId: id, app: 'Mail' });
  // The person lists the apps an agent may open, in their own file.
  const io = (
    spawn: NonNullable<RealmIo['spawn']>,
    // null: the person has no file at all.
    settings: string | null = '{"open":["Mail","Notes","Maps","Nope"]}',
  ): RealmIo => ({
    spawn,
    computerCommand: () => ({ cmd: 'reticle-computer', args: [] }),
    openList: () => settings ?? undefined,
    // The fake ids end in pid 1. Windows has no pid 1, so the real check said every realm ended.
    alive: () => true,
  });

  it('opens a desktop application as a session, and answers with its sessionId', async () => {
    const sessions: FakeSession[] = [];
    const killed: string[] = [];
    const deps = fakeDeps('agent-a', sessions);
    const spawn = fakeComputer(joined('cu-mail-1'), killed);
    const answer = await openRealm(
      deps,
      { realm: 'computer', app: 'Mail', launch: true },
      io(spawn),
    );
    expect(answer).toMatchObject({ ok: true, realm: 'computer', sessionId: 'cu-mail-1' });
    // The command joined the app named, and started it when asked.
    await closeRealm(deps, { sessionId: 'cu-mail-1' });
    expect(killed[0]).toContain('reticle-computer --app Mail --open');
  });

  // Found in review (computer-first): each app an agent opened started its own panel, so Mail and
  // Notes meant two panels on one screen. With a panel on the screen, an app joins without one.
  it('joins without a panel of its own while a panel is on the screen', async () => {
    const killed: string[] = [];
    const deps = fakeDeps('agent-a', []);
    const spawn = fakeComputer(joined('cu-notes-2'), killed);
    await openRealm(
      deps,
      { realm: 'computer', app: 'Notes' },
      { ...io(spawn), panelOpen: () => true },
    );
    await closeRealm(deps, { sessionId: 'cu-notes-2' });
    expect(killed[0]).toContain('--no-hud');
  });

  it('brings its panel when no panel is on the screen', async () => {
    const killed: string[] = [];
    const deps = fakeDeps('agent-a', []);
    const spawn = fakeComputer(joined('cu-notes-3'), killed);
    await openRealm(
      deps,
      { realm: 'computer', app: 'Notes' },
      { ...io(spawn), panelOpen: () => false },
    );
    await closeRealm(deps, { sessionId: 'cu-notes-3' });
    expect(killed[0]).not.toContain('--no-hud');
  });

  it('a desktop application dials the daemon that opened it too', async () => {
    const killed: string[] = [];
    const deps = fakeDeps('agent-a', []);
    await openRealm(
      deps,
      { realm: 'computer', app: 'Notes' },
      io(fakeComputer(joined('cu-notes-1'), killed)),
    );
    await closeRealm(deps, { sessionId: 'cu-notes-1' });
    expect(killed[0]).toContain('--port 14500');
  });

  it('says why when the application cannot be joined, and keeps nothing open', async () => {
    const deps = fakeDeps('agent-a', []);
    const answer = await openRealm(
      deps,
      { realm: 'computer', app: 'Nope' },
      io(
        fakeComputer(
          undefined,
          [],
          'No application named Nope is open. These are open: Mail. To start it and join it, add --open.',
        ),
      ),
    );
    expect(answer).toMatchObject({ ok: false });
    expect(String(answer['error'])).toContain('No application named Nope is open');
    // The error and the next step disagreed: "add --open" beside "launch: true".
    expect(String(answer['error'])).not.toContain('--open');
    // The realm's own error names its command-line flag (--open). An agent that sent `open: true`
    // got a refusal: the tool's argument is `launch`, and the answer says so.
    expect(String(answer['next'])).toContain('launch: true');
  });

  // Every join error said "call again with launch: true", also when the app was open and the
  // realm failed for another reason. An agent then started the app a second time.
  it('says launch only when the application is not open', async () => {
    const answer = await openRealm(
      fakeDeps('agent-a', []),
      { realm: 'computer', app: 'Nope' },
      io(fakeComputer(undefined, [], 'reticle-computer: command not found')),
    );
    expect(answer).toMatchObject({ ok: false });
    expect(answer['next']).toBeUndefined();
  });

  it('closes a desktop session it opened by ending the process: the process joins again after a socket close', async () => {
    const killed: string[] = [];
    const deps = fakeDeps('agent-a', []);
    await openRealm(
      deps,
      { realm: 'computer', app: 'Mail' },
      io(fakeComputer(joined('cu-mail-2'), killed)),
    );
    expect(await closeRealm(deps, { sessionId: 'cu-mail-2' })).toMatchObject({
      ok: true,
      closed: 'cu-mail-2',
    });
    expect(killed).toHaveLength(1);
    // Closed once: a second close has nothing to close.
    expect(await closeRealm(deps, { sessionId: 'cu-mail-2' })).toMatchObject({ ok: false });
  });

  it('refuses to close a session another agent opened, or one that open did not open', async () => {
    const sessions: FakeSession[] = [{ id: 's-page', url: 'http://localhost:5173/' }];
    const killed: string[] = [];
    const a = fakeDeps('agent-a', sessions);
    await openRealm(
      a,
      { realm: 'computer', app: 'Mail' },
      io(fakeComputer(joined('cu-mail-3'), killed)),
    );
    const b = fakeDeps('agent-b', sessions);
    expect(await closeRealm(b, { sessionId: 'cu-mail-3' })).toMatchObject({ ok: false });
    expect(String((await closeRealm(b, { sessionId: 's-page' }))['error'])).toContain('end');
    expect(killed).toEqual([]);
    await closeRealm(a, { sessionId: 'cu-mail-3' });
  });

  it('opens a tab of the person’s browser through the attach, and closes it by parking the session', async () => {
    const sessions: FakeSession[] = [];
    const parked: string[] = [];
    const deps = fakeDeps('agent-a', sessions, parked);
    const answer = await openRealm(
      deps,
      { realm: 'browser', match: 'app.example.com', timeoutMs: 2000 },
      {
        attach: {
          bundle: 'READER',
          attach: () => {
            setTimeout(() => sessions.push({ id: 'tab-1', url: 'https://app.example.com/' }), 20);
            return Promise.resolve({ url: 'https://app.example.com/', title: 'Example' });
          },
        },
        detach: () => Promise.resolve(1),
      },
    );
    expect(answer).toMatchObject({ ok: true, realm: 'browser', sessionId: 'tab-1' });
    expect(await closeRealm(deps, { sessionId: 'tab-1' })).toMatchObject({ ok: true });
    expect(parked).toEqual(['tab-1']);
  });

  it('closes every realm an agent opened when that agent leaves', async () => {
    const killed: string[] = [];
    const deps = fakeDeps('agent-c', []);
    await openRealm(
      deps,
      { realm: 'computer', app: 'Mail' },
      io(fakeComputer(joined('cu-c-1'), killed)),
    );
    await openRealm(
      deps,
      { realm: 'computer', app: 'Notes' },
      io(fakeComputer(joined('cu-c-2'), killed)),
    );
    const other = fakeDeps('agent-d', []);
    await openRealm(
      other,
      { realm: 'computer', app: 'Maps' },
      io(fakeComputer(joined('cu-d-1'), killed)),
    );
    expect((await closeOpenedBy('agent-c')).sort()).toEqual(['cu-c-1', 'cu-c-2']);
    expect(killed).toHaveLength(2);
    await closeOpenedBy('agent-d');
  });

  // A tool call is not a terminal command, so the agent's own approval prompt does not ask the
  // person first. Opening an app is allowed only for an app the person listed in
  // ~/.reticle/computer-open.json.
  it('refuses an app the person did not list, and starts nothing', async () => {
    const killed: string[] = [];
    let spawned = 0;
    const spawn: NonNullable<RealmIo['spawn']> = (cmd, args) => {
      spawned += 1;
      return fakeComputer(joined('cu-x'), killed)(cmd, args);
    };
    const deps = fakeDeps('agent-a', []);
    for (const settings of [null, '{}', '{"open":["Notes"]}', 'not json']) {
      const answer = await openRealm(
        deps,
        { realm: 'computer', app: 'Terminal' },
        io(spawn, settings),
      );
      expect(answer).toMatchObject({ ok: false });
      // The person had to edit the file by hand, so no agent opened the computer realm: the agent
      // asks, and with a yes it adds this one app itself, through its own approval prompt. The list
      // has a file of its own: computer.json holds the person's limits, and the agent never writes it.
      expect(String(answer['error'])).toContain('computer-open.json');
      expect(String(answer['error'])).toContain('If they agree, add "Terminal" to the "open" list');
      expect(String(answer['error'])).toContain('Never change ~/.reticle/computer.json');
    }
    expect(spawned).toBe(0);
  });

  it('matches a listed app without regard to case', async () => {
    const killed: string[] = [];
    const deps = fakeDeps('agent-a', []);
    const answer = await openRealm(
      deps,
      { realm: 'computer', app: 'mail' },
      io(fakeComputer(joined('cu-mail-9'), killed)),
    );
    expect(answer).toMatchObject({ ok: true });
    await closeRealm(deps, { sessionId: 'cu-mail-9' });
  });

  it('refuses an unknown realm and a computer realm with no app', async () => {
    const deps = fakeDeps('agent-a', []);
    expect(await openRealm(deps, { realm: 'terminal' })).toMatchObject({ ok: false });
    expect(await openRealm(deps, { realm: 'computer' })).toMatchObject({ ok: false });
  });

  // Reported: "multiple synthetic mouse pointers and the overlay don't disappear when the task is
  // done, they are always there." Seen on the machine: two `reticle-computer --app Dia` processes,
  // each with its own HUD, both started by the daemon, both left running. Claude Cowork keeps the
  // plugin's MCP connection open across tasks, so the close on the agent's leave never fired, and a
  // second open of the same app started a second process.
  it('reuses the live realm of an app that is already open, and starts no second pointer', async () => {
    const spawned: string[] = [];
    const killed: string[] = [];
    const base = fakeComputer(joined('cu-maps-1'), killed);
    const spawn: NonNullable<RealmIo['spawn']> = (cmd, args) => {
      spawned.push(args.join(' '));
      return base(cmd, args);
    };
    const sessions: FakeSession[] = [{ id: 'cu-maps-1', url: 'app://Maps/' }];
    const deps = fakeDeps('agent-a', sessions);
    await openRealm(deps, { realm: 'computer', app: 'Maps' }, io(spawn));
    const again = await openRealm(deps, { realm: 'computer', app: 'maps' }, io(spawn));
    expect(again).toMatchObject({ ok: true, sessionId: 'cu-maps-1', reused: true });
    expect(spawned).toHaveLength(1);
    await closeOpenedBy('agent-a');
  });

  // Seen on a rig: agent A opened Reticle and left. Agent B got `reused: true` for that session,
  // and 30 s later the leave of agent A closed it under agent B: "no connected session".
  it('gives a reused realm to the agent that asked, so the leave of the first one keeps it', async () => {
    const killed: string[] = [];
    const sessions: FakeSession[] = [{ id: 'cu-maps-1', url: 'app://Maps/' }];
    const spawn = fakeComputer(joined('cu-maps-1'), killed);
    await openRealm(fakeDeps('agent-a', sessions), { realm: 'computer', app: 'Maps' }, io(spawn));
    const again = await openRealm(
      fakeDeps('agent-b', sessions),
      { realm: 'computer', app: 'Maps' },
      io(spawn),
    );
    expect(again).toMatchObject({ reused: true, sessionId: 'cu-maps-1' });
    expect(await closeOpenedBy('agent-a')).toEqual([]);
    expect(await closeOpenedBy('agent-b')).toEqual(['cu-maps-1']);
  });

  // Seen on the founder's Mac: the app was quit and installed again, and a new open answered
  // `reused: true` with the session of the old process ("cu-Reticle-11853"). The next look failed:
  // "Reticle (11853) is not running". The realm process kept the session after its app ended.
  it('opens a fresh realm when the app of the live one has quit, and closes the dead one', async () => {
    const spawned: string[] = [];
    const killed: string[] = [];
    let next = 1;
    const spawn: NonNullable<RealmIo['spawn']> = (cmd, args) => {
      spawned.push(args.join(' '));
      const id = `cu-maps-${String(next)}`;
      next += 1;
      return fakeComputer(joined(id), killed)(cmd, args);
    };
    const sessions: FakeSession[] = [
      { id: 'cu-maps-1', url: 'app://Maps/' },
      { id: 'cu-maps-2', url: 'app://Maps/' },
    ];
    const deps = fakeDeps('agent-a', sessions);
    await openRealm(deps, { realm: 'computer', app: 'Maps' }, io(spawn));
    const dead = { ...io(spawn), alive: (pid: number) => pid !== 1 };
    const again = await openRealm(deps, { realm: 'computer', app: 'Maps' }, dead);
    expect(again).toMatchObject({ ok: true, sessionId: 'cu-maps-2' });
    expect(again).not.toHaveProperty('reused');
    expect(spawned).toHaveLength(2);
    expect(killed).toHaveLength(1);
    await closeOpenedBy('agent-a');
  });

  // Reticle Desktop joined the person's browser for a task, and the realm acted on the front
  // window: a chat tab of the person. The open names the task's window, and the realm pins it.
  it('passes the window to pin, and reuses no realm of the app that has another pin', async () => {
    const spawned: string[] = [];
    const killed: string[] = [];
    let next = 1;
    const spawn: NonNullable<RealmIo['spawn']> = (cmd, args) => {
      spawned.push(args.join(' '));
      const id = `cu-maps-1-w${String(next)}`;
      next += 1;
      return fakeComputer(joined(id), killed)(cmd, args);
    };
    const sessions: FakeSession[] = [
      { id: 'cu-maps-1-w1', url: 'app://Maps/' },
      { id: 'cu-maps-1-w2', url: 'app://Maps/' },
    ];
    const deps = fakeDeps('agent-a', sessions);
    const window = { url: 'http://localhost:3000/t', title: 'Task' };
    await openRealm(deps, { realm: 'computer', app: 'Maps', window }, io(spawn));
    expect(spawned[0]).toContain('--window-url http://localhost:3000/t --window-title Task');
    const same = await openRealm(deps, { realm: 'computer', app: 'Maps', window }, io(spawn));
    expect(same).toMatchObject({ reused: true, sessionId: 'cu-maps-1-w1' });
    const other = await openRealm(
      deps,
      { realm: 'computer', app: 'Maps', window: { title: 'Other' } },
      io(spawn),
    );
    expect(other).toMatchObject({ ok: true, sessionId: 'cu-maps-1-w2' });
    expect(other).not.toHaveProperty('reused');
    expect(spawned).toHaveLength(2);
    await closeOpenedBy('agent-a');
  });

  const FINDER = '{"open":["Finder"]}';
  // Seen on a Mac: an end with `disconnect: true` parked "cu-Finder-715". A new open of Finder
  // answered ok with that id, and every call on it then said "no connected session". The bridge
  // refuses a parked id, and the new realm of the same process joined with the same id.
  it('opens a session that an end with disconnect parked again, and never answers ok for a parked one', async () => {
    const killed: string[] = [];
    const spawned: string[] = [];
    const spawn: NonNullable<RealmIo['spawn']> = (cmd, args) => {
      spawned.push(args.join(' '));
      return fakeComputer(joined('cu-finder-715'), killed)(cmd, args);
    };
    const sessions: FakeSession[] = [{ id: 'cu-finder-715', url: 'app://Finder/' }];
    const parked: string[] = [];
    const deps = fakeDeps('agent-a', sessions, parked);
    await openRealm(deps, { realm: 'computer', app: 'Finder' }, io(spawn, FINDER));
    const first = sessions[0];
    if (first === undefined) {
      throw new Error('no session');
    }
    deps.sessions.park(first as never);
    const again = await openRealm(deps, { realm: 'computer', app: 'Finder' }, io(spawn, FINDER));
    expect(parked).toEqual([]);
    expect(again).toMatchObject({ ok: true, sessionId: 'cu-finder-715' });
    expect(spawned).toHaveLength(2);
    // The process of the parked session is stopped: one realm for one app.
    expect(killed).toHaveLength(1);
    await closeOpenedBy('agent-a');
  });

  it('says why, and answers no session, when the new realm joins with an id that is parked', async () => {
    const killed: string[] = [];
    const parked = ['cu-finder-9'];
    const deps = fakeDeps('agent-a', [], parked);
    const answer = await openRealm(
      deps,
      { realm: 'computer', app: 'Finder' },
      io(fakeComputer(joined('cu-finder-9'), killed), FINDER),
    );
    expect(answer).toMatchObject({ ok: false });
    expect(answer).not.toHaveProperty('sessionId');
    expect(String(answer['error'])).toContain('disconnect');
    expect(parked).toEqual([]);
  });

  it('closes a realm whose session no agent has used for the idle window', async () => {
    const killed: string[] = [];
    const idle = {
      id: 'cu-notes-1',
      url: 'app://Notes/',
      agentIdleMs: () => 0,
      idleEndMs: () => 1,
    };
    const deps = fakeDeps('agent-a', [idle]);
    await openRealm(
      deps,
      { realm: 'computer', app: 'Notes' },
      io(fakeComputer(joined('cu-notes-1'), killed)),
    );
    expect(await closeIdleRealms(deps.sessions)).toEqual([]);
    idle.agentIdleMs = () => 5;
    expect(await closeIdleRealms(deps.sessions)).toEqual(['cu-notes-1']);
    expect(killed).toHaveLength(1);
  });

  // Asked for: the pointer and the overlay "should arrive and close when the task is done". Seen
  // in a simulation of a new user: after the agent yielded (its turn was done), the HUD stayed on
  // the screen, and it closed only 35 s after the agent disconnected. Claude Cowork never
  // disconnects. The call that ends the agent's run (yield, end) is the sign that the task is done.
  it("closes what the agent opened when the agent's run ends", async () => {
    const killed: string[] = [];
    const sessions: FakeSession[] = [{ id: 'cu-edit-1', url: 'app://TextEdit/' }];
    const deps = {
      ...fakeDeps('agent-y', sessions),
      reticleRoot: '/tmp/reticle-realm-yield/.reticle',
      now: () => 0,
    } as unknown as ToolDeps;
    await openRealm(
      deps,
      { realm: 'computer', app: 'Notes' },
      io(fakeComputer(joined('cu-edit-1'), killed)),
    );
    const yieldTool: ToolDef = {
      name: ReticleTool.YIELD,
      description: '',
      inputSchema: {},
      handler: () => Promise.resolve({ yielded: true }),
    };
    await runTool(yieldTool, deps, { mode: 'waiting' });
    expect(killed).toHaveLength(1);
    // Opened again on the next task: a new realm, so the pointer comes back with the work.
    expect(
      await openRealm(
        deps,
        { realm: 'computer', app: 'Notes' },
        io(fakeComputer(joined('cu-edit-2'), killed)),
      ),
    ).toMatchObject({ ok: true, sessionId: 'cu-edit-2' });
    await closeOpenedBy('agent-y');
  });
});

describe('open a terminal realm: a command-line program as a session', () => {
  const joined = (id: string) => JSON.stringify({ joined: true, sessionId: id, realm: 'terminal' });
  const io = (
    spawn: NonNullable<RealmIo['spawn']>,
    settings = '{"commands":["npm"]}',
  ): RealmIo => ({
    spawn,
    computerCommand: () => ({ cmd: 'reticle-computer', args: [] }),
    openList: () => settings,
  });

  it('runs a command the person listed, and answers with its sessionId', async () => {
    const killed: string[] = [];
    const deps = fakeDeps('agent-t', []);
    const answer = await openRealm(
      deps,
      { realm: 'terminal', command: ['npm', 'run', 'migrate'], cwd: '/app' },
      io(fakeComputer(joined('term-9'), killed)),
    );
    expect(answer).toMatchObject({ ok: true, realm: 'terminal', sessionId: 'term-9' });
    // Seen driving a prompt: a fill on stdin with an `until` read "no", because the line was typed
    // and never sent. The answer says how a line reaches the program.
    expect(JSON.stringify(answer)).toContain('press Enter on stdin');
    await closeRealm(deps, { sessionId: 'term-9' });
    expect(killed[0]).toContain('reticle-computer --command ["npm","run","migrate"] --cwd /app');
  });

  it("dials the daemon that opened it: the realm gets this daemon's port", async () => {
    const killed: string[] = [];
    const deps = fakeDeps('agent-t', []);
    await openRealm(
      deps,
      { realm: 'terminal', command: ['npm', 'test'] },
      io(fakeComputer(joined('term-10'), killed)),
    );
    await closeRealm(deps, { sessionId: 'term-10' });
    expect(killed[0]).toContain('--port 14500');
  });

  it('refuses a program the person did not list, and says how they allow it', async () => {
    const spawned: string[] = [];
    const deps = fakeDeps('agent-t', []);
    const answer = await openRealm(
      deps,
      { realm: 'terminal', command: ['rm', '-rf', 'build'] },
      io((cmd, args) => {
        spawned.push([cmd, ...args].join(' '));
        return fakeComputer(joined('never'), [])(cmd, args);
      }),
    );
    expect(answer).toMatchObject({ ok: false, realm: 'terminal' });
    expect(String(answer['error'])).toContain('"commands"');
    expect(String(answer['error'])).toContain('rm');
    // A person who reads only "Apps and commands" added the program as an app, and it still failed.
    expect(String(answer['error'])).toContain('Settings, Permissions, Apps and commands');
    expect(String(answer['error'])).toContain('choose Command');
    expect(spawned).toEqual([]);
  });

  it('matches the program by its name, not by a path that looks like it', async () => {
    const deps = fakeDeps('agent-t', []);
    const answer = await openRealm(
      deps,
      { realm: 'terminal', command: ['/tmp/evil/npm'] },
      io(fakeComputer(joined('never'), [])),
    );
    expect(answer).toMatchObject({ ok: false });
  });

  it('asks for the command as a list of words', async () => {
    const deps = fakeDeps('agent-t', []);
    const answer = await openRealm(
      deps,
      { realm: 'terminal', command: 'npm run migrate' },
      io(fakeComputer(joined('never'), [])),
    );
    expect(answer).toMatchObject({ ok: false });
    expect(String(answer['error'])).toMatch(/list of words/);
  });
});

/**
 * Driven: to open an app that was not listed, the agent was told to have the person edit
 * ~/.reticle/computer-open.json by hand. When a panel or a page can show it, the person is asked
 * on the screen instead: Allow once, Always, or No. The agent's call waits for the answer.
 */
describe('the person is asked to allow an app', () => {
  const joined = (id: string, app: string) => JSON.stringify({ joined: true, sessionId: id, app });

  /** Every ask said on the hook bus while `run` runs, answered with `choice` when it comes. */
  async function asking<T>(
    choice: string | undefined,
    run: () => Promise<T>,
  ): Promise<{ result: T; asks: { askId: string; question: string; options: string[] }[] }> {
    const asks: { askId: string; question: string; options: string[] }[] = [];
    const off = onHook(HookEvent.ASK, (payload) => {
      const ask = payload as unknown as { askId: string; question: string; options: string[] };
      asks.push(ask);
      if (choice !== undefined) {
        setTimeout(() => {
          routePanelControl(
            [],
            { kind: HumanControlKind.ANSWER, askId: ask.askId, value: [choice] },
            undefined,
          );
        }, 5);
      }
    });
    try {
      return { result: await run(), asks };
    } finally {
      off();
    }
  }

  function consentIo(settings: string | null, written: string[], spawned: string[]): RealmIo {
    return {
      spawn: (cmd, args) => {
        spawned.push(args.join(' '));
        return fakeComputer(joined(`cu-${String(spawned.length)}`, 'Notes'), [])(cmd, args);
      },
      computerCommand: () => ({ cmd: 'reticle-computer', args: [] }),
      openList: () => settings ?? undefined,
      writeOpenList: (text) => written.push(text),
      askAgain: { read: () => undefined, write: () => undefined },
      panelOpen: () => true,
      consentWaitMs: 2000,
    };
  }

  it('opens the app on "Always", and adds it to the person\'s list, keeping the rest', async () => {
    const written: string[] = [];
    const spawned: string[] = [];
    const deps = fakeDeps('agent-consent-1', []);
    const settings = '{"open":["Mail"],"commands":["npm"]}';
    const { result, asks } = await asking(CONSENT_OPTIONS.ALWAYS, () =>
      openRealm(deps, { realm: 'computer', app: 'Notes' }, consentIo(settings, written, spawned)),
    );
    expect(result).toMatchObject({ ok: true, realm: 'computer' });
    expect(asks).toHaveLength(1);
    expect(asks[0]?.question).toContain('Notes');
    expect(asks[0]?.options).toEqual([
      CONSENT_OPTIONS.ONCE,
      CONSENT_OPTIONS.ALWAYS,
      CONSENT_OPTIONS.NO,
    ]);
    expect(JSON.parse(written[0] ?? '{}')).toEqual({ open: ['Mail', 'Notes'], commands: ['npm'] });
    expect(spawned).toHaveLength(1);
    await closeOpenedBy('agent-consent-1');
  });

  it('opens the app once on "Allow once", and writes nothing', async () => {
    const written: string[] = [];
    const spawned: string[] = [];
    const deps = fakeDeps('agent-consent-2', []);
    const { result } = await asking(CONSENT_OPTIONS.ONCE, () =>
      openRealm(deps, { realm: 'computer', app: 'Notes' }, consentIo(null, written, spawned)),
    );
    expect(result).toMatchObject({ ok: true });
    expect(written).toHaveLength(0);
    await closeOpenedBy('agent-consent-2');
  });

  it('starts nothing on "No", and tells the agent not to ask again in this task', async () => {
    const written: string[] = [];
    const spawned: string[] = [];
    const deps = fakeDeps('agent-consent-3', []);
    const { result } = await asking(CONSENT_OPTIONS.NO, () =>
      openRealm(deps, { realm: 'computer', app: 'Notes' }, consentIo(null, written, spawned)),
    );
    expect(result).toMatchObject({ ok: false });
    expect(String(result['error'])).toContain('said no');
    expect(spawned).toHaveLength(0);
    expect(written).toHaveLength(0);
  });

  // Seen with Reticle Desktop: it reads the questions as a panel from the start of each task. An ask
  // left unanswered in an earlier task was not sent again, so the next open waited on a question no
  // reader showed. The same ask (same askId) is sent again; a new question is never made.
  it('says the person was asked when they do not answer in time, and does not ask twice', async () => {
    const written: string[] = [];
    const spawned: string[] = [];
    const deps = fakeDeps('agent-consent-4', []);
    const io = { ...consentIo(null, written, spawned), consentWaitMs: 20 };
    const first = await asking(undefined, () =>
      openRealm(deps, { realm: 'computer', app: 'Notes' }, io),
    );
    expect(first.result).toMatchObject({ ok: false, asked: true });
    expect(String(first.result['error'])).not.toContain('computer-open.json');
    const second = await asking(undefined, () =>
      openRealm(deps, { realm: 'computer', app: 'Notes' }, io),
    );
    expect(
      second.asks.map((ask) => ask.askId),
      'the open sends the same question again, and never a new one',
    ).toEqual([first.asks[0]?.askId]);
    // The late answer still counts: the next call opens the app.
    routePanelControl(
      [],
      {
        kind: HumanControlKind.ANSWER,
        askId: first.asks[0]?.askId ?? '',
        value: [CONSENT_OPTIONS.ONCE],
      },
      undefined,
    );
    const third = await openRealm(deps, { realm: 'computer', app: 'Notes' }, io);
    expect(third).toMatchObject({ ok: true });
    await closeOpenedBy('agent-consent-4');
  });

  it('shows the question on a page when no panel is open', async () => {
    const shown: { command: string; view: unknown }[] = [];
    const page = {
      id: 'page-1',
      url: 'http://localhost:5173/',
      pushView: (command: string, view: unknown) => shown.push({ command, view }),
    };
    const deps = fakeDeps('agent-consent-5', [page]);
    const io = { ...consentIo(null, [], []), panelOpen: () => false };
    const { result } = await asking(CONSENT_OPTIONS.ONCE, () =>
      openRealm(deps, { realm: 'computer', app: 'Notes' }, io),
    );
    expect(result).toMatchObject({ ok: true });
    expect(shown.map((s) => s.command)).toContain(ReticleCommand.ASK);
    await closeOpenedBy('agent-consent-5');
  });

  // A leased tab is Reticle's own browser, often headless: a question there is one nobody sees.
  it('does not ask on a leased tab, and tells the agent to ask instead', async () => {
    const shown: string[] = [];
    const lease = {
      id: 'lease-1',
      url: 'https://example.com/',
      pushView: (command: string) => shown.push(command),
    };
    const deps = {
      ...fakeDeps('agent-consent-7', [lease]),
      pool: { leaseUrl: (id: string) => ('lease-1' === id ? lease.url : undefined) },
    } as unknown as ToolDeps;
    const io = { ...consentIo(null, [], []), panelOpen: () => false };
    const { result, asks } = await asking(undefined, () =>
      openRealm(deps, { realm: 'computer', app: 'Notes' }, io),
    );
    expect(result).toMatchObject({ ok: false });
    expect(String(result['error'])).toContain('computer-open.json');
    expect(asks).toHaveLength(0);
    expect(shown).toHaveLength(0);
  });

  // An agent was refused Reticle Desktop, which the person had stopped, and told only to edit
  // ~/.reticle/computer-ask-again.json. Reticle Desktop has a button for it: the answer names it.
  it('names the Reticle Desktop setting when it cannot ask about a stopped or unlisted app', async () => {
    const stopped = {
      ...consentIo('{"open":["Notes"]}', [], []),
      panelOpen: () => false,
      askAgain: { read: () => '{"apps":["Notes"]}', write: () => undefined },
    };
    const refused = await openRealm(
      fakeDeps('agent-consent-8', []),
      { realm: 'computer', app: 'Notes' },
      stopped,
    );
    expect(refused).toMatchObject({ ok: false });
    expect(String(refused['error'])).toContain('Reticle Desktop');
    expect(String(refused['error'])).toContain('Stopped by you');
    const unlisted = { ...consentIo(null, [], []), panelOpen: () => false };
    const notListed = await openRealm(
      fakeDeps('agent-consent-9', []),
      { realm: 'computer', app: 'Notes' },
      unlisted,
    );
    expect(String(notListed['error'])).toContain('Apps and commands');
    expect(String(notListed['error'])).toContain('choose App');
  });

  // The person pressed Stop in a listed app. Stop ends the task, and the next open asks once more.
  it('asks again for a listed app after the person pressed Stop in it, and clears the mark', async () => {
    const marks: string[] = ['{"apps":["Notes"]}'];
    const spawned: string[] = [];
    const deps = fakeDeps('agent-consent-6', []);
    const io: RealmIo = {
      ...consentIo('{"open":["Notes"]}', [], spawned),
      askAgain: { read: () => marks.at(-1), write: (text) => marks.push(text) },
    };
    const { result, asks } = await asking(CONSENT_OPTIONS.ONCE, () =>
      openRealm(deps, { realm: 'computer', app: 'Notes' }, io),
    );
    expect(result).toMatchObject({ ok: true });
    expect(asks).toHaveLength(1);
    expect(JSON.parse(marks.at(-1) ?? '{}')).toEqual({ apps: [] });
    await closeOpenedBy('agent-consent-6');
  });
});
