import { spawn } from 'node:child_process';
import type { ProcessEvents, ProcessPort } from './terminal-driver.js';

/**
 * The parts of `reticle-computer --command` that can be tested without a bridge: what to run, the
 * line that says the session joined, and the child process behind `ProcessPort`.
 */

const Flag = { COMMAND: '--command', CWD: '--cwd' } as const;

const WORDS = {
  FORM: `give the command as a JSON list of words: ${Flag.COMMAND} '["npm","run","migrate"]'`,
} as const;

/** The command and the folder it runs in, from the arguments of the bin. */
export function terminalCommandOf(
  argv: readonly string[],
): { argv: string[]; cwd?: string } | { error: string } {
  const valueOf = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    return -1 === at ? undefined : argv[at + 1];
  };
  let words: unknown;
  try {
    words = JSON.parse(valueOf(Flag.COMMAND) ?? '');
  } catch {
    return { error: WORDS.FORM };
  }
  if (!Array.isArray(words) || 0 === words.length || !words.every((w) => 'string' === typeof w)) {
    return { error: WORDS.FORM };
  }
  const cwd = valueOf(Flag.CWD);
  return { argv: words, ...(cwd === undefined ? {} : { cwd }) };
}

/** The one JSON line an opener reads: `reticle_open_realm` waits for `joined: true`. */
export function terminalJoined(
  label: string,
  sessionId: string,
  pid: number,
  projectId: string | undefined,
): Record<string, unknown> {
  const session = projectId === undefined ? `, sessionId: "${sessionId}"` : '';
  return {
    joined: true,
    realm: 'terminal',
    app: label,
    pid,
    sessionId,
    needsSessionId: projectId === undefined,
    next: [
      `reticle_look { action: "page"${session} } gives the command's status, its stdin box and the lines it printed.`,
      `reticle_act_and_wait { ref, action: "type", args: { text }, until${session} } types on "stdin"; press Enter to end the line, Control+C to interrupt.`,
      `reticle_assert { text${session} } proves a line the command printed, and the "status" line says how it ended.`,
    ],
  };
}

/** The environment name that makes Python write each line at once on a pipe. */
const PYTHON_UNBUFFERED = 'PYTHONUNBUFFERED';

/**
 * A stream by line, and the text after its last newline as it arrives. `readline` gave only whole
 * lines, so a prompt such as "Name? " was never seen while the program waited for input.
 */
function byLine(
  stream: NodeJS.ReadableStream,
  name: 'stdout' | 'stderr',
  events: ProcessEvents,
): void {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    const parts = (pending + chunk).split('\n');
    pending = parts.pop() ?? '';
    for (const line of parts) {
      events.onLine(name, line.endsWith('\r') ? line.slice(0, -1) : line);
    }
    events.onPartial?.(name, pending);
  });
  stream.on('end', () => {
    if ('' !== pending) {
      events.onLine(name, pending);
      pending = '';
    }
  });
}

/** A real child process: its stdout and stderr by line, its exit, and its stdin. */
export function nodeProcess(
  argv: readonly string[],
  cwd: string | undefined,
  events: ProcessEvents,
): ProcessPort {
  const [command = '', ...args] = argv;
  const child = spawn(command, args, {
    ...(cwd === undefined ? {} : { cwd }),
    // On a pipe, Python holds its output in a buffer until the buffer is full or the program
    // ends: a server's "Serving HTTP" line never arrived, and an assert on it said "no".
    // ponytail: Python only; a pseudo-terminal would also cover C stdio, at the cost of a native module.
    env: { ...process.env, [PYTHON_UNBUFFERED]: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  byLine(child.stdout, 'stdout', events);
  byLine(child.stderr, 'stderr', events);
  child.on('exit', (code, signal) => {
    events.onExit(code ?? undefined, signal ?? undefined);
  });
  child.on('error', (error) => {
    events.onLine('stderr', String(error.message));
    events.onExit(undefined, undefined);
  });
  return {
    pid: child.pid ?? 0,
    write: (text) => {
      child.stdin.write(text);
    },
    signal: (name) => {
      child.kill(name);
    },
  };
}
