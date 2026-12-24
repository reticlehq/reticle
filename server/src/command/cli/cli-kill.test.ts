/**
 * `kill` has to hit the listener and nothing else.
 *
 * The command everyone reaches for to free the bridge port is `lsof -ti tcp:4400 | xargs kill -9`,
 * and it takes down the agent's own `reticle mcp` proxy along with the daemon, because the proxy
 * holds a CLIENT socket on that port and `-ti` does not filter. After that the agent's tool calls
 * get no reply at all — not an error, not a timeout — and nothing is written to the proxy log,
 * because the process that writes it is the one that died. That is the mechanism behind most
 * "my MCP disconnected" reports, and we effectively recommended it (#114, #110).
 *
 * So the plan is decided from a LISTENER lookup only, and it is pure here so the rule is tested on
 * every platform while the signalling stays at the call site.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SHUTDOWN_PATH } from '@reticlehq/core';
import { KillAction, planKill, requestShutdown, runKill, stopWedgedDaemon } from './cli-kill.js';
import { PortPresence } from '@/command/daemon/binding/port-presence.js';

const DAEMON_PID = 70244;
const STRANGER_PID = 99001;

describe('planKill', () => {
  it('has nothing to do when no listener and no live recorded pid', () => {
    expect(
      planKill({ listener: null, recordedPid: null, answersStatus: false, force: false }).action,
    ).toBe(KillAction.NOTHING);
  });

  it('kills the listener when it is the pid we recorded for the port', () => {
    const plan = planKill({
      listener: { pid: DAEMON_PID, command: 'node' },
      recordedPid: DAEMON_PID,
      answersStatus: false,
      force: false,
    });
    expect(plan.action).toBe(KillAction.KILL);
    expect(plan.pid).toBe(DAEMON_PID);
  });

  /**
   * A daemon from another checkout owns the port and our pid file knows nothing about it. It answers
   * `/status`, which is the only evidence that matters: it is a Reticle daemon, so it is ours to
   * stop. Refusing here would leave the port held by the exact process this command exists to clear.
   */
  it('kills a listener that answers /status even when our pid file disagrees', () => {
    const plan = planKill({
      listener: { pid: STRANGER_PID, command: 'node' },
      recordedPid: DAEMON_PID,
      answersStatus: true,
      force: false,
    });
    expect(plan.action).toBe(KillAction.KILL);
    expect(plan.pid).toBe(STRANGER_PID);
  });

  it('refuses a listener that is neither ours nor a daemon, and names it', () => {
    const plan = planKill({
      listener: { pid: STRANGER_PID, command: 'Docker' },
      recordedPid: null,
      answersStatus: false,
      force: false,
    });
    expect(plan.action).toBe(KillAction.REFUSE);
    expect(plan.reason).toContain('Docker');
    expect(plan.reason).toContain(String(STRANGER_PID));
    expect(plan.reason).toContain('--force');
    // `stop --force` reaches this refusal too (it is `kill` without the override), so "run it again
    // with --force" told a user who had just passed --force to repeat the call that refused them.
    expect(plan.reason).toContain('restart --force');
    expect(plan.reason).not.toContain('Run it again with');
  });

  it('kills it anyway under --force, and says the choice was forced', () => {
    const plan = planKill({
      listener: { pid: STRANGER_PID, command: 'Docker' },
      recordedPid: null,
      answersStatus: false,
      force: true,
    });
    expect(plan.action).toBe(KillAction.KILL);
    expect(plan.pid).toBe(STRANGER_PID);
    expect(plan.forced).toBe(true);
  });

  /**
   * Windows has no `lsof`, and neither does a slim container. Falling back to the recorded pid is
   * what keeps the command usable there; claiming we identified the listener would not be.
   */
  it('falls back to the recorded pid when the listener lookup cannot run, and says so', () => {
    const plan = planKill({
      listener: null,
      recordedPid: DAEMON_PID,
      answersStatus: true,
      force: false,
    });
    expect(plan.action).toBe(KillAction.KILL);
    expect(plan.pid).toBe(DAEMON_PID);
    expect(plan.identifiedListener).toBe(false);
  });

  /**
   * #1937: a daemon stuck in its exit holds the port, answers nothing, and the pid file no longer
   * names it. Its command line still says it is a Reticle daemon, so `restart` may stop it. It used
   * to refuse it as "not a Reticle daemon", and the port stayed held until a person killed it.
   */
  it('kills a listener whose command line is a Reticle daemon, with no record of its pid', () => {
    const plan = planKill({
      listener: { pid: STRANGER_PID, command: 'node', reticleDaemon: true },
      recordedPid: null,
      answersStatus: false,
      force: false,
    });
    expect(plan.action).toBe(KillAction.KILL);
    expect(plan.pid).toBe(STRANGER_PID);
    expect(plan.forced).toBe(false);
  });

  it('never plans to kill without a pid', () => {
    for (const force of [false, true]) {
      const plan = planKill({ listener: null, recordedPid: null, answersStatus: true, force });
      expect(plan.action).not.toBe(KillAction.KILL);
    }
  });

  /**
   * #1243: with no `lsof` (every Windows machine) and no pid file (a daemon started from another
   * checkout), a daemon can answer /status while no pid names it. NOTHING claimed the port was free
   * and the command exited 0; say the truth instead — the port is held and nothing can be signalled.
   */
  it('does not say NOTHING while a daemon answers with no pid to signal', () => {
    for (const force of [false, true]) {
      const plan = planKill({ listener: null, recordedPid: null, answersStatus: true, force });
      expect(plan.action).toBe(KillAction.REFUSE);
      expect(plan.reason).toContain('/status');
    }
  });

  it('kills the host listener when the daemon reports the same pid', () => {
    const plan = planKill({
      listener: null,
      recordedPid: null,
      answersStatus: true,
      force: false,
      statusPid: STRANGER_PID,
      hostListenerPid: STRANGER_PID,
    });
    expect(plan.action).toBe(KillAction.KILL);
    expect(plan.pid).toBe(STRANGER_PID);
    expect(plan.identifiedListener).toBe(true);
    expect(plan.forced).toBe(false);
  });

  it('kills the host listener when the daemon is too old to report a pid', () => {
    const plan = planKill({
      listener: null,
      recordedPid: null,
      answersStatus: true,
      force: false,
      hostListenerPid: STRANGER_PID,
    });
    expect(plan.action).toBe(KillAction.KILL);
    expect(plan.pid).toBe(STRANGER_PID);
  });

  /**
   * #1306: a daemon in WSL2 or a container reports a pid from another process space. Signalling
   * that number on the host can kill an unrelated process; refuse instead.
   */
  it('refuses a daemon pid that the host listener does not confirm', () => {
    const plan = planKill({
      listener: null,
      recordedPid: null,
      answersStatus: true,
      force: true,
      statusPid: STRANGER_PID,
      hostListenerPid: DAEMON_PID,
    });
    expect(plan.action).toBe(KillAction.REFUSE);
    expect(plan.reason).toContain(String(STRANGER_PID));
    expect(plan.reason).toContain(String(DAEMON_PID));
  });

  it('does not trust a daemon pid when no host listener lookup ran', () => {
    const plan = planKill({
      listener: null,
      recordedPid: null,
      answersStatus: true,
      force: true,
      statusPid: STRANGER_PID,
    });
    expect(plan.action).toBe(KillAction.REFUSE);
  });

  it('prefers the host listener to a live pid our records hold for another process', () => {
    const plan = planKill({
      listener: null,
      recordedPid: DAEMON_PID,
      answersStatus: true,
      force: false,
      statusPid: STRANGER_PID,
      hostListenerPid: STRANGER_PID,
    });
    expect(plan.pid).toBe(STRANGER_PID);
  });
});

