import { describe, expect, it } from 'vitest';

import {
  attachPlan,
  panelPlan,
  wantsPanel,
  inCoworkVm,
  electronWarning,
  isElectron,
  joinedAnswer,
  pickApp,
  withOwnerLimits,
} from './attach.js';

const files: Record<string, string> = {
  '/home/.reticle/pairing-token': 'tok-file\n',
  '/code/notes/.reticle.json': '{ "framework": "appkit", "projectId": "notes-1a2b" }',
  '/code/empty/.reticle.json': '{}',
};
/**
 * The fakes are keyed by POSIX paths, and the code joins paths with the separator of the machine:
 * on Windows every lookup missed, and the tests failed in the Windows job.
 */
const posix = (path: string): string => path.replaceAll('\\', '/');
const read = (path: string): string | undefined => files[posix(path)];

describe('attachPlan', () => {
  // Reticle Desktop opened a task in the person's browser and joined the browser: the realm acted
  // on the front window, a chat tab of the person. The open now names the task's window.
  it('reads the window to pin: the page of the task and the title', () => {
    expect(
      attachPlan(
        ['--app', 'Dia', '--window-url', 'http://localhost:3000/t', '--window-title', 'Task'],
        {},
        '/home',
        read,
      ),
    ).toMatchObject({ window: { url: 'http://localhost:3000/t', title: 'Task' } });
    expect(attachPlan(['--app', 'Dia'], {}, '/home', read)).not.toHaveProperty('window');
  });

  it('reads the application, the port and the folders, and finds the token of the bridge', () => {
    const plan = attachPlan(
      ['--app', 'Notes', '--port', '14400', '--watch', '/out'],
      {},
      '/home',
      read,
    );
    expect(plan).toEqual({
      app: 'Notes',
      url: 'ws://localhost:14400/reticle',
      token: 'tok-file',
      watch: ['/out'],
      electronSwitch: true,
      foreground: true,
      hud: true,
      open: false,
    });
  });

  it('starts an application that is not open only when the caller says --open', () => {
    expect(attachPlan(['--app', 'Notes'], {}, '/home', read)).toMatchObject({ open: false });
    expect(attachPlan(['--app', 'Notes', '--open'], {}, '/home', read)).toMatchObject({
      open: true,
    });
  });

  it('takes the token and the port from the environment first', () => {
    const env = { RETICLE_TOKEN: 'tok-env', RETICLE_PORT: '4411' };
    const plan = attachPlan(['--app', 'Notes'], env, '/home', read);
    expect(plan).toMatchObject({ url: 'ws://localhost:4411/reticle', token: 'tok-env', watch: [] });
  });

  // A machine of its own for the agent (a container or a virtual machine) runs this command, and
  // the daemon runs on the person's machine. The command dialled only localhost.
  it('dials the daemon on another host, from --host or the environment', () => {
    expect(
      attachPlan(['--app', 'Notes', '--host', 'host.docker.internal'], {}, '/home', read),
    ).toMatchObject({ url: 'ws://host.docker.internal:4400/reticle' });
    expect(
      attachPlan(['--app', 'Notes'], { RETICLE_HOST: '192.168.64.1' }, '/home', read),
    ).toMatchObject({ url: 'ws://192.168.64.1:4400/reticle' });
  });

  it('says what is missing when no application is named', () => {
    expect(attachPlan([], {}, '/home', read)).toEqual({
      error: 'Name the application: --app <name>. To see the names that are open: --list.',
    });
  });

  it('ties the application to the project of a folder, and says so when the folder has none', () => {
    const tied = attachPlan(['--app', 'Notes', '--project', '/code/notes'], {}, '/home', read);
    expect(tied).toMatchObject({ projectId: 'notes-1a2b' });

    // No folder named: no project. The caller is told what that means, not given a made-up id.
    expect(attachPlan(['--app', 'Notes'], {}, '/home', read)).not.toHaveProperty('projectId');

    for (const folder of ['/code/empty', '/code/nowhere']) {
      const refused = attachPlan(['--app', 'Notes', '--project', folder], {}, '/home', read);
      expect(refused).toHaveProperty('error');
      expect(JSON.stringify(refused)).toContain('reticle init');
    }
  });

  /**
   * An Electron application gave its elements, answered "done" to a press, and did nothing.
   * The person must hear that before the first press, not find it from actions with no effect.
   */
  it('warns for an Electron application that is joined with its switch off', () => {
    const program = '/Applications/Notes.app/Contents/MacOS/Notes';
    const electron = (path: string) =>
      '/Applications/Notes.app/Contents/Frameworks/Electron Framework.framework' === posix(path);
    const off = { app: 'Notes', electronSwitch: false };
    expect(electronWarning(program, off, electron)).toMatch(/--no-electron-switch/);
    expect(electronWarning(program, { ...off, electronSwitch: true }, electron)).toBeUndefined();
    expect(electronWarning(program, off, () => false)).toBeUndefined();
    expect(electronWarning('/usr/bin/tool', off, electron)).toBeUndefined();
  });

  // Chrome has no Electron in it, so the join set no switch, and a press on a page of Chrome was
  // answered with "done" and never reached the page.
  it('takes a Chromium browser for an application that needs the switch', () => {
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const frameworks = (path: string) =>
      '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework' ===
      posix(path);
    expect(isElectron(chrome, frameworks)).toBe(true);
    // As `ps -o comm=` gives it, with its newline. The join read it so, and Chrome got no switch.
    expect(isElectron(`${chrome}\n`, frameworks)).toBe(true);
    expect(isElectron('/Applications/Notes.app/Contents/MacOS/Notes', frameworks)).toBe(false);
  });

  // Dia and Arc carry Chromium in a framework of their own, and Spotify in the embedded one.
  it('knows the other ways an application carries Chromium', () => {
    const has = (mark: string) => (path: string) =>
      posix(path).endsWith(`/Contents/Frameworks/${mark}`);
    const dia = '/Applications/Dia.app/Contents/MacOS/Dia';
    expect(isElectron(dia, has('ArcCore.framework'))).toBe(true);
    const spotify = '/Applications/Spotify.app/Contents/MacOS/Spotify';
    expect(isElectron(spotify, has('Chromium Embedded Framework.framework'))).toBe(true);
    expect(isElectron(dia, has('Sparkle.framework'))).toBe(false);
  });

  it('shows the pointer and the window of the realm unless the person says not to', () => {
    const read = () => undefined;
    expect(attachPlan(['--app', 'Notes'], {}, '/home', read)).toMatchObject({ hud: true });
    expect(attachPlan(['--app', 'Notes', '--no-hud'], {}, '/home', read)).toMatchObject({
      hud: false,
    });
  });

  it('lets a person keep the pointer: no foreground with --background-only', () => {
    const read = () => undefined;
    expect(attachPlan(['--app', 'Notes'], {}, '/home', read)).toMatchObject({ foreground: true });
    expect(attachPlan(['--app', 'Notes', '--background-only'], {}, '/home', read)).toMatchObject({
      foreground: false,
    });
  });

  // An agent that joins an Electron application must not have to know about the switch.
  it('sets the switch for Electron unless the person says not to', () => {
    const read = () => undefined;
    const on = attachPlan(['--app', 'Notes'], {}, '/home', read);
    const off = attachPlan(['--app', 'Notes', '--no-electron-switch'], {}, '/home', read);
    expect(on).toMatchObject({ electronSwitch: true });
    expect(off).toMatchObject({ electronSwitch: false });
  });

  /**
   * The command took the project of the folder it ran in, to spare an agent the sessionId. A
   * browser tab of that project then shared its scope with the application, and a call for the
   * page could go to the application. A desktop application is in a project only when the
   * person names the folder.
   */
  it('is in no project unless a folder is named', () => {
    const read = (path: string) =>
      '/work/app/.reticle.json' === posix(path) ? '{"projectId":"app-1"}' : undefined;
    expect(attachPlan(['--app', 'Notes'], {}, '/home', read)).not.toHaveProperty('projectId');
    expect(
      attachPlan(['--app', 'Notes', '--project', '/work/app'], {}, '/home', read),
    ).toMatchObject({ projectId: 'app-1' });
  });

  it('says what to call next, and gives the sessionId only when a call needs it', () => {
    const inProject = joinedAnswer(
      { app: 'Notes', projectId: 'app-1', foreground: true },
      'cu-Notes-7',
      7,
    );
    expect(inProject).toMatchObject({
      joined: true,
      sessionId: 'cu-Notes-7',
      needsSessionId: false,
    });
    expect(JSON.stringify(inProject['next'])).not.toContain('sessionId:');
    const alone = joinedAnswer({ app: 'Notes', foreground: true }, 'cu-Notes-7', 7);
    expect(alone['needsSessionId']).toBe(true);
    expect(JSON.stringify(alone['next'])).toContain('sessionId: \\"cu-Notes-7\\"');
  });

  // The computer reads the window of a browser: tabs, the address bar, a dialog of the browser.
  // The page inside has its network, state and source, and only the browser realm reads them. An
  // agent that joined Chrome as an application did not know that the page can be joined too.
  it('tells an agent that joined a browser how to join its page', () => {
    const chrome = JSON.stringify(
      joinedAnswer({ app: 'Google Chrome', foreground: true }, 'cu-Chrome-7', 7)['next'],
    );
    expect(chrome).toContain('reticle_attach_tab');
    const notes = JSON.stringify(
      joinedAnswer({ app: 'Notes', foreground: true }, 'cu-Notes-7', 7)['next'],
    );
    expect(notes).not.toContain('reticle_attach_tab');
  });

  // The Harness tells its model not to send, pay or delete unless asked. An agent that drives the
  // realm itself reads this answer and nothing else, and it got no such rule.
  it('tells the agent not to send, pay or delete unless the person asked for it', () => {
    const next = JSON.stringify(joinedAnswer({ app: 'Mail', foreground: true }, 'cu-Mail-7', 7));
    expect(next).toContain('sends, pays, buys, posts or deletes');
  });

  // An application that was started behind a full-screen Space has its window on another Space.
  // The join said "joined", and the first look gave a tree with nothing to act on.
  it('says that the window cannot be read when it is on another Space, and what brings it', () => {
    const away = joinedAnswer({ app: 'Notes', foreground: true }, 'cu-Notes-7', 7, {
      windows: 0,
      windowsNotOnScreen: 1,
    });
    expect(away['readable']).toBe(false);
    expect(String(away['why'])).toContain('another Space');
    // Stage Manager hides the windows of the other sets in the same way. It was on, on the machine
    // where Granola read as an application with no window, and the answer named only Spaces.
    expect(String(away['why'])).toContain('Stage Manager');
    expect(String(away['why'])).toContain('foreground: true');
    const kept = joinedAnswer({ app: 'Notes', foreground: false }, 'cu-Notes-7', 7, {
      windows: 0,
      windowsNotOnScreen: 1,
    });
    expect(String(kept['why'])).not.toContain('foreground: true');
    const here = joinedAnswer({ app: 'Notes', foreground: true }, 'cu-Notes-7', 7, {
      windows: 1,
      windowsNotOnScreen: 1,
    });
    expect(here).not.toHaveProperty('readable');
  });
});

