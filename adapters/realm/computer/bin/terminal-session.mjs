// reticle-computer --command '["npm","run","migrate"]' [--cwd <folder>] [--project <folder>] [--port <port>]
//
// Runs a command-line program and joins it to the Reticle bridge as a session: the computer peer
// answers for it through TerminalDriver (src/terminal/). The session stays after the program
// exits, so an agent can still read how it ended. Stop it with Ctrl-C or SIGTERM.
import { homedir } from 'node:os';

import { TERMINAL_RUNTIME } from '@reticlehq/core';
import {
  TerminalDriver,
  attachPlan,
  connectPeer,
  nodeProcess,
  terminalCommandOf,
  terminalJoined,
} from '../dist/index.js';

const say = (line) => process.stderr.write(`${line}\n`);

export async function serveTerminal(argv, read) {
  const asked = terminalCommandOf(argv);
  if ('error' in asked) {
    say(asked.error);
    return 2;
  }
  const label = asked.argv.join(' ');
  const plan = attachPlan([...argv, '--app', label], process.env, homedir(), read);
  if ('error' in plan) {
    say(plan.error);
    return 2;
  }
  const driver = new TerminalDriver({
    argv: asked.argv,
    ...(asked.cwd === undefined ? {} : { cwd: asked.cwd }),
    start: nodeProcess,
  });
  const { pid } = driver.subject();
  const sessionId = `term-${String(pid)}`;
  const peer = connectPeer({
    url: plan.url,
    ...(plan.token === undefined ? {} : { token: plan.token }),
    sessionId,
    projectId: plan.projectId ?? sessionId,
    root: asked.cwd ?? process.cwd(),
    driver,
    runtime: TERMINAL_RUNTIME,
    now: () => Date.now(),
  });
  try {
    await peer.ready;
  } catch (error) {
    say(
      `Could not reach the bridge at ${plan.url}: ${String(error)}. Start it with: reticle serve`,
    );
    return 1;
  }
  process.stdout.write(
    `${JSON.stringify(terminalJoined(label, sessionId, pid, plan.projectId))}\n`,
  );
  const stop = () => {
    driver.stop();
    peer.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);
  // The heartbeat timer does not hold the process open, so this one does.
  setInterval(() => {}, 60_000);
  return new Promise(() => {});
}
