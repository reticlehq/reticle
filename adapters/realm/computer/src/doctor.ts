/**
 * What must be true before `reticle-computer` can join an application, and the exact thing
 * to do for each one that is not. Pure: the command gathers the facts, and a test gives its own.
 *
 * The first run is where a person gives up. Each line here is one check, and a line that is not
 * `ok` says what to do, not only what is wrong.
 */
export interface DoctorFacts {
  platform: string;
  /** The Swift compiler is there to build the helper. */
  compiler: boolean;
  /** The screen is locked. No window can be read then. */
  screenLocked?: boolean | undefined;
  /** The terminal has Accessibility permission. Absent: it was not asked. */
  trusted?: boolean | undefined;
  app: string;
  appOpen: boolean;
  /** What to say when the application is not open: the names near it, or what is open. */
  appHint?: string | undefined;
  /** Windows of the application on this screen. Absent: they were not read. */
  windows?: number | undefined;
  windowsNotOnScreen?: number | undefined;
  /** The bridge of the daemon answers. */
  bridge: boolean;
  /** A pairing token for the bridge was found. */
  token: boolean;
}

export interface DoctorReport {
  ready: boolean;
  lines: string[];
}

const OK = 'ok   ';
const FIX = 'FIX  ';

export function doctorReport(facts: DoctorFacts): DoctorReport {
  const lines: string[] = [];
  const stop = (line: string): DoctorReport => ({
    ready: false,
    lines: [...lines, `${FIX}${line}`],
  });

  if ('darwin' !== facts.platform) {
    return stop(
      `These checks are for macOS. On ${facts.platform} the realm reads applications through the system's own accessibility (UI Automation on Windows, AT-SPI on Linux): run reticle-computer --list to see the applications it can join.${'linux' === facts.platform ? ' The control panel needs WebKitGTK 4.1 (libwebkit2gtk-4.1-0 on Debian and Ubuntu).' : ''}`,
    );
  }
  lines.push(`${OK}macOS`);
  if (!facts.compiler) {
    return stop(
      'The helper is built on this machine and needs the Swift compiler. Run: xcode-select --install',
    );
  }
  lines.push(`${OK}the Swift compiler is here`);
  if (false === facts.trusted) {
    return stop(
      'The terminal has no Accessibility permission. Open System Settings, Privacy & Security, Accessibility, and switch on the terminal you use. Then start the terminal again.',
    );
  }
  lines.push(`${OK}Accessibility permission`);
  if (true === facts.screenLocked) {
    return stop(
      'The screen is locked. macOS gives no window of an application while the screen is locked. Unlock the screen, and run this again.',
    );
  }
  if (!facts.appOpen) {
    return stop(
      facts.appHint ??
        `No application named ${facts.app} is open. Open ${facts.app}, or give its exact name with --app.`,
    );
  }
  if (0 === (facts.windows ?? 0)) {
    const elsewhere = facts.windowsNotOnScreen ?? 0;
    return stop(
      elsewhere > 0
        ? `${facts.app} has ${String(elsewhere)} window(s) on another Space, in another set of Stage Manager, or made small. Only the windows on the screen can be read. Bring ${facts.app} to the front.`
        : `${facts.app} has no window. Open a window in it.`,
    );
  }
  lines.push(`${OK}${facts.app} is open, with ${String(facts.windows)} window(s) on this screen`);
  if (!facts.bridge) {
    return stop(
      facts.token
        ? 'The Reticle daemon does not answer. Start it with: reticle serve'
        : 'The Reticle daemon does not answer, and no pairing token was found. Start it with: reticle serve',
    );
  }
  lines.push(`${OK}the Reticle daemon answers`);
  return { ready: true, lines };
}

/**
 * What to switch on when macOS refuses a permission to the helper.
 *
 * macOS asks the permission for the program that is responsible for the helper: the terminal for
 * a command typed in a terminal, an editor for its own terminal, and `node` under Claude Cowork,
 * which starts the MCP server through a helper that gives up its claim. The message said "the
 * terminal", and a person in Cowork had no terminal to switch on, so every read failed.
 *
 * A program inside an app bundle goes by the name of the app. Any other program goes by its file
 * name and its path, because `node` alone does not say which of several copies to switch on.
 */
export function missingPermission(permission: string, responsible: string | undefined): string {
  const where = `System Settings, Privacy & Security, ${permission}`;
  if (responsible === undefined || '' === responsible) {
    return `reticle-ax has no ${permission} permission. Open ${where}, and switch on the program that started Reticle (the terminal, the editor or node).`;
  }
  const bundle = /([^/]+)\.app\//.exec(responsible);
  const which = bundle?.[1] ?? `${responsible.split('/').pop() ?? responsible} (${responsible})`;
  return `reticle-ax has no ${permission} permission. macOS asks it for ${which}, the program that started Reticle. Open ${where}, and switch on ${which}. If it is not in the list, add it with +. Then try again.`;
}