/**
 * Success is a fact about the PORT, not about the signal.
 *
 * #1243: on Windows the answer used to be the signal result alone, so `kill --force` exited 0 while
 * the daemon still answered /status. The regression drives the whole decision with a faked port.
 */
describe('runKill', () => {
  const STATUS = { running: true, version: '4.3.0', sessions: [], pid: DAEMON_PID };

  const harness = (
    presences: PortPresence[],
    status: unknown,
    hostListenerPid: number | null = null,
  ) => {
    const calls = { terminated: [] as number[], removed: 0, events: [] as string[] };
    let index = 0;
    const deps = {
      presence: (): Promise<PortPresence> =>
        Promise.resolve(presences[index++] ?? PortPresence.FREE),
      status: (): Promise<unknown> => Promise.resolve(status),
      listener: () => null,
      hostListenerPid: () => hostListenerPid,
      recordedPid: () => null,
      shutdown: () => Promise.resolve(true),
      terminate: (pid: number): Promise<{ gone: boolean; escalated: boolean }> => {
        calls.terminated.push(pid);
        return Promise.resolve({ gone: true, escalated: false });
      },
      removePid: (): void => {
        calls.removed += 1;
      },
      log: (event: string): void => {
        calls.events.push(event);
      },
    };
    return { deps, calls };
  };

  it('targets the host listener when /status reports the same pid', async () => {
    const h = harness([PortPresence.DAEMON, PortPresence.FREE], STATUS, DAEMON_PID);

    expect(await runKill(4400, false, h.deps)).toBe(true);
    expect(h.calls.terminated).toEqual([DAEMON_PID]);
    expect(h.calls.removed).toBe(1);
    expect(h.calls.events).toContain('reticle_killed');
  });

  it('refuses when /status and the host listener name different pids', async () => {
    const h = harness([PortPresence.DAEMON], STATUS, STRANGER_PID);

    expect(await runKill(4400, true, h.deps)).toBe(false);
    expect(h.calls.terminated).toEqual([]);
    expect(h.calls.events).toContain('reticle_kill_refused');
  });

  it('does not report the port freed while it still answers /status', async () => {
    const h = harness([PortPresence.DAEMON, PortPresence.DAEMON], STATUS, DAEMON_PID);

    expect(await runKill(4400, true, h.deps)).toBe(false);
    expect(h.calls.events).not.toContain('reticle_killed');
    expect(h.calls.events).toContain('reticle_kill_port_still_held');
  });

  it('refuses instead of reporting freed when the answering daemon names no pid', async () => {
    const h = harness([PortPresence.DAEMON], { running: true, version: '3.3.0', sessions: [] });

    expect(await runKill(4400, true, h.deps)).toBe(false);
    expect(h.calls.terminated).toEqual([]);
    expect(h.calls.events).toContain('reticle_kill_refused');
  });

  it('does not report a port with an unidentifiable listener freed', async () => {
    const h = harness([PortPresence.FOREIGN], undefined);

    expect(await runKill(4400, true, h.deps)).toBe(false);
    expect(h.calls.events).toContain('reticle_kill_nothing_to_do');
  });
});

