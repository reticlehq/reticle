/**
 * The four cases get four different actions, and none of them invents a command.
 *
 * The prose diagnosis already tells them apart. What it cannot do is be executed, and the guard that
 * matters most is the negative one: a start-the-dev-server command handed back while a dev server is
 * already up starts a SECOND one on a second port, which is the failure the whole probe exists to
 * prevent.
 */

import { describe, it, expect } from 'vitest';
import { NoSessionAction } from '@reticlehq/core';
import { nextActionFor, renderNextAction } from './no-session-next-action.js';

const DEV = { command: 'pnpm run dev', script: 'dev' } as const;

describe('nextActionFor', () => {
  it('nothing listening: hand back the project’s own dev command', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: DEV,
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBe('pnpm run dev');
  });

  it('nothing listening: an app one directory down is handed over with its cd', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: { command: 'npm run dev', script: 'dev', directory: 'frontend' },
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBe('cd frontend && npm run dev');
    expect(next.reason).toContain('frontend');
  });

  it('nothing listening and no dev script: says so, and returns NO command', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: undefined,
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBeUndefined();
    expect(next.reason).toContain('no dev script');
  });

  it('nothing listening and several child apps: chooses none and names them all', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: undefined,
      childApps: ['MagicBook', 'web'],
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBeUndefined();
    expect(next.reason).toContain('MagicBook');
    expect(next.reason).toContain('web');
    expect(next.reason).not.toContain('no dev script');
    // A workspace has a package.json at its root, so the sentence must not say there is none.
    expect(next.reason).not.toContain('no package.json');
  });

  it('nothing listening and Flutter project: names Flutter and explains canvas rendering instead of no dev script', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [],
      dev: undefined,
      exists: (file) => 'pubspec.yaml' === file,
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBeUndefined();
    expect(next.reason).toContain('This is a Flutter project.');
    expect(next.reason).toContain('canvas element');
    expect(next.reason).not.toContain('no dev script');
  });

  it('nothing listening and other non-JS project: names the ecosystem', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [],
      dev: undefined,
      exists: (file) => 'requirements.txt' === file,
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBeUndefined();
    expect(next.reason).toContain('This looks like a Python project');
    expect(next.reason).not.toContain('no dev script');
    expect(next.reason).not.toContain('snippet below');
  });

  it('mixed Flutter and JS project with no dev script: describes the JS manifest', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [],
      dev: undefined,
      exists: (file) => ['package.json', 'pubspec.yaml'].includes(file),
    });
    expect(next.reason).toContain('no dev script');
    expect(next.reason).not.toContain('Flutter');
  });

  it('carries the port the dev script pins, so the agent knows where the app will be', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: { command: 'npm run dev', script: 'dev', port: 4311 },
    });
    expect(next.port).toBe(4311);
  });

  it('something listening but the project is not wired: run init, NOT the dev server', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [5173],
      dev: DEV,
    });
    expect(next.action).toBe(NoSessionAction.RUN_INIT);
    expect(next.command).toBe('npx @reticlehq/server init');
    expect(next.command).not.toContain('run dev');
  });

  it('a config found in another app directory is a scope problem, never an init problem', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [5173],
      dev: DEV,
      configsElsewhere: [{ directory: '/repo/apps/client', projectId: 'client-1' }],
    });
    expect(next.action).toBe(NoSessionAction.OPEN_APP);
    expect(next.command).not.toBe('npx @reticlehq/server init');
    expect(next.reason).toContain('/repo/apps/client');
    expect(next.reason).toContain('client-1');
    expect(next.reason).toMatch(/scope|directory/i);
    expect(next.reason).toContain('reticle_lease');
  });

  it('a wired app is listening: open it — never a second dev server', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [5173],
      dev: DEV,
    });
    expect(next.action).toBe(NoSessionAction.OPEN_APP);
    expect(next.command).toBe('npx @reticlehq/server open http://localhost:5173');
    expect(next.port).toBe(5173);
  });

  // The default MCP registration runs Reticle through `npx`, with no `reticle` bin on PATH: a bare
  // `reticle open` / `reticle init` is "command not found" exactly where it is handed out (#1456).
  it('every Reticle command it hands back runs without a global install', () => {
    const reopen = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [5173],
      dev: DEV,
    });
    const open = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [5173],
      dev: DEV,
    });
    const init = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [5173],
      dev: DEV,
    });

    expect(reopen.action).toBe(NoSessionAction.REOPEN_APP);
    expect(open.action).toBe(NoSessionAction.OPEN_APP);
    expect(init.action).toBe(NoSessionAction.RUN_INIT);
    for (const next of [reopen, open, init]) {
      expect(next.command).toMatch(/^npx @reticlehq\/server (open|init)\b/);
    }
  });

  // The prose half of this same payload says, for this exact branch, that the most likely cause is
  // a dev server older than the plugin (`no-session-diagnosis.ts`). The executable half said only
  // "open the app" — and the executable half is the one an agent acts on. An agent that opens a
  // bundle built before `init` ran gets no session, and nothing in the answer it followed told it
  // that reloading a stale bundle cannot work however many times it tries.
  it('a wired app that has NEVER connected names the stale dev server, not just the open', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [5173],
      dev: DEV,
    });
    expect(next.reason).toMatch(/restart/i);
    expect(next.reason).toMatch(/dev server/i);
  });

  // ...and it must NOT say it once a session has connected before: there the wiring is proven and a
  // restart is a wild goose chase.
  it('does not blame the dev server once a session has connected before', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      previouslyConnected: true,
      listening: [5173],
      dev: DEV,
    });
    expect(next.reason).not.toMatch(/restart/i);
  });

  it('never returns a start command while ANYTHING is listening', () => {
    for (const initialized of [true, false]) {
      const next = nextActionFor({
        everConnected: false,
        initialized,
        listening: [5173],
        dev: DEV,
      });
      expect(next.action).not.toBe(NoSessionAction.START_DEV_SERVER);
      expect(next.command ?? '').not.toContain(DEV.command);
    }
  });

  it('several listeners: no command, because none of them can be attributed to this project', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [5173, 8080],
      dev: DEV,
    });
    expect(next.action).toBe(NoSessionAction.OPEN_APP);
    expect(next.command).toBeUndefined();
    expect(next.reason).toContain('5173, 8080');
  });

  it('a session was here and went away: reopen, whatever the ports say', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [],
      dev: DEV,
    });
    expect(next.action).toBe(NoSessionAction.REOPEN_APP);
    expect(next.command).toBeUndefined();
  });

  it('a session was here AND a port is bound: say so, so nobody starts a second stack', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [5173],
      dev: DEV,
    });
    expect(next.action).toBe(NoSessionAction.REOPEN_APP);
    expect(next.reason).toContain('5173');
    expect(next.reason).toMatch(/serving a page/i);
    expect(next.reason).toMatch(/may not be this app/i);
    expect(next.reason).toMatch(/second stack/i);
    expect(next.command).toBe('npx @reticlehq/server open http://localhost:5173');
    expect(next.port).toBe(5173);
  });

  // First run on a machine with another project's dev server on 5173: the app was on 5190, and
  // the one command handed back opened the OTHER project. The daemon had the right url in hand —
  // it was already quoted in the prose beside the command. The scan covers the departed port, so
  // 5190 answering is what makes reopening it right.
  it('reopens the url the departed session was on, not a port the scan happened to find', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [5173, 5190],
      dev: DEV,
      lastKnownUrl: 'http://localhost:5190/counter?__reticle_session=lease-1&tab=2',
    });
    expect(next.action).toBe(NoSessionAction.REOPEN_APP);
    expect(next.command).toBe('npx @reticlehq/server open http://localhost:5190/counter?tab=2');
    expect(next.port).toBe(5190);
  });

  // The dev server was stopped, and the port the departed session was on is gone with it. "Reopen
  // that — do not start a second stack" then points at a dead socket AND forbids the one action
  // that helps, so the restart command has to win (reticle#1421).
  it('the departed port is gone and nothing listens: restart, do not reopen the dead url', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [],
      dev: DEV,
      lastKnownUrl: 'http://127.0.0.1:44549/orders',
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBe('pnpm run dev');
    expect(next.reason).toContain('44549');
    expect(next.reason).toMatch(/gone|stopped/i);
  });

  // The original #1421 bug survived an empty-scan guard: any other project listening (a second
  // repo on :3000) kept "reopen the dead url" in place. The departed port itself is the evidence.
  it('the departed port is gone while ANOTHER port listens: still restart, do not reopen', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [3000],
      dev: DEV,
      lastKnownUrl: 'http://127.0.0.1:44549/orders',
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBe('pnpm run dev');
    expect(next.reason).toContain('44549');
    expect(next.reason).not.toMatch(/nothing is listening on the ports Reticle scans/i);
  });

  it('a wired project whose only port is slow: open it, never start a second dev server', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      slowListeners: [3000],
      dev: DEV,
    });
    expect(next.action).toBe(NoSessionAction.OPEN_APP);
    expect(next.port).toBe(3000);
    expect(next.command).toBe('npx @reticlehq/server open http://localhost:3000');
    expect(next.reason).toMatch(/do not start a second/i);
  });

  it('the departed port is slow, not gone: reopen it rather than start a second stack', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [],
      slowListeners: [44549],
      dev: DEV,
      lastKnownUrl: 'http://127.0.0.1:44549/orders',
    });
    expect(next.action).toBe(NoSessionAction.REOPEN_APP);
    expect(next.command).toBe('npx @reticlehq/server open http://127.0.0.1:44549/orders');
  });

  it('the departed port still answers: reopen it, as before', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [44549],
      dev: DEV,
      lastKnownUrl: 'http://127.0.0.1:44549/orders',
    });
    expect(next.action).toBe(NoSessionAction.REOPEN_APP);
    expect(next.command).toBe('npx @reticlehq/server open http://127.0.0.1:44549/orders');
  });
});