/**
 * The command found an application by the name of its process only. "Visual Studio Code" runs as
 * "Code", so the name a person sees found nothing, and the refusal did not say what was open.
 */
describe('pickApp', () => {
  const running = [
    { name: 'Visual Studio Code', process: 'Code', pid: 11 },
    { name: 'Notes', process: 'Notes', pid: 12 },
    { name: 'Notes Helper', process: 'NotesHelper', pid: 13 },
  ];

  it('finds an application by the name a person sees, and by the name of its process', () => {
    expect(pickApp('Visual Studio Code', running)).toEqual({ pid: 11 });
    expect(pickApp('Code', running)).toEqual({ pid: 11 });
    expect(pickApp('notes', running)).toEqual({ pid: 12 });
  });

  // Two with one name: the command joined the first in the list, which was one that was ending.
  it('takes the one that was started last, of several with the same name', () => {
    const two = [
      { name: 'Notes', process: 'Notes', pid: 20, launched: 100 },
      { name: 'Notes', process: 'Notes', pid: 21, launched: 200 },
    ];
    expect(pickApp('Notes', two)).toEqual({ pid: 21 });
  });

  it('names what is near, when the name fits nothing exactly', () => {
    expect(pickApp('Studio', running)).toEqual({
      error: 'No application named Studio is open. Did you mean: Visual Studio Code?',
    });
  });

  // The list began with the Dock and the wallpaper, and the twelve names had no real application.
  it('names the applications with a window in the Dock before the helpers of the system', () => {
    const mixed = [
      { name: 'Dock', process: 'Dock', pid: 1, regular: false },
      { name: 'Notes', process: 'Notes', pid: 2, regular: true },
    ];
    expect(pickApp('Mail', mixed)).toEqual({
      error: 'No application named Mail is open. These are open: Notes, Dock.',
    });
  });

  it('names what is open, when nothing is near', () => {
    expect(pickApp('Mail', running)).toEqual({
      error:
        'No application named Mail is open. These are open: Visual Studio Code, Notes, Notes Helper.',
    });
  });
});

