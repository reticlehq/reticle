#!/usr/bin/env node
// reticle-computer: joins a running application to the Reticle bridge, so the tools an agent
// has for a web page work on it: macOS, Windows and Linux. Nothing is installed in the application.
// With --host (or RETICLE_HOST) it joins a daemon on another machine: run it in a container or a
// virtual machine of its own, and the agent works there while the person keeps their screen.
//
//   reticle-computer --app <name> [--project <folder>] [--port <port>] [--host <host>] [--watch <folder>]...
//                        [--no-electron-switch] [--background-only] [--no-hud] [--open]
//   reticle-computer --sandbox linux --app <name> --open "<command>"   (a Linux desktop of its own)
//   reticle-computer --sandbox stop
//   reticle-computer --command '["npm","run","migrate"]' [--cwd <folder>]   (a command-line program)
//   reticle-computer --panel [--port <port>]  (the control panel alone: every realm's run, no app joined)
//   reticle-computer --list                   (the applications that are open, as JSON)
//   reticle-computer --app <name> --doctor     (checks that it can work, and says what to do)
//
// The terminal needs Accessibility permission. The command stays open until you stop it.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { nodeWorkspace } from '@reticlehq/terminal';

import {
  MacDriver,
  PIN_WAIT_MS,
  PinnedDriver,
  findWindow,
  attachPlan,
  panelPlan,
  wantsPanel,
  inCoworkVm,
  COWORK_VM_MESSAGE,
  connectPeer,
  OWNER_SETTINGS_FILE,
  STOPPED_FILE,
  STOPPED_THIS_TASK,
  ASK_AGAIN_FILE,
  withAskAgain,
  clearLegacyStop,
  doctorReport,
  electronWarning,
  helperLaunch,
  makeRunnable,
  mustBuild,
  panelProgram,
  isElectron,
  joinedAnswer,
  macHud,
  followHookStream,
  sendPanelControl,
  panelMissingMessage,
  pickApp,
  servingHelper,
  withOwnerLimits,
} from '../dist/index.js';

const say = (line) => process.stderr.write(`${line}\n`);
const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined);

// A Linux desktop of its own for the agent, in a container: native/linux/sandbox.mjs.
if (process.argv.includes('--sandbox')) {
  const { sandbox } = await import('../native/linux/sandbox.mjs');
  process.exit(await sandbox(process.argv.slice(2)));
}

// A command-line program as a session: bin/terminal-session.mjs.
if (process.argv.includes('--command')) {
  const { serveTerminal } = await import('./terminal-session.mjs');
  process.exit(await serveTerminal(process.argv.slice(2), read));
}

// In the Linux virtual machine of Claude Cowork, the applications and the daemon are on the Mac.
if (inCoworkVm(process.platform, process.cwd(), homedir())) {
  say(COWORK_VM_MESSAGE);
  process.exit(2);
}

// The limits of the person at the machine, from files of their own. No flag lifts them.
const ownerDir = `${homedir()}/.reticle`;
const stoppedPath = `${ownerDir}/${STOPPED_FILE}`;
const asked = attachPlan(process.argv.slice(2), process.env, homedir(), read);
// A Stop of an earlier release wrote a file that blocked every later join. Stop now ends one task.
clearLegacyStop(stoppedPath, {
  exists: existsSync,
  remove: (path) => rmSync(path, { force: true }),
});
const plan =
  'error' in asked ? asked : withOwnerLimits(asked, read(`${ownerDir}/${OWNER_SETTINGS_FILE}`));
const LIST = process.argv.includes('--list');
const PANEL = wantsPanel(process.argv);
if ('error' in plan && !LIST && !PANEL) {
  say(plan.error);
  process.exit(2);
}
const native = fileURLToPath(new URL('../native/mac/', import.meta.url));
const windows = 'win32' === process.platform;
// macOS runs the Swift helper; Windows runs the UI Automation script in PowerShell. Both answer in
// one shape, so the rest of this command is the same.
const launch = helperLaunch(
  process.platform,
  fileURLToPath(new URL('../native/', import.meta.url)),
);
const helper = launch?.file ?? `${native}build/reticle-ax`;
const source = `${native}reticle-ax.swift`;