describe('renderNextAction', () => {
  it('puts the literal command in the prose, in backticks', () => {
    const line = renderNextAction(
      nextActionFor({ everConnected: false, initialized: true, listening: [], dev: DEV }),
    );
    expect(line).toContain('`pnpm run dev`');
  });

  it('renders the reason alone when there is no command to name', () => {
    const line = renderNextAction(
      nextActionFor({ everConnected: false, initialized: true, listening: [], dev: undefined }),
    );
    expect(line).not.toContain('``');
    expect(line).toContain('no dev script');
  });
});

describe('the scan is narrow, and the reason must say so in both branches', () => {
  /**
   * The same function states the same fact at two confidence levels. The branch with no dev script
   * says the app is "probably not running"; the branch that HANDS OVER A COMMAND says flatly that
   * it "is not running" — and that is the branch where being wrong costs something, because the
   * agent then starts a second dev server on a second port. The comment ten lines below calls that
   * "the exact confusion the probe exists to prevent".
   *
   * It is also contradicted inside its own payload: the paragraph above it says the scan is narrow,
   * that a server on any other port is invisible to it, and that the app being up should be checked
   * rather than assumed. Measured on this machine, three dev servers were running on ports the scan
   * does not cover while it reported the app was not running.
   */
  it('does not assert the app is down when the scan cannot see every port', () => {
    const withScript = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: DEV,
    });
    expect(withScript.reason).not.toMatch(/so the app is not running/);
    expect(withScript.reason).toMatch(/probably|may not/i);
  });

  it('still hands over the command, because starting it is usually right', () => {
    const withScript = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: DEV,
    });
    expect(withScript.command).toBe('pnpm run dev');
  });

  it('names the other possibility, so a running app on an unscanned port is not started twice', () => {
    const withScript = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: DEV,
    });
    expect(withScript.reason).toMatch(/URL|another port|different port/i);
  });
});

