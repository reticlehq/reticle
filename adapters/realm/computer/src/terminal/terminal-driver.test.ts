import { describe, expect, it } from 'vitest';
import { ActKind, ActRefusal, Delivery, Reach, type ActRequest } from '../driver.js';
import { place, UiRole, type Placed, type UiNode } from '../ui-node.js';
import {
  TERMINAL_LINES_SHOWN,
  TerminalDriver,
  TerminalName,
  type ProcessEvents,
  type ProcessPort,
} from './terminal-driver.js';

/** A command that runs only as far as the test says: lines and the exit arrive when pushed. */
function fakeProcess(): {
  start: (argv: readonly string[], cwd: string | undefined, events: ProcessEvents) => ProcessPort;
  events: () => ProcessEvents;
  written: string[];
  signals: string[];
} {
  let ev: ProcessEvents | undefined;
  const written: string[] = [];
  const signals: string[] = [];
  return {
    start: (_argv, _cwd, events) => {
      ev = events;
      return {
        pid: 4242,
        write: (text) => {
          written.push(text);
        },
        signal: (name) => {
          signals.push(name);
        },
      };
    },
    events: () => {
      if (ev === undefined) {
        throw new Error('the process was not started');
      }
      return ev;
    },
    written,
    signals,
  };
}

const ARGV = ['node', 'migrate.js'] as const;

function driver(fake = fakeProcess()): { d: TerminalDriver; fake: ReturnType<typeof fakeProcess> } {
  return { d: new TerminalDriver({ argv: ARGV, start: fake.start }), fake };
}

function find(root: UiNode, role: UiRole, name: string): Placed {
  const found = place(root).find((p) => p.node.role === role && p.node.name === name);
  if (found === undefined) {
    throw new Error(`no ${role} "${name}"`);
  }
  return found;
}

function request(target: Placed, kind: ActRequest['kind'], value?: string): ActRequest {
  return {
    target,
    kind,
    ...(value === undefined ? {} : { value }),
    delivery: Delivery.DIRECT,
    budgetMs: 200,
    quietMs: 5,
    watch: [],
  };
}

describe('TerminalDriver: a running command, read as a window', () => {
  it('names the subject by its command line and process id', () => {
    const { d } = driver();
    expect(d.subject()).toEqual({ app: 'node migrate.js', pid: 4242 });
  });

  it('shows the status, the stdin box while it runs, and each output line', async () => {
    const { d, fake } = driver();
    fake.events().onLine('stdout', 'Migrating users');
    fake.events().onLine('stderr', 'warning: slow disk');
    const { root } = await d.read();
    expect(find(root, UiRole.TEXT, TerminalName.STATUS).node.value).toBe('running');
    expect(find(root, UiRole.TEXTBOX, TerminalName.STDIN)).toBeDefined();
    const output = find(root, UiRole.LIST, TerminalName.OUTPUT).node;
    expect(output.children.map((c) => c.name)).toEqual(['Migrating users']);
    const errors = find(root, UiRole.LIST, TerminalName.ERRORS).node;
    expect(errors.children.map((c) => c.name)).toEqual(['warning: slow disk']);
  });

  it('says how it ended, and disables the stdin box', async () => {
    const { d, fake } = driver();
    fake.events().onExit(1, undefined);
    const { root } = await d.read();
    expect(find(root, UiRole.TEXT, TerminalName.STATUS).node.value).toBe('exited 1');
    expect(find(root, UiRole.TEXTBOX, TerminalName.STDIN).node.states).toContain('disabled');
  });

  it('names a signal that ended it', async () => {
    const { d, fake } = driver();
    fake.events().onExit(undefined, 'SIGTERM');
    const { root } = await d.read();
    expect(find(root, UiRole.TEXT, TerminalName.STATUS).node.value).toBe('killed SIGTERM');
  });

  it('shows the newest lines only, and says how many it left out', async () => {
    const { d, fake } = driver();
    for (let i = 0; i < TERMINAL_LINES_SHOWN + 3; i += 1) {
      fake.events().onLine('stdout', `line ${String(i)}`);
    }
    const output = find((await d.read()).root, UiRole.LIST, TerminalName.OUTPUT).node;
    expect(output.children).toHaveLength(TERMINAL_LINES_SHOWN);
    expect(output.notShown).toBe(3);
    expect(output.children[0]?.name).toBe('line 3');
  });
});