const quiet = (file, args) => {
  try {
    return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return undefined;
  }
};
/** One command to the helper, with the words that start it on this operating system. */
const ask = (args) => quiet(helper, [...(launch?.prefix ?? []), ...args]);
/** The application by the name a person sees or the name of its process. Needs the helper. */
const findApp = (app) => {
  const listed = JSON.parse(ask(['apps']) ?? '{}').apps;
  if (!Array.isArray(listed)) {
    // The helper did not answer: fall back to the name of the process.
    const found = Number((quiet('pgrep', ['-x', app]) ?? '').split('\n')[0]);
    return Number.isInteger(found) && found > 0
      ? { pid: found }
      : { error: `No application named ${app} is open.` };
  }
  return pickApp(app, listed);
};
/**
 * The helper, built when it is not there, or in a checkout when its source is newer (mustBuild).
 * A helper from before an update would answer in the old way, and nothing would say so.
 * The published package holds both programs, built by `prepack` (native/mac/build-release.mjs),
 * so a person needs no Swift compiler. In a checkout they are built on first use.
 */
const hudProgram = `${native}build/reticle-hud`;
const buildOne = (program, from, stdio) => {
  if (!mustBuild(program, from)) {
    return makeRunnable(program);
  }
  mkdirSync(`${native}build`, { recursive: true });
  try {
    execFileSync('swiftc', ['-O', from, '-o', program], { stdio });
    return true;
  } catch {
    return false;
  }
};
// The control panel program: reticle-hud on macOS, built from Swift; reticle-panel on Windows and
// Linux, from the package or a checkout's `cargo build --release`. Undefined when there is none.
const panelBinary = () => {
  if ('darwin' !== process.platform) {
    return panelProgram(
      process.platform,
      process.arch,
      fileURLToPath(new URL('../native/', import.meta.url)),
    );
  }
  return buildOne(hudProgram, `${native}hud.swift`, 'ignore') ? hudProgram : undefined;
};
// The control panel alone: it shows what an agent does in any realm and joins no application.
// It reads the daemon's stream as a panel, so the pages show only the pointer while it is open.
if (PANEL) {
  const program = panelBinary();
  if (undefined === program) {
    say('No control panel program is here for this system. The page shows the run.');
    process.exit(2);
  }
  const bridge = panelPlan(process.argv.slice(2), process.env, homedir(), read);
  const panel = macHud(program, () => process.exit(0));
  // The pages give their HUD to a panel that reads the stream. A program that cannot start must
  // not read it: then there would be no panel and no page HUD.
  if (!(await panel.started)) {
    say(panelMissingMessage(process.platform));
    process.exit(2);
  }
  const stop = followHookStream(bridge.url, bridge.token, (payload) => panel.event?.(payload));
  // No session is here: every control goes to the daemon, which gives it to the session it is for.
  panel.onControl?.((control, target) => {
    void sendPanelControl(bridge.url, bridge.token, control, target);
  });
  say(`The control panel follows ${bridge.url}. Press Ctrl-C to close it.`);
  process.on('SIGINT', () => {
    stop();
    process.exit(0);
  });
  await new Promise(() => undefined);
}
// Only macOS builds: the helper of Windows and of Linux is a script.
const buildHelper = (stdio) => 'darwin' !== process.platform || buildOne(helper, source, stdio);
const answers = (url) =>
  new Promise((resolve) => {
    const { hostname, port } = new URL(url);
    const socket = connect({ host: hostname, port: Number(port) });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });

if (LIST) {
  // For an agent: the names it can give to --app. Names only.
  if (launch === undefined || !buildHelper('ignore')) {
    say('reticle-computer runs on macOS, Windows and Linux (X, with python3-gi and xdotool).');
    process.exit(2);
  }
  const listed = JSON.parse(ask(['apps']) ?? '{}').apps ?? [];
  process.stdout.write(
    `${JSON.stringify({ apps: listed.filter((app) => true === app.regular).map(({ name, process: program }) => ({ name, process: program })) })}\n`,
  );
  process.exit(0);
}

if (process.argv.includes('--doctor')) {
  const darwin = 'darwin' === process.platform;
  const compiler = darwin && buildHelper('ignore');
  const picked = darwin && compiler ? findApp(plan.app) : { error: undefined };
  const appPid = picked.pid;
  let trusted;
  let screenLocked;
  let windows;
  let windowsNotOnScreen;
  if (compiler) {
    // Any process will do to learn if the permission is there. The application's own, when open.
    const read = JSON.parse(ask(['tree', String(appPid ?? process.pid)]) ?? '{}');
    trusted = 'not-trusted' !== read.error;
    screenLocked = 'screen-locked' === read.error;
    if (appPid !== undefined && read.tree !== undefined) {
      windows = read.tree.children.filter((child) => 'AXWindow' === child.role).length;
      windowsNotOnScreen = read.windowsNotOnScreen;
    }
  }
  const report = doctorReport({
    platform: process.platform,
    compiler,
    trusted,
    screenLocked,
    app: plan.app,
    appOpen: appPid !== undefined,
    appHint: picked.error,
    windows,
    windowsNotOnScreen,
    bridge: await answers(plan.url),
    token: plan.token !== undefined,
  });
  for (const line of report.lines) say(line);
  say(report.ready ? `\nReady. Run it again with no --doctor to join ${plan.app}.` : '');
  process.exit(report.ready ? 0 : 1);
}

