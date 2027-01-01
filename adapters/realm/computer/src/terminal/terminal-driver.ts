import { ElementState } from '@reticlehq/core';
import {
  ActKind,
  ActRefusal,
  Reach,
  type ActOutcome,
  type ActRequest,
  type ReachAnswer,
  type UiDriver,
  type UiRead,
} from '../driver.js';
import { UiRole, type Placed, type UiNode } from '../ui-node.js';

/**
 * A running command, read as a window, so the computer peer can drive it.
 *
 * `PeerCommands` answers the bridge for any `UiDriver`: look, find, assert, act and flows. A
 * command-line program has no accessibility tree, so this driver draws one from what the program
 * does: a status line, a stdin box while it runs, the lines it printed, and the lines it printed
 * on stderr. Typed text goes to stdin, Enter ends the line, and Control+C interrupts. Everything
 * else is refused with words, because a terminal takes nothing else.
 *
 * The process is behind `ProcessPort`, so the tests drive a command that prints and exits only
 * when they say.
 */

/** The names of the elements in the window. An agent finds them with these words. */
export const TerminalName = {
  STATUS: 'status',
  STDIN: 'stdin',
  OUTPUT: 'output',
  ERRORS: 'errors',
} as const;

/** How many of the newest lines each list shows. The rest is counted in `notShown` (rule 11). */
export const TERMINAL_LINES_SHOWN = 200;

const Stream = { STDOUT: 'stdout', STDERR: 'stderr' } as const;
type Stream = (typeof Stream)[keyof typeof Stream];

const Key = { ENTER: ['enter', 'return'], INTERRUPT: ['control+c', 'ctrl+c'] } as const;

/** What the command did, pushed by the process as it happens. */
export interface ProcessEvents {
  onLine(stream: Stream, line: string): void;
  /**
   * The text after the last newline, while it has none: a prompt such as "Name? ". Shown as the
   * newest line, so an agent sees that the program waits for input.
   */
  onPartial?(stream: Stream, text: string): void;
  onExit(code: number | undefined, signal: string | undefined): void;
}

/** The command while it runs. */
export interface ProcessPort {
  readonly pid: number;
  write(text: string): void;
  signal(name: 'SIGINT' | 'SIGTERM'): void;
}

export type StartProcess = (
  argv: readonly string[],
  cwd: string | undefined,
  events: ProcessEvents,
) => ProcessPort;

export interface TerminalDriverInput {
  argv: readonly string[];
  cwd?: string;
  start: StartProcess;
}

const WORDS = {
  RUNNING: 'running',
  exited: (code: number | undefined, signal: string | undefined): string =>
    signal === undefined ? `exited ${String(code ?? '')}`.trim() : `killed ${signal}`,
  ONLY_STDIN:
    'a terminal takes typed text and keys on its stdin box only: type, fill, or press Enter or Control+C on "stdin"',
  ended: (status: string): string => `the command ${status}, so its stdin is closed`,
  sent: (line: string): string =>
    `"${line}" is already sent to the command, and a terminal cannot take it back. Press Enter to end the line, or Control+C to interrupt.`,
} as const;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function text(name: string): UiNode {
  return { role: UiRole.TEXT, name, states: [ElementState.VISIBLE], children: [] };
}

function list(name: string, lines: readonly string[]): UiNode {
  const shown = lines.slice(-TERMINAL_LINES_SHOWN);
  const cut = lines.length - shown.length;
  return {
    role: UiRole.LIST,
    name,
    states: [ElementState.VISIBLE],
    ...(0 < cut ? { notShown: cut } : {}),
    children: shown.map(text),
  };
}

/** One row of the terminal, in the units the peer measures a window in. */
const ROW = { WIDTH: 800, HEIGHT: 16 } as const;

/**
 * Give every element a place, one row each, as lines on a screen.
 *
 * The peer counts an element as on screen only when it has a frame inside its window, so a tree
 * with no frames reads as all hidden, and a text check on a line the command printed answered
 * "held only on a hidden element". A terminal shows each of these rows, so each gets one.
 */
function laidOut(root: UiNode): UiNode {
  let row = 0;
  const place = (node: UiNode): UiNode => {
    const top = row;
    if (0 === node.children.length) {
      row += 1;
    }
    const children = node.children.map(place);
    const rows = Math.max(1, row - top);
    return {
      ...node,
      frame: [0, top * ROW.HEIGHT, ROW.WIDTH, rows * ROW.HEIGHT],
      children,
    };
  };
  return place(root);
}

export class TerminalDriver implements UiDriver {
  readonly #label: string;
  readonly #process: ProcessPort;
  readonly #lines: Record<Stream, string[]> = { stdout: [], stderr: [] };
  /** The text after each stream's last newline: a prompt that ends no line. */
  readonly #partial: Record<Stream, string> = { stdout: '', stderr: '' };
  /** Grows with every line, so a settle can see that something new arrived. */
  #seen = 0;
  #exit: string | undefined;
  /** The line typed since the last Enter: what a person sees on the prompt before pressing Enter. */
  #line = '';