describe('TerminalDriver: acting on the command', () => {
  it('types into stdin, and Enter ends the line', async () => {
    const { d, fake } = driver();
    const stdin = find((await d.read()).root, UiRole.TEXTBOX, TerminalName.STDIN);
    expect((await d.reach(stdin)).reach).toBe(Reach.YES);
    const typed = await d.act(request(stdin, ActKind.TYPE, 'yes'));
    expect(typed.delivered).toBe(true);
    await d.act(request(stdin, ActKind.KEY, 'Enter'));
    expect(fake.written).toEqual(['yes', '\n']);
  });

  it('shows in the after-read what the command printed in reply', async () => {
    const { d, fake } = driver();
    const stdin = find((await d.read()).root, UiRole.TEXTBOX, TerminalName.STDIN);
    const acting = d.act(request(stdin, ActKind.KEY, 'Enter'));
    fake.events().onLine('stdout', 'got it');
    const outcome = await acting;
    const after = find(outcome.after.root, UiRole.LIST, TerminalName.OUTPUT).node;
    expect(after.children.map((c) => c.name)).toContain('got it');
  });

  it('the stdin box shows the line typed so far, and Enter (or Return) sends it', async () => {
    const { d, fake } = driver();
    const stdin = (): Promise<Placed> =>
      d.read().then((r) => find(r.root, UiRole.TEXTBOX, TerminalName.STDIN));
    await d.act(request(await stdin(), ActKind.TYPE, 'ye'));
    await d.act(request(await stdin(), ActKind.TYPE, 's'));
    expect((await stdin()).node.value).toBe('yes');
    await d.act(request(await stdin(), ActKind.KEY, 'Return'));
    expect((await stdin()).node.value).toBe('');
    expect(fake.written).toEqual(['ye', 's', '\n']);
  });

  it('a fill sends only what is not sent yet, so the peer never sends it twice', async () => {
    const { d, fake } = driver();
    const stdin = (): Promise<Placed> =>
      d.read().then((r) => find(r.root, UiRole.TEXTBOX, TerminalName.STDIN));
    await d.act(request(await stdin(), ActKind.SET, 'migrate'));
    const set = await d.act(request(await stdin(), ActKind.SET, 'migrate --all'));
    expect(set.delivered).toBe(true);
    expect((await stdin()).node.value).toBe('migrate --all');
    expect(fake.written).toEqual(['migrate', ' --all']);
  });

  it('refuses a fill that would take back text already sent, and says what to do', async () => {
    const { d, fake } = driver();
    const stdin = (): Promise<Placed> =>
      d.read().then((r) => find(r.root, UiRole.TEXTBOX, TerminalName.STDIN));
    await d.act(request(await stdin(), ActKind.TYPE, 'yes'));
    const outcome = await d.act(request(await stdin(), ActKind.SET, 'no'));
    expect(outcome.delivered).toBe(false);
    expect(outcome.refused).toBe(ActRefusal.BAD_VALUE);
    expect(outcome.detail).toMatch(/Enter|Control\+C/);
    expect(fake.written).toEqual(['yes']);
  });

  it('Control+C interrupts the command', async () => {
    const { d, fake } = driver();
    const stdin = find((await d.read()).root, UiRole.TEXTBOX, TerminalName.STDIN);
    await d.act(request(stdin, ActKind.KEY, 'Control+C'));
    expect(fake.signals).toEqual(['SIGINT']);
  });

  it('refuses input after the command exited, and says so', async () => {
    const { d, fake } = driver();
    const stdin = find((await d.read()).root, UiRole.TEXTBOX, TerminalName.STDIN);
    fake.events().onExit(0, undefined);
    // Still on screen: nothing covers it. It takes no input, and act says why.
    expect((await d.reach(stdin)).reach).toBe(Reach.YES);
    const outcome = await d.act(request(stdin, ActKind.TYPE, 'late'));
    expect(outcome.delivered).toBe(false);
    expect(outcome.refused).toBe(ActRefusal.NO_WINDOW);
    expect(outcome.detail).toMatch(/exited 0/);
    expect(fake.written).toEqual([]);
  });

  it('stop ends a running command, and leaves an ended one alone', () => {
    const { d, fake } = driver();
    d.stop();
    expect(fake.signals).toEqual(['SIGTERM']);
    fake.events().onExit(undefined, 'SIGTERM');
    d.stop();
    expect(fake.signals).toEqual(['SIGTERM']);
  });

  it('refuses a click: a terminal takes typed text and keys only', async () => {
    const { d } = driver();
    const status = find((await d.read()).root, UiRole.TEXT, TerminalName.STATUS);
    const outcome = await d.act(request(status, ActKind.CLICK));
    expect(outcome.delivered).toBe(false);
    expect(outcome.refused).toBe(ActRefusal.BAD_VALUE);
    expect(outcome.detail).toMatch(/stdin/);
  });
});

// Seen on a terminal task: `printf "Name? "; read name` printed its prompt with no newline, and the
// output list stayed empty, so an agent could not see that the program was waiting for input.
describe('a prompt with no newline', () => {
  it('is shown as the newest output line until the line ends', async () => {
    const { d, fake } = driver();
    fake.events().onPartial?.('stdout', 'Name? ');
    const output = find((await d.read()).root, UiRole.LIST, TerminalName.OUTPUT);
    expect(output.node.children.map((c) => c.name)).toEqual(['Name? ']);
    fake.events().onLine('stdout', 'Name? Hello Ada');
    const after = find((await d.read()).root, UiRole.LIST, TerminalName.OUTPUT);
    expect(after.node.children.map((c) => c.name)).toEqual(['Name? Hello Ada']);
  });
});
