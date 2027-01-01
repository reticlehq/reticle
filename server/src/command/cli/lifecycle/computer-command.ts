/**
 * `reticle computer`: the start of Reticle on a machine. It makes sure the daemon runs, then opens
 * `reticle-computer` on it. With no words after it, that is the control panel, which shows what an
 * agent does in every realm. Words after it go to `reticle-computer` as they are: `--app Mail`
 * joins an application, `--command '["npm","test"]'` joins a terminal, `--list` lists applications.
 */
import { spawn as nodeSpawn } from 'node:child_process';

import { defaultComputerCommand } from '@/surface/tools/realm-open.js';

const PANEL_FLAG = '--panel';
const PORT_FLAG = '--port';

/** The words for `reticle-computer`: the panel when none were given, and always this daemon's port. */
export function computerArgs(rest: readonly string[], port: number): string[] {
  const words = rest.filter((word, i) => PORT_FLAG !== word && PORT_FLAG !== rest[i - 1]);
  return [...(0 === words.length ? [PANEL_FLAG] : words), PORT_FLAG, String(port)];
}

export interface ComputerDeps {
  ensureDaemon: (port: number) => Promise<void>;
  /** Runs the program with the terminal of this command, and gives its exit code. */
  run?: (cmd: string, args: readonly string[]) => Promise<number>;
}

const runInherited = (cmd: string, args: readonly string[]): Promise<number> =>
  new Promise((done) => {
    const child = nodeSpawn(cmd, [...args], { stdio: 'inherit' });
    child.on('error', () => done(1));
    child.on('exit', (code) => done(code ?? 0));
  });

export async function handleComputer(
  port: number,
  rest: readonly string[],
  deps: ComputerDeps,
): Promise<number> {
  await deps.ensureDaemon(port);
  const { cmd, args } = defaultComputerCommand();
  return (deps.run ?? runInherited)(cmd, [...args, ...computerArgs(rest, port)]);
}