/**
 * `stop` and `kill` ask the daemon over loopback before they send a signal. On Windows a signal ends
 * the process at once, so the daemon never ran its shutdown path and sent no stop event.
 */
describe('requestShutdown', () => {
  const TOKEN = 'a-secret-pairing-token';
  let server: http.Server | undefined;
  afterEach(async () => {
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
    server = undefined;
  });

  function daemon(answer: (req: http.IncomingMessage) => number): Promise<number> {
    server = http.createServer((req, res) => {
      res.writeHead(answer(req)).end();
    });
    const listening = server;
    return new Promise((resolve) => {
      listening.listen(0, '127.0.0.1', () => {
        resolve((listening.address() as AddressInfo).port);
      });
    });
  }

  it('sends the pairing token and says yes when the daemon accepts', async () => {
    const port = await daemon((req) =>
      'POST' === req.method &&
      SHUTDOWN_PATH === req.url &&
      `Bearer ${TOKEN}` === req.headers.authorization
        ? 202
        : 401,
    );
    expect(await requestShutdown(port, TOKEN)).toBe(true);
  });

  it('says no for an older daemon without the route, so the caller sends the signal', async () => {
    const port = await daemon(() => 404);
    expect(await requestShutdown(port, TOKEN)).toBe(false);
  });

  it('says no with no token to send, and does not ask', async () => {
    let asked = false;
    const port = await daemon(() => {
      asked = true;
      return 202;
    });
    expect(await requestShutdown(port, undefined)).toBe(false);
    expect(asked).toBe(false);
  });

  it('says no when nothing listens', async () => {
    const port = await daemon(() => 202);
    await new Promise<void>((done) => server?.close(() => done()));
    server = undefined;
    expect(await requestShutdown(port, TOKEN)).toBe(false);
  });
});