/**
 * The split brain: the app is connected, wired and live — to a different daemon on the same machine.
 *
 * This is the shape of the field report where every individual check is green and the chain is
 * broken, and every other action in this file is the wrong one for it. It has to outrank all of
 * them, including `everConnected`, because it is the only cause here backed by positive evidence
 * about another process rather than by an absence observed from this one.
 */
describe('nextActionFor — the app is on another daemon', () => {
  const SPLIT = 'this project’s app is connected to a DIFFERENT Reticle daemon (:4400)';

  it('names the split instead of telling the agent to start a running dev server', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: DEV,
      splitBrain: SPLIT,
    });
    expect(next.action).toBe(NoSessionAction.DAEMON_SPLIT);
    expect(next.reason).toBe(SPLIT);
    expect(next.command).toBeUndefined();
  });

  it('outranks a dev server that IS listening — opening the page again changes nothing', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [5173],
      dev: DEV,
      splitBrain: SPLIT,
    });
    expect(next.action).toBe(NoSessionAction.DAEMON_SPLIT);
  });

  it('outranks an unwired directory — `init` cannot fix a daemon on the wrong port', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [5173],
      dev: DEV,
      splitBrain: SPLIT,
    });
    expect(next.action).toBe(NoSessionAction.DAEMON_SPLIT);
  });

  it('outranks a session this daemon served earlier', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [5173],
      dev: DEV,
      splitBrain: SPLIT,
    });
    expect(next.action).toBe(NoSessionAction.DAEMON_SPLIT);
  });

  it('changes nothing when there is no split', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: DEV,
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
  });
});