/**
 * An agent starts the command, so an agent picks its flags: it could leave out the window of the
 * realm, or allow itself the real pointer. The limits of the person are in a file of their own, and
 * a flag does not lift them.
 */
describe('withOwnerLimits', () => {
  const plan = (argv: string[]) => {
    const made = attachPlan(['--app', 'Notes', ...argv], {}, '/home', () => undefined);
    if ('error' in made) {
      throw new Error(made.error);
    }
    return made;
  };

  it('forbids the real pointer when the person said so, whatever the flags', () => {
    expect(withOwnerLimits(plan([]), '{"backgroundOnly":true}')).toMatchObject({
      foreground: false,
    });
    expect(withOwnerLimits(plan([]), undefined)).toMatchObject({
      foreground: true,
    });
  });

  it('keeps the window of the realm on the screen when the person said so', () => {
    expect(withOwnerLimits(plan(['--no-hud']), '{"hud":true}')).toMatchObject({
      hud: true,
    });
    expect(withOwnerLimits(plan(['--no-hud']), '{}')).toMatchObject({
      hud: false,
    });
  });

  it('reads a broken file as no limits, and does not stop the command', () => {
    expect(withOwnerLimits(plan([]), '{not json')).toMatchObject({
      foreground: true,
    });
  });
});