/**
 * #1937: the MCP proxy found a Reticle daemon that held the bridge port and did not answer. It
 * moved to another port, which the app's SDK never dials. It must stop that daemon and keep the port.
 */
describe('stopWedgedDaemon', () => {
  const PORT = 4400;
  const fakes = (presences: PortPresence[], reticleDaemon: boolean) => {
    const state = {
      kills: 0,
      presence: (): Promise<PortPresence> =>
        Promise.resolve(presences.shift() ?? PortPresence.FREE),
      holder: () => ({ pid: STRANGER_PID, command: 'node', reticleDaemon }),
      kill: (): Promise<boolean> => {
        state.kills += 1;
        return Promise.resolve(true);
      },
      wait: (): Promise<void> => Promise.resolve(),
    };
    return state;
  };

  it('stops a Reticle daemon that holds the port and still does not answer', async () => {
    const d = fakes([PortPresence.FOREIGN, PortPresence.FOREIGN], true);
    expect(await stopWedgedDaemon(PORT, d)).toBe(true);
    expect(d.kills).toBe(1);
  });

  it('never stops a holder whose command line is not a Reticle daemon', async () => {
    const d = fakes([PortPresence.FOREIGN, PortPresence.FOREIGN], false);
    expect(await stopWedgedDaemon(PORT, d)).toBe(false);
    expect(d.kills).toBe(0);
  });

  it('leaves a daemon that answers on the second look, because it was only starting', async () => {
    const d = fakes([PortPresence.FOREIGN, PortPresence.DAEMON], true);
    expect(await stopWedgedDaemon(PORT, d)).toBe(false);
    expect(d.kills).toBe(0);
  });

  /**
   * On a busy machine a healthy daemon took more than the 1-second probe to answer `/status`, so
   * `status` called it FOREIGN while `doctor` found it running seconds later. The second look must
   * give it a generous limit, or the proxy stops a daemon that other agents use.
   */
  it('leaves a daemon that answers only after the short probe gives up, because it is busy', async () => {
    const answersAfterMs = 3_000;
    const timeouts: (number | undefined)[] = [];
    const d = {
      ...fakes([], true),
      presence: (statusTimeoutMs?: number): Promise<PortPresence> => {
        timeouts.push(statusTimeoutMs);
        const answers = statusTimeoutMs !== undefined && statusTimeoutMs > answersAfterMs;
        return Promise.resolve(answers ? PortPresence.DAEMON : PortPresence.FOREIGN);
      },
    };
    expect(await stopWedgedDaemon(PORT, d)).toBe(false);
    expect(d.kills).toBe(0);
    expect(timeouts[0], 'the first look is the usual short probe').toBeUndefined();
  });

  it('does nothing on a free port or a daemon that answers', async () => {
    for (const presence of [PortPresence.FREE, PortPresence.DAEMON]) {
      const d = fakes([presence], true);
      expect(await stopWedgedDaemon(PORT, d)).toBe(false);
      expect(d.kills).toBe(0);
    }
  });
});