/**
 * A refusal outranks "somebody connected once".
 *
 * Both refusal branches were already here and already right, and neither could be reached once any
 * session had ever connected: `everConnected` is a LIFETIME fact and short-circuited first, while a
 * refusal is a fact about the last hello. So the payload contradicted itself — the message said the
 * daemon had refused a page on its token, and the next action beside it said the tab was closed and
 * offered to reopen it. Reopening produces another refusal.
 */
describe('a refused page is not a closed tab', () => {
  const refused = {
    everConnected: true,
    initialized: true,
    previouslyConnected: true,
    authRefused: true,
    listening: [5173],
    dev: undefined,
  };

  it('answers the token, not the tab, even after a session connected earlier', () => {
    const next = nextActionFor(refused);
    expect(next.reason).toMatch(/token/i);
    expect(next.reason).not.toMatch(/tab was closed/i);
  });

  // The negative control: with no refusal recorded, reopening is still the right advice.
  it('still says reopen when nothing was refused', () => {
    const next = nextActionFor({ ...refused, authRefused: false });
    expect(next.reason).toMatch(/tab was closed/i);
  });
});

/**
 * The next action must tell the same story as the diagnosis (#1256): when the SDK saw the page
 * navigate away, "the tab was closed" is the wrong explanation sitting beside the right one.
 */
describe('a departed tab seen navigating away', () => {
  const base = {
    everConnected: true,
    initialized: true,
    listening: [3000],
    dev: undefined,
    lastKnownUrl: 'http://localhost:3000/',
  } as const;

  it('the reason says navigated away, not closed', () => {
    const next = nextActionFor({ ...base, departedTo: 'http://localhost:3000/login' });
    expect(next.action).toBe(NoSessionAction.REOPEN_APP);
    expect(next.reason).toMatch(/navigated away to http:\/\/localhost:3000\/login/);
    expect(next.reason).not.toMatch(/tab was closed/i);
  });

  it('still says closed-tab when no departure was reported', () => {
    const next = nextActionFor(base);
    expect(next.reason).toMatch(/tab was closed/i);
    expect(next.reason).not.toMatch(/navigated away to/i);
  });

  it('redacts credentials in the reported destination', () => {
    const next = nextActionFor({
      ...base,
      departedTo: 'https://user:s3cret@example.com/oauth/callback?token=abc123',
    });
    expect(next.reason).not.toContain('s3cret');
    expect(next.reason).not.toContain('abc123');
  });
});

/**
 * An app that was never wired — the MCP-only install, where `init` never ran — must not dead-end.
 *
 * Two things in one answer: the call that gets a verdict NOW with nothing installed (a lease
 * supplies the SDK itself), and the command that wires the app for good, which the agent runs.
 */