  constructor(input: TerminalDriverInput) {
    this.#label = input.argv.join(' ');
    this.#process = input.start(input.argv, input.cwd, {
      onLine: (stream, line) => {
        this.#lines[stream].push(line);
        this.#partial[stream] = '';
        this.#seen += 1;
      },
      onPartial: (stream, partial) => {
        this.#partial[stream] = partial;
        this.#seen += 1;
      },
      onExit: (code, signal) => {
        this.#exit = WORDS.exited(code, signal);
        this.#seen += 1;
      },
    });
  }

  /** A stream's lines, with the text after its last newline as the newest. */
  #shown(stream: Stream): readonly string[] {
    const partial = this.#partial[stream];
    return '' === partial ? this.#lines[stream] : [...this.#lines[stream], partial];
  }

  /** The session closes: a command still running gets SIGTERM. */
  stop(): void {
    if (this.#exit === undefined) {
      this.#process.signal('SIGTERM');
    }
  }

  subject(): { app: string; pid: number } {
    return { app: this.#label, pid: this.#process.pid };
  }

  read(): Promise<UiRead> {
    const running = this.#exit === undefined;
    const status: UiNode = { ...text(TerminalName.STATUS), value: this.#exit ?? WORDS.RUNNING };
    const stdin: UiNode = {
      role: UiRole.TEXTBOX,
      name: TerminalName.STDIN,
      // Kept after the exit, disabled, so a ref to it still resolves and an action on it is
      // refused with the reason rather than "no longer resolves".
      states: [ElementState.VISIBLE, running ? ElementState.ENABLED : ElementState.DISABLED],
      value: this.#line,
      children: [],
    };
    const window: UiNode = {
      role: UiRole.WINDOW,
      name: this.#label,
      states: [ElementState.VISIBLE],
      children: [
        status,
        stdin,
        list(TerminalName.OUTPUT, this.#shown(Stream.STDOUT)),
        list(TerminalName.ERRORS, this.#shown(Stream.STDERR)),
      ],
    };
    const root: UiNode = {
      role: UiRole.APPLICATION,
      name: this.#label,
      states: [],
      children: [window],
    };
    return Promise.resolve({ root: laidOut(root), unread: 0, unmapped: [] });
  }

  /**
   * Nothing is ever on top of a terminal row, so every element can be reached and seen. Whether an
   * element TAKES input is a different question, and `act` answers it with words.
   */
  reach(_target: Placed): Promise<ReachAnswer> {
    return Promise.resolve({ reach: Reach.YES });
  }

  async act(request: ActRequest): Promise<ActOutcome> {
    const before = await this.read();
    const refuse = (refused: ActRefusal, detail: string): ActOutcome => ({
      refused,
      detail,
      delivered: false,
      reachable: false,
      settled: true,
      before,
      after: before,
    });
    // NO_WINDOW and BAD_VALUE reach the peer's plain refusal, which says the detail. The others
    // carry desktop words ("is over it", "log in to an X session") that are false for a terminal.
    if (UiRole.TEXTBOX !== request.target.node.role) {
      return refuse(ActRefusal.BAD_VALUE, WORDS.ONLY_STDIN);
    }
    if (this.#exit !== undefined) {
      return refuse(ActRefusal.NO_WINDOW, WORDS.ended(this.#exit));
    }
    const value = request.value ?? '';
    const key = value.toLowerCase();
    if (ActKind.SET === request.kind && !value.startsWith(this.#line)) {
      return refuse(ActRefusal.BAD_VALUE, WORDS.sent(this.#line));
    }
    if (ActKind.TYPE === request.kind || ActKind.SET === request.kind) {
      // A fill sends only what is not sent yet: the peer reads the box after a fill, and a box that
      // showed the value is a fill that took, so it never types the value a second time.
      const rest = ActKind.SET === request.kind ? value.slice(this.#line.length) : value;
      this.#process.write(rest);
      this.#line += rest;
    } else if (ActKind.KEY === request.kind && (Key.ENTER as readonly string[]).includes(key)) {
      this.#process.write('\n');
      this.#line = '';
    } else if (ActKind.KEY === request.kind && (Key.INTERRUPT as readonly string[]).includes(key)) {
      this.#process.signal('SIGINT');
    } else {
      return refuse(ActRefusal.BAD_VALUE, WORDS.ONLY_STDIN);
    }
    const settled = await this.#settle(request.quietMs ?? 300, request.budgetMs);
    return { delivered: true, reachable: true, settled, before, after: await this.read() };
  }

  /** Wait until no new line arrived for `quietMs`, or the command exited, or the budget ran out. */
  async #settle(quietMs: number, budgetMs: number): Promise<boolean> {
    for (let waited = 0; waited < budgetMs; waited += quietMs) {
      const seen = this.#seen;
      await sleep(quietMs);
      if (this.#exit !== undefined || seen === this.#seen) {
        return true;
      }
    }
    return false;
  }
}