// Claude Cowork runs the agent's shell in a Linux virtual machine, in a folder under /sessions/.
// A reticle-computer started there saw no Mac application and could not reach the daemon on the
// Mac, and the agent read a Linux error and gave up. It must say to open the app through the MCP.
describe('inCoworkVm', () => {
  it('is true on Linux in a Cowork session folder', () => {
    expect(inCoworkVm('linux', '/sessions/rcw-01abc/mnt/app', '/sessions/rcw-01abc')).toBe(true);
    expect(inCoworkVm('linux', '/tmp', '/sessions/rcw-01abc')).toBe(true);
  });

  it('is false on a Mac, and on any other Linux machine', () => {
    expect(inCoworkVm('darwin', '/sessions/rcw-01abc', '/Users/me')).toBe(false);
    expect(inCoworkVm('linux', '/home/me/app', '/home/me')).toBe(false);
  });
});

describe('panelPlan: the control panel alone (`reticle-computer --panel`)', () => {
  it('needs no application: only the bridge and its token', () => {
    expect(panelPlan(['--panel', '--port', '14400'], {}, '/home', read)).toEqual({
      url: 'ws://localhost:14400/reticle',
      token: 'tok-file',
    });
  });

  it('is asked for with --panel only', () => {
    expect(wantsPanel(['--panel'])).toBe(true);
    expect(wantsPanel(['--app', 'Notes'])).toBe(false);
  });
});

describe('joinedAnswer with a pin', () => {
  it('names the pinned window, and says that the session acts on it alone', () => {
    const answer = joinedAnswer({ app: 'Dia', foreground: true }, 'cu-Dia-5-w42', 5, undefined, {
      windowId: 42,
      title: 'Task 7',
    });
    expect(answer['window']).toEqual({ windowId: 42, title: 'Task 7' });
    expect(String(answer['next'])).toContain('only the window "Task 7"');
  });
});