describe('nextActionFor: an app nobody has wired yet', () => {
  const INIT = 'cd web && pnpm dlx @reticlehq/server init';
  // Through reticle_run, which every surface advertises; reticle_lease alone is not on the default (#1547).
  const LEASE_5173 =
    'reticle_run { tool: "reticle_lease", args: { action: "acquire", url: "http://localhost:5173" } }';

  it('hands over THIS project’s init command, and the lease that gets a verdict now', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [5173],
      dev: DEV,
      init: INIT,
    });
    expect(next.action).toBe(NoSessionAction.RUN_INIT);
    expect(next.command).toBe(INIT);
    expect(next.reason).toContain(LEASE_5173);
    // Honest about what the supplied SDK cannot see.
    expect(next.reason).toMatch(/source file:line/);
    expect(next.reason).toMatch(/restart the dev server/i);
    expect(next.reason).toMatch(/reload/i);
  });

  it('leases the port the dev script pins when several are listening', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [3000, 5173],
      dev: { ...DEV, port: 5173 },
      init: INIT,
    });
    expect(next.reason).toContain(LEASE_5173);
  });

  it('names no URL it cannot attribute: several listening and none pinned', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [3000, 5173],
      dev: DEV,
      init: INIT,
    });
    expect(next.reason).not.toContain('url:"http://localhost:');
    expect(next.reason).toContain('reticle_lease');
  });

  it('nothing listening: start it, then the lease, and still the init command', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [],
      dev: DEV,
      init: INIT,
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBe('pnpm run dev');
    expect(next.reason).toContain('reticle_lease');
    expect(next.reason).toContain(INIT);
  });

  it('a wired app is never offered the zero-install route or an init', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: DEV,
      init: INIT,
    });
    expect(next.reason).not.toContain(INIT);
    expect(next.reason).not.toContain('reticle_lease');
  });
});

/**
 * `init` changes package.json, the lockfile and the build config. The first answer's `next_step`
 * told the agent to ask the user first, while `next_action.reason` in the same answer told it to
 * run the command itself. Every offer of `init` here asks first.
 */
describe('every offer of init asks the user first', () => {
  const ASK = 'Ask the user before you wire the app';

  it('the run-init action, and its rendered line does not order the command', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [5173],
      dev: DEV,
    });
    expect(next.action).toBe(NoSessionAction.RUN_INIT);
    expect(next.reason).toContain(ASK);
    expect(renderNextAction(next)).toBe(`NEXT ACTION: ${next.reason}`);
  });

  it('the start-dev-server action on a project never wired', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [],
      dev: DEV,
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.reason).toContain(ASK);
  });
});

/**
 * The port the project's own dev script pins outranks a machine-wide scan.
 *
 * Field report (#1687): the dev script is `next dev -p 3001`, nothing listens on :3001, and an
 * unrelated server answers on :8080. The wired branch handed back `reticle open localhost:8080`, so
 * an agent that followed the answer opened another project's app. The same shape reached the
 * reopen branch when no url from the departed session was known.
 */
