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
} from './realm-open.js';
import { runTool } from './invoke-tool.js';
import { ReticleTool } from '@reticlehq/core';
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
      io(fakeComputer(undefined, [])),
    );
    expect(answer).toMatchObject({ ok: false });
    expect(String(answer['error'])).toContain('No application named Nope is open');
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