if (launch === undefined) {
  say('reticle-computer runs on macOS, Windows and Linux (X, with python3-gi and xdotool).');
  process.exit(2);
}

if (!buildHelper('inherit')) {
  say('The helper could not be built. Run with --doctor to see why.');
  process.exit(1);
}
let picked = findApp(plan.app);
if (picked.pid === undefined && plan.open && windows) {
  say(`--open starts an application on macOS only for now. Start ${plan.app}, and run this again.`);
  process.exit(1);
}
if (picked.pid === undefined && plan.open) {
  // -g leaves the application that is in front where it is. `open` takes the name as an argument
  // of its own, so a name with a space or a dash is a name and nothing else.
  if (quiet('open', ['-g', '-a', plan.app]) === undefined) {
    say(`macOS found no application named ${plan.app} to start.`);
    process.exit(1);
  }
  const until = Date.now() + 15_000;
  while (Date.now() < until && picked.pid === undefined) {
    await new Promise((done) => setTimeout(done, 300));
    picked = findApp(plan.app);
  }
}
if (picked.pid === undefined) {
  const how = plan.open ? '' : ' To start it and join it, add --open.';
  say(`${picked.error}${how} Run with --doctor to check the rest.`);
  process.exit(1);
}
const pid = picked.pid;

const warning = electronWarning(
  quiet('ps', ['-o', 'comm=', '-p', String(pid)]) ?? '',
  plan,
  existsSync,
);
if (warning !== undefined) {
  say(warning);
}
// The daemon ends when it is idle, and the next tool call starts it again. An agent that runs
// this command first found no daemon and gave up. So the command waits for the bridge for a time.
const WAIT_FOR_BRIDGE_MS = 30_000;
if (!(await answers(plan.url))) {
  say(`Waiting for the Reticle daemon at ${plan.url}. Call a Reticle tool, or run: reticle serve`);
  const until = Date.now() + WAIT_FOR_BRIDGE_MS;
  while (Date.now() < until && !(await answers(plan.url))) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
// The pointer and the window of the realm. Not having them is no reason to stop.
const hudBinary = plan.hud ? panelBinary() : undefined;
const hud =
  undefined !== hudBinary
    ? macHud(hudBinary, () => {
        // Stop in the window: leave the application, as Ctrl-C does. It ends this task only, and
        // the next open of this application asks the person once more on the screen.
        const askAgainPath = `${ownerDir}/${ASK_AGAIN_FILE}`;
        try {
          mkdirSync(ownerDir, { recursive: true });
          writeFileSync(askAgainPath, withAskAgain(plan.app, read(askAgainPath)));
        } catch {
          // The mark is a courtesy: the task still ends.
        }
        say(STOPPED_THIS_TASK);
        leave();
      })
    : undefined;
let leave = () => process.exit(0);
const program = quiet('ps', ['-o', 'comm=', '-p', String(pid)]) ?? '';
const electron = isElectron(program, existsSync);
// A native application can build part of its tree only for a screen reader (the sheet of
// Numbers). The driver tries that switch at its first read that shows a window, and keeps it only
// when it fills a container that was empty.
const screenReader = plan.electronSwitch && !electron && !windows;
let driver = new MacDriver({
  helper,
  app: plan.app,
  pid,
  screenReaderSwitch: screenReader,
  ...(launch === undefined || 0 === launch.prefix.length
    ? {}
    : { run: servingHelper(launch.prefix) }),
});
// A pin: the session reads and acts on the task's window alone. With no such window in the wait,
// the join fails. It never takes the front window in its place: that can be a tab of the person.
let pinned;
// A browser gives the address of its page only with its accessibility switch on, so a pin sets the
// switch before it looks, and sets it back when no window is found.
const switchedEarly = plan.window !== undefined && plan.electronSwitch && electron;
if (switchedEarly) {
  ask(['web-tree', String(pid), 'on']);
}
if (plan.window !== undefined) {
  const found = await findWindow(driver, plan.window, {
    waitMs: PIN_WAIT_MS,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    now: () => Date.now(),
  });
  if ('error' in found) {
    if (switchedEarly) {
      ask(['web-tree', String(pid), 'off']);
    }
    say(found.error);
    process.exit(1);
  }
  pinned = found;
  driver = new PinnedDriver(driver, found, { now: () => Date.now() });
}
// A pinned session has an id of its own: one browser can hold the windows of two tasks.
const sessionId =
  `cu-${plan.app}-${String(pid)}${pinned === undefined ? '' : `-w${String(pinned.windowId)}`}`.replace(
    /[^\w.-]/g,
    '-',
  );
const peer = connectPeer({
  url: plan.url,
  ...(plan.token === undefined ? {} : { token: plan.token }),
  sessionId,
  projectId: plan.projectId ?? `cu-${plan.app}`.replace(/[^\w.-]/g, '-'),
  driver,
  ...(warning === undefined ? {} : { noEffectNote: warning }),
  foreground: plan.foreground,
  ...(hud === undefined ? {} : { hud }),
  ...(0 === plan.watch.length ? {} : { workspace: nodeWorkspace(plan.watch, { exclude: [] }) }),
  now: () => Date.now(),
  // A newer helper took this session's id: this one has nothing left to do.
  onEnded: (why) => {
    say(`${plan.app} (${String(pid)}): ${why}. This helper stops.`);
    leave();
  },
});

try {
  await peer.ready;
} catch (error) {
  if (switchedEarly) {
    ask(['web-tree', String(pid), 'off']);
  }
  say(`Could not reach the bridge at ${plan.url}: ${String(error)}. Start it with: reticle serve`);
  process.exit(1);
}
// One panel for every realm: the daemon's hook stream brings the steps an agent takes in a browser
// or a terminal to this screen's panel too. An older daemon has no stream: the panel shows this realm.
if (hud?.event !== undefined && (await hud.started)) {
  followHookStream(plan.url, plan.token, (payload) => hud.event(payload));
  // A control for another session's run (a note, a pause, an answer) goes to the daemon.
  hud.onControl?.((control, target) => {
    if (target !== undefined) {
      void sendPanelControl(plan.url, plan.token, control, target);
    }
  });
}
// Only after the bridge answered: a command that ends before this leaves the application as it was.
const switched = plan.electronSwitch && electron;
if (switched && !switchedEarly) {
  ask(['web-tree', String(pid), 'on']);
}
say(`${plan.app} (${String(pid)}) is joined to ${plan.url}.`);
// What can be read now. An application that was started behind a full-screen Space has its
// window on another Space, and the answer must say so before the first look gives nothing.
let seen;
try {
  const first = JSON.parse(ask(['tree', String(pid)]) ?? '{}');
  const windows = (first.tree?.children ?? []).filter((c) => 'AXWindow' === c.role).length;
  seen = { windows, windowsNotOnScreen: first.windowsNotOnScreen ?? 0 };
} catch {
  seen = undefined;
}
const joined = joinedAnswer(
  plan,
  sessionId,
  pid,
  seen,
  pinned === undefined ? undefined : { windowId: pinned.windowId, title: pinned.title },
);
if (false === joined.readable) {
  say(joined.why);
}
say(
  joined.needsSessionId
    ? `Give this on each tool call: sessionId "${sessionId}". Stop with Ctrl-C.`
    : 'The session is in the project you named. When a browser tab of that project is connected too, give the sessionId on each call. Stop with Ctrl-C.',
);
// One line for an agent that started this command: what was joined, and what to call next.
process.stdout.write(`${JSON.stringify(joined)}\n`);
if (plan.token === undefined) {
  say(
    'No pairing token was found. The session is joined, but a file or a setting that changes with nothing else is then not proof: the bridge cannot tell this command from a page. Start the daemon with `reticle serve`, which writes the token.',
  );
}
const stop = () => {
  hud?.close();
  // Off also when the driver only tried the screen reader switch: off is nothing for a switch
  // that was never on.
  if (switched || screenReader) {
    ask(['web-tree', String(pid), 'off']);
  }
  peer.close();
  process.exit(0);
};
leave = stop;
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
// The terminal was closed.
process.on('SIGHUP', stop);
// This timer holds the process open (the heartbeat timer does not), and it ends the helper when
// the application quits: the session names that process, so the helper of a quit application
// only stayed, and joined the next daemon under the same id.
setInterval(() => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ('ESRCH' === error?.code) {
      say(`${plan.app} (${String(pid)}) quit. This helper stops.`);
      stop();
    }
  }
}, 5_000);