describe('a pinned dev-script port outranks a lone unrelated listener', () => {
  const PINNED = { command: 'next dev -p 3001', script: 'dev', port: 3001 } as const;

  it('pinned port not listening: no command and no port for the other listener', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [8080],
      dev: PINNED,
    });
    expect(next.action).toBe(NoSessionAction.OPEN_APP);
    expect(next.command).toBeUndefined();
    expect(next.port).toBeUndefined();
    expect(next.reason).toContain('3001');
    expect(next.reason).toMatch(/not running/i);
    expect(renderNextAction(next)).not.toMatch(/run `/);
  });

  it('pinned port listening among others: opens the pinned port', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [8080, 3001],
      dev: PINNED,
    });
    expect(next.action).toBe(NoSessionAction.OPEN_APP);
    expect(next.command).toBe('npx @reticlehq/server open http://localhost:3001');
    expect(next.port).toBe(3001);
  });

  it('pinned port is the only listener: opens it, as before', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [3001],
      dev: PINNED,
    });
    expect(next.command).toBe('npx @reticlehq/server open http://localhost:3001');
    expect(next.port).toBe(3001);
  });

  it('reopen branch: pinned port not listening, so nothing is reopened on the other port', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [8080],
      dev: PINNED,
    });
    expect(next.action).toBe(NoSessionAction.REOPEN_APP);
    expect(next.command).toBeUndefined();
    expect(next.port).toBeUndefined();
    expect(next.reason).toContain('3001');
    expect(next.reason).toMatch(/not running/i);
  });

  it('reopen branch: pinned port listening among others: reopens the pinned port', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [8080, 3001],
      dev: PINNED,
    });
    expect(next.action).toBe(NoSessionAction.REOPEN_APP);
    expect(next.command).toBe('npx @reticlehq/server open http://localhost:3001');
    expect(next.port).toBe(3001);
  });

  it('a known departed url still wins over the pinned port', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [8080, 3001, 3100],
      dev: PINNED,
      lastKnownUrl: 'http://localhost:3100/counter',
    });
    expect(next.command).toBe('npx @reticlehq/server open http://localhost:3100/counter');
    expect(next.port).toBe(3100);
  });
});

/**
 * Issue #2409: when a project has a docker-compose.yml or compose.yaml that publishes a web port,
 * the hint must name that URL and `docker compose up` first instead of a host dev script on a
 * different port.
 */
describe('a docker-compose file that publishes a web port', () => {
  const COMPOSE = {
    file: 'docker-compose.yml',
    command: 'docker compose up',
    port: 5173,
    service: 'frontend',
  } as const;
  const FRONTEND_DEV = {
    command: 'npm run dev',
    script: 'dev',
    directory: 'frontend',
    port: 5175,
  } as const;

  it('nothing listening: prefers docker compose up and the published URL over the host dev script', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [],
      dev: FRONTEND_DEV,
      compose: COMPOSE,
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBe('docker compose up');
    expect(next.port).toBe(5173);
    expect(next.reason).toContain('docker-compose.yml');
    expect(next.reason).toContain('http://localhost:5173');
    expect(next.reason).toContain('docker compose up');
    expect(next.reason).not.toContain('npm run dev');
    expect(next.reason).not.toContain('5175');
  });

  it('nothing listening and no package.json dev script: still offers docker compose up', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [],
      dev: undefined,
      compose: { file: 'compose.yaml', command: 'docker compose up', port: 3000 },
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBe('docker compose up');
    expect(next.port).toBe(3000);
    expect(next.reason).toContain('compose.yaml');
    expect(next.reason).toContain('http://localhost:3000');
    expect(next.reason).toContain('http://localhost:3000"');
  });

  it('container port is serving outside this folder: names the URL and docker compose up first', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [],
      otherListeners: [5173],
      dev: FRONTEND_DEV,
      compose: COMPOSE,
    });
    expect(next.action).toBe(NoSessionAction.START_DEV_SERVER);
    expect(next.command).toBe('docker compose up');
    expect(next.port).toBe(5173);
    expect(next.reason).toContain('http://localhost:5173');
    expect(next.reason).toContain('docker compose up');
    expect(next.reason).not.toContain('probably not running');
    expect(next.reason).not.toContain('5175');
  });

  it('unwired and listening on multiple ports: picks the compose port over the dev script port', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: false,
      listening: [5175, 5173],
      dev: FRONTEND_DEV,
      compose: COMPOSE,
    });
    expect(next.action).toBe(NoSessionAction.RUN_INIT);
    expect(next.port).toBe(5173);
    expect(next.reason).toContain('docker-compose.yml');
    expect(next.reason).toContain('http://localhost:5173');
    expect(next.reason).toContain('docker compose up');
  });

  it('wired and only an unrelated port listens: names the compose file, URL and command', () => {
    const next = nextActionFor({
      everConnected: false,
      initialized: true,
      listening: [8080],
      dev: FRONTEND_DEV,
      compose: COMPOSE,
    });
    expect(next.action).toBe(NoSessionAction.OPEN_APP);
    expect(next.command).toBeUndefined();
    expect(next.port).toBeUndefined();
    expect(next.reason).toContain('docker-compose.yml');
    expect(next.reason).toContain('http://localhost:5173');
    expect(next.reason).toContain('docker compose up');
    expect(next.reason).not.toContain('dev script pins');
  });

  it('reopen branch and only an unrelated port listens: names the compose file, URL and command', () => {
    const next = nextActionFor({
      everConnected: true,
      initialized: true,
      listening: [8080],
      dev: FRONTEND_DEV,
      compose: COMPOSE,
    });
    expect(next.action).toBe(NoSessionAction.REOPEN_APP);
    expect(next.command).toBeUndefined();
    expect(next.port).toBeUndefined();
    expect(next.reason).toContain('docker-compose.yml');
    expect(next.reason).toContain('http://localhost:5173');
    expect(next.reason).toContain('docker compose up');
    expect(next.reason).not.toContain('dev script pins');
  });
});
