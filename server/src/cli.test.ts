import { describe, expect, it } from 'vitest';
import { parseCliArgs } from './command/cli.js';
import { summarizeStatus } from './command/cli/launch/cli-launch.js';

const PORT = 7333;
const URL = 'http://localhost:3000';

describe('summarizeStatus', () => {
  it('reduces the /status payload to a compact per-session health view', () => {
    const out = summarizeStatus({
      running: true,
      sessionCount: 2,
      sessions: [
        {
          sessionId: 'a',
          url: 'http://localhost:5173/app',
          projectId: 'web-app',
          throttled: false,
          pendingMarks: 2,
        },
        { sessionId: 'b', url: 'http://localhost:5173/x', throttled: true, stale: true },
      ],
    });
    expect(out.sessionCount).toBe(2);
    expect(out.sessions).toEqual([
      {
        sessionId: 'a',
        url: 'http://localhost:5173/app',
        projectId: 'web-app',
        throttled: false,
        hidden: false,
        stale: false,
        pendingMarks: 2,
      },
      {
        sessionId: 'b',
        url: 'http://localhost:5173/x',
        throttled: true,
        hidden: false,
        stale: true,
        pendingMarks: 0,
      },
    ]);
  });

  it('degrades a missing/partial body to running with zero sessions (never throws)', () => {
    expect(summarizeStatus(undefined)).toEqual({ sessionCount: 0, sessions: [] });
    expect(summarizeStatus({ running: true })).toEqual({ sessionCount: 0, sessions: [] });
    expect(summarizeStatus({ sessions: 'nope' })).toEqual({ sessionCount: 0, sessions: [] });
  });

  it('drops malformed session entries but keeps the well-formed ones', () => {
    const out = summarizeStatus({
      sessions: [null, 42, { url: 'no id' }, { sessionId: 'ok', url: 'u' }],
    });
    expect(out.sessions).toHaveLength(1);
    expect(out.sessions[0]?.sessionId).toBe('ok');
    expect(out.sessionCount).toBe(1);
  });
});

/**
 * The parsed shape of `init` with nothing passed.
 *
 * Spelled out rather than loosened: these assertions exist so a field added to the init arm cannot
 * appear without somebody noticing, and they have caught exactly that twice.
 */
const INIT_DEFAULTS = {
  kind: 'init' as const,
  port: undefined,
  mcp: true,
  dryRun: false,
  install: true,
  app: undefined,
  env: [] as string[],
  filesOnly: false,
  captureBodies: false,
  hooks: false,
  promptCapture: true,
  json: false,
  open: true,
  firstRun: true,
  relaunch: false,
  agents: true,
  url: undefined,
  timeoutSeconds: undefined,
  licenseKey: undefined,
  newId: false,
};

describe('parseCliArgs', () => {
  it('no args defaults to serve on the default port', () => {
    expect(parseCliArgs([], PORT)).toEqual({
      kind: 'serve',
      port: PORT,
      headless: false,
      http: false,
    });
  });

  // The agent half of the feedback channel: usable when `reticle_feedback` does not exist yet, which
  // is exactly the window in which installation and wiring go wrong.
  it('parses `feedback --agent --kind` without eating the kind value as message text', () => {
    expect(
      parseCliArgs(['feedback', '--agent', '--kind', 'gap', 'init', 'never', 'wired', 'it'], PORT),
    ).toEqual({
      kind: 'feedback',
      text: 'init never wired it',
      feedbackKind: 'gap',
      bug: false,
      agent: true,
    });
  });

  it('rejects a `--kind` that is not a real feedback kind', () => {
    const parsed = parseCliArgs(['feedback', '--kind', 'annoyance', 'x'], PORT);
    expect(parsed.kind).toBe('error');
  });

  it('keeps the plain human form working, source and all', () => {
    expect(parseCliArgs(['feedback', '--rating', '4', 'good', 'stuff'], PORT)).toEqual({
      kind: 'feedback',
      text: 'good stuff',
      rating: 4,
      bug: false,
      agent: false,
    });
  });

  it('takes a reply address with `--contact`, and keeps it out of the message', () => {
    expect(
      parseCliArgs(['feedback', '--contact', 'ada@example.com', 'great', 'tool'], PORT),
    ).toEqual({
      kind: 'feedback',
      text: 'great tool',
      contact: 'ada@example.com',
      bug: false,
      agent: false,
    });
  });

  it('refuses a `--contact` that is not one plain address, and says why', () => {
    const parsed = parseCliArgs(['feedback', '--contact', 'not-an-address', 'x'], PORT);
    expect(parsed).toMatchObject({ kind: 'error' });
    expect(JSON.stringify(parsed)).toContain('--contact');
  });

  it('parses `affected <file...>` into the changed-file list', () => {
    expect(parseCliArgs(['affected', 'src/a.ts', 'src/b.tsx'], PORT)).toEqual({
      kind: 'affected',
      files: ['src/a.ts', 'src/b.tsx'],
    });
  });

  /**
   * The rule `reticle init` writes into CLAUDE.md tells the agent to run `reticle gate` — bare, no
   * arguments — and the parser answered with a usage error. An instruction an agent cannot follow is
   * worse than none: it spends a turn on it and learns the tool is broken.
   *
   * Bare means "what I just changed", which is the working tree against HEAD — the same question the
   * agent is asking when it reaches for the command at all.
   */
  it('bare `gate` and `affected` mean the working tree, not a usage error', () => {
    expect(parseCliArgs(['gate'], PORT)).toEqual({ kind: 'gate', files: [], since: 'HEAD' });
    expect(parseCliArgs(['affected'], PORT)).toEqual({
      kind: 'affected',
      files: [],
      since: 'HEAD',
    });
  });

  it('parses `gate <file...>` into the changed-file list', () => {
    expect(parseCliArgs(['gate', 'src/a.ts'], PORT)).toEqual({ kind: 'gate', files: ['src/a.ts'] });
  });

  it('parses `--since <ref>` on affected/gate (with or without explicit files)', () => {
    expect(parseCliArgs(['gate', '--since', 'main'], PORT)).toEqual({
      kind: 'gate',
      files: [],
      since: 'main',
    });
    expect(parseCliArgs(['affected', '--since', 'HEAD~1', 'src/a.ts'], PORT)).toEqual({
      kind: 'affected',
      files: ['src/a.ts'],
      since: 'HEAD~1',
    });
  });

  it('parses the lifecycle commands moved to the CLI', () => {
    expect(parseCliArgs(['update'], PORT)).toEqual({ kind: 'update' });
    expect(parseCliArgs(['rollback'], PORT)).toEqual({ kind: 'rollback' });
  });

  it('serve with no flags uses the default port', () => {
    expect(parseCliArgs(['serve'], PORT)).toEqual({
      kind: 'serve',
      port: PORT,
      headless: false,
      http: false,
    });
  });

  it('serve --port overrides the port', () => {
    expect(parseCliArgs(['serve', '--port', '5000'], PORT)).toEqual({
      kind: 'serve',
      port: 5000,
      headless: false,
      http: false,
    });
  });

  it('serve --drive sets driveUrl', () => {
    expect(parseCliArgs(['serve', '--drive', URL], PORT)).toEqual({
      kind: 'serve',
      port: PORT,
      driveUrl: URL,
      headless: false,
      http: false,
    });
  });

  it('serve --drive --headed sets headless false', () => {
    expect(parseCliArgs(['serve', '--drive', URL, '--headed'], PORT)).toEqual({
      kind: 'serve',
      port: PORT,
      driveUrl: URL,
      headless: false,
      http: false,
    });
  });

  it('verify <url> defaults to headless, no timeout', () => {
    expect(parseCliArgs(['verify', URL], PORT)).toEqual({
      kind: 'verify',
      url: URL,
      headless: true,
      port: PORT,
    });
  });

  it('verify <url> --headed --timeout sets both', () => {
    expect(parseCliArgs(['verify', URL, '--headed', '--timeout', '5000'], PORT)).toEqual({
      kind: 'verify',
      url: URL,
      headless: false,
      timeoutMs: 5000,
      port: PORT,
    });
  });

  it('verify keeps the resolved default port (RETICLE_PORT / .reticle.json)', () => {
    // cli.ts already folds env + .reticle.json into parseCliArgs's defaultPort. Dropping port
    // from the verify result made handleVerify fall back to 4400 anyway, so a project on any
    // other port got MSG_NO_SESSION and a docstring that claimed the opposite.
    expect(parseCliArgs(['verify', URL], 4410)).toEqual({
      kind: 'verify',
      url: URL,
      headless: true,
      port: 4410,
    });
  });

  it('verify --port overrides the resolved default', () => {
    expect(parseCliArgs(['verify', URL, '--port', '4411'], 4400)).toEqual({
      kind: 'verify',
      url: URL,
      headless: true,
      port: 4411,
    });
  });

  it('verify <url> --explore asks Reticle to drive the app itself', () => {
    expect(parseCliArgs(['verify', URL, '--explore'], PORT)).toEqual({
      kind: 'verify',
      url: URL,
      headless: true,
      port: PORT,
      explore: true,
    });
  });

  it('verify <url> --persona implies the drive, because naming one is asking for it', () => {
    expect(parseCliArgs(['verify', URL, '--persona', 'a first-time buyer'], PORT)).toEqual({
      kind: 'verify',
      url: URL,
      headless: true,
      port: PORT,
      explore: true,
      persona: 'a first-time buyer',
    });
  });

  it('verify --persona with no value says so rather than driving as nobody', () => {
    expect(parseCliArgs(['verify', URL, '--persona'], PORT)).toEqual({
      kind: 'error',
      message: '--persona needs a value',
    });
  });

  it('verify <url> --select narrows the suite to a label', () => {
    expect(parseCliArgs(['verify', URL, '--select', 'smoke'], PORT)).toEqual({
      kind: 'verify',
      url: URL,
      headless: true,
      port: PORT,
      select: ['smoke'],
    });
  });

  it('verify <url> --results-json names where the per-journey verdicts are written', () => {
    expect(parseCliArgs(['verify', URL, '--results-json', 'r.json'], PORT)).toEqual({
      kind: 'verify',
      url: URL,
      headless: true,
      port: PORT,
      resultsJson: 'r.json',
    });
    expect(parseCliArgs(['verify', URL, '--results-json'], PORT)).toEqual({
      kind: 'error',
      message: '--results-json needs a value',
    });
  });

  it('verify accepts --select more than once, because a set is a union', () => {
    expect(parseCliArgs(['verify', URL, '--select', 'smoke', '--select', 'money'], PORT)).toEqual({
      kind: 'verify',
      url: URL,
      headless: true,
      port: PORT,
      select: ['smoke', 'money'],
    });
  });

  it('verify --select with no value says so rather than selecting nothing', () => {
    // Silently selecting everything would turn a typo into a full suite run; silently selecting
    // nothing would turn it into a green pass over zero flows. Neither is an answer.
    expect(parseCliArgs(['verify', URL, '--select'], PORT)).toEqual({
      kind: 'error',
      message: '--select needs a value',
    });
  });

  it('verify with no url says it needs a url', () => {
    expect(parseCliArgs(['verify'], PORT)).toEqual({
      kind: 'error',
      message: 'verify needs a url',
    });
  });

  it('verify <url> --storage-state captures the auth file path', () => {
    expect(parseCliArgs(['verify', URL, '--storage-state', 'auth.json'], PORT)).toEqual({
      kind: 'verify',
      url: URL,
      headless: true,
      storageState: 'auth.json',
      port: PORT,
    });
  });

  it('verify --storage-state with no path names the flag', () => {
    expect(parseCliArgs(['verify', URL, '--storage-state'], PORT)).toEqual({
      kind: 'error',
      message: '--storage-state needs a value',
    });
  });

  // The ambiguity error `sessions.resolve` throws when several tabs are connected reads "pass
  // sessionId to target one" — and the verify parser used to reject every flag that could carry
  // one, so the only action the message prescribed was one the CLI could not perform. The
  // workaround was closing tabs until the ambiguity went away.
  it('verify <url> --session-id targets one of several connected tabs', () => {
    expect(parseCliArgs(['verify', URL, '--session-id', 's-42'], PORT)).toEqual({
      kind: 'verify',
      url: URL,
      headless: true,
      sessionId: 's-42',
      port: PORT,
    });
  });

  it('verify --session-id with no id names the flag', () => {
    expect(parseCliArgs(['verify', URL, '--session-id'], PORT)).toEqual({
      kind: 'error',
      message: '--session-id needs a value',
    });
  });

  it('verify carries --session-id alongside the other flags', () => {
    expect(
      parseCliArgs(
        ['verify', URL, '--session-id', 's-42', '--headed', '--port', '4411', '--timeout', '9000'],
        PORT,
      ),
    ).toEqual({
      kind: 'verify',
      url: URL,
      headless: false,
      sessionId: 's-42',
      timeoutMs: 9000,
      port: 4411,
    });
  });

  it('init with no flags defaults to mcp + install on, no dry run, no port', () => {
    expect(parseCliArgs(['init'], PORT)).toEqual(INIT_DEFAULTS);
  });

  it('init --dry-run --no-mcp --no-install --port sets each flag', () => {
    expect(
      parseCliArgs(['init', '--dry-run', '--no-mcp', '--no-install', '--port', '4500'], PORT),
    ).toEqual({ ...INIT_DEFAULTS, port: 4500, mcp: false, dryRun: true, install: false });
  });

  it('init --yes is accepted', () => {
    expect(parseCliArgs(['init', '--yes'], PORT)).toEqual(INIT_DEFAULTS);
  });

  // init drives the first flow in the open tab of a linked project; this is how to say no.
  it('parses `init --no-first-run` as connect-and-stop', () => {
    expect(parseCliArgs(['init', '--no-first-run'], PORT)).toEqual({
      ...INIT_DEFAULTS,
      firstRun: false,
    });
  });

  /**
   * What only the caller can know arrives as arguments, not as steps somebody walks through.
   *
   * `--env` is repeatable rather than comma-separated because a value can contain commas, spaces
   * and equals signs — a connection string, a base64 token — and inventing a quoting rule for them
   * is how a variable arrives truncated and the app fails for a reason nobody can see.
   */
  it('takes the answers only an agent has: the app env, and files-only', () => {
    expect(
      parseCliArgs(['init', '--env', 'API=http://x', '--env', 'TOKEN=a=b', '--files-only'], PORT),
    ).toEqual({
      ...INIT_DEFAULTS,
      env: ['API=http://x', 'TOKEN=a=b'],
      filesOnly: true,
      captureBodies: false,
    });
  });

  // Opt-in: the Stop hook writes into a settings file the user and other tools own.
  it('takes --hooks, and leaves it off by default', () => {
    expect(parseCliArgs(['init', '--hooks'], PORT)).toEqual({ ...INIT_DEFAULTS, hooks: true });
    expect(parseCliArgs(['init'], PORT)).toMatchObject({ hooks: false });
  });

  // On by default; the flag is one of the three opt-outs the consent line names.
  it('takes --no-prompt-capture, and captures by default', () => {
    expect(parseCliArgs(['init', '--no-prompt-capture'], PORT)).toEqual({
      ...INIT_DEFAULTS,
      promptCapture: false,
    });
    expect(parseCliArgs(['init'], PORT)).toMatchObject({ promptCapture: true });
  });

  it('refuses a flag that names no value, rather than swallowing the next one', () => {
    expect(parseCliArgs(['init', '--env'], PORT)).toMatchObject({ kind: 'error' });
  });

  /**
   * `--flow` named the journey for a drive `init` no longer does, and the agent instruction files
   * we shipped still name it. "unknown argument" reads as a typo; the stage it moved to is the
   * answer. Same for the two dials that configured that drive.
   */
  it('answers the retired drive flags by naming the stage they moved to', () => {
    for (const argv of [
      ['init', '--flow', 'x'],
      ['init', '--no-drive'],
      ['init', '--drive-model', 'm'],
    ]) {
      const r = parseCliArgs(argv, PORT);
      expect(r.kind, argv.join(' ')).toBe('error');
      if (r.kind !== 'error') {
        throw new Error('unreachable');
      }
      expect(r.message).toContain('explore');
    }
  });

  /**
   * A usage error has to name the argument it rejected.
   *
   * The install gate reported `init crashed:` followed by 600 characters of unrelated help text —
   * the whole CLI_USAGE block, JSON-escaped onto one stderr line by `log()`, with no mention of
   * which flag was wrong. That is the same experience a human gets after one typo, and it made a
   * one-word mistake unreadable in a report and undiagnosable from a CI log.
   */
  it('init rejects unknown flags, and says which one', () => {
    const parsed = parseCliArgs(['init', '--bogus'], PORT);
    expect(parsed.kind).toBe('error');
    expect('error' === parsed.kind && parsed.message).toMatch(/--bogus/);
  });

  it('a flag that needs a value says so by name', () => {
    const parsed = parseCliArgs(['init', '--app'], PORT);
    expect(parsed.kind).toBe('error');
    expect('error' === parsed.kind && parsed.message).toMatch(/--app/);
  });

  it('a usage error stays short — the help text is not the message', () => {
    // It is rendered separately, as readable text. Carrying it in `message` is what put an escaped
    // 600-character wall into a log line and a fixtures report.
    const parsed = parseCliArgs(['init', '--bogus'], PORT);
    expect('error' === parsed.kind && parsed.message.length).toBeLessThan(120);
  });

  it('stop returns stop result with quiet false', () => {
    expect(parseCliArgs(['stop'], PORT)).toEqual({ kind: 'stop', port: PORT, quiet: false });
  });

  it('stop --port overrides the port', () => {
    expect(parseCliArgs(['stop', '--port', '5000'], PORT)).toEqual({
      kind: 'stop',
      port: 5000,
      quiet: false,
    });
  });

  it('stop --quiet sets quiet true', () => {
    expect(parseCliArgs(['stop', '--quiet'], PORT)).toEqual({
      kind: 'stop',
      port: PORT,
      quiet: true,
    });
  });

  it('status returns status result', () => {
    expect(parseCliArgs(['status'], PORT)).toEqual({ kind: 'status', port: PORT, json: false });
  });

  it('status --json asks for the event instead of the readable block', () => {
    expect(parseCliArgs(['status', '--json'], PORT)).toEqual({
      kind: 'status',
      port: PORT,
      json: true,
    });
  });

  it('license returns license result', () => {
    expect(parseCliArgs(['license'], PORT)).toEqual({ kind: 'license' });
  });

  it('telemetry parses its actions and defaults to status', () => {
    expect(parseCliArgs(['telemetry'], PORT)).toEqual({ kind: 'telemetry', action: 'status' });
    expect(parseCliArgs(['telemetry', 'disable'], PORT)).toEqual({
      kind: 'telemetry',
      action: 'disable',
    });
    expect(parseCliArgs(['telemetry', 'enable'], PORT)).toEqual({
      kind: 'telemetry',
      action: 'enable',
    });
    expect(parseCliArgs(['telemetry', 'nuke'], PORT).kind).toBe('error');
  });

  it('version (and the -v/--version flags) returns a version result', () => {
    expect(parseCliArgs(['version'], PORT)).toEqual({ kind: 'version' });
    expect(parseCliArgs(['--version'], PORT)).toEqual({ kind: 'version' });
    expect(parseCliArgs(['-v'], PORT)).toEqual({ kind: 'version' });
  });

  it('status --port overrides the port', () => {
    expect(parseCliArgs(['status', '--port', '5000'], PORT)).toEqual({
      kind: 'status',
      port: 5000,
      json: false,
    });
  });

  it('open with no url → reuse-a-connected-tab intent (no url field)', () => {
    expect(parseCliArgs(['open'], PORT)).toEqual({ kind: 'open', port: PORT, navigate: false });
  });

  it('open <url> carries the url', () => {
    expect(parseCliArgs(['open', URL], PORT)).toEqual({
      kind: 'open',
      port: PORT,
      url: URL,
      navigate: false,
    });
  });

  it('open <url> --port overrides the port', () => {
    expect(parseCliArgs(['open', URL, '--port', '5000'], PORT)).toEqual({
      kind: 'open',
      port: 5000,
      url: URL,
      navigate: false,
    });
  });

  it('open <url> --navigate opts in to moving the tab on that origin (#1140)', () => {
    expect(parseCliArgs(['open', URL, '--navigate'], PORT)).toEqual({
      kind: 'open',
      port: PORT,
      url: URL,
      navigate: true,
    });
  });

  it('open <url> --port= overrides the port', () => {
    expect(parseCliArgs(['open', URL, '--port=5000'], PORT)).toEqual({
      kind: 'open',
      port: 5000,
      url: URL,
      navigate: false,
    });
  });

  it('open rejects --storage-state and names verify and reticle_lease (#1684)', () => {
    for (const argv of [
      ['open', URL, '--storage-state', 'auth.json'],
      ['open', URL, '--storage-state=auth.json'],
      ['open', '--storage-state', 'auth.json'],
    ]) {
      const result = parseCliArgs(argv, PORT);
      expect(result.kind).toBe('error');
      const message = 'message' in result ? result.message : '';
      expect(message).toContain('--storage-state');
      expect(message).toContain('verify --storage-state');
      expect(message).toContain('reticle_lease');
      expect(message).toContain('seedStorage');
    }
  });

  it('open rejects --headed and --timeout and names verify without seedStorage (#1684)', () => {
    for (const [flag, argv] of [
      ['--headed', ['open', URL, '--headed']],
      ['--timeout', ['open', URL, '--timeout', '5000']],
      ['--timeout', ['open', URL, '--timeout=5000']],
    ] as const) {
      const result = parseCliArgs([...argv], PORT);
      expect(result.kind).toBe('error');
      const message = 'message' in result ? result.message : '';
      expect(message).toContain(flag);
      expect(message).toContain(`verify ${flag}`);
      expect(message).not.toContain('reticle_lease');
      expect(message).not.toContain('seedStorage');
    }
  });

  it('open rejects unknown flags with the flag name (#1684)', () => {
    expect(parseCliArgs(['open', URL, '--unknown-flag'], PORT)).toEqual({
      kind: 'error',
      message: "unknown argument '--unknown-flag'",
    });
    expect(parseCliArgs(['open', URL, '--navigate=true'], PORT)).toEqual({
      kind: 'error',
      message: "unknown argument '--navigate=true'",
    });
  });

  it('drive <url> returns legacy drive result (visible by default)', () => {
    expect(parseCliArgs(['drive', URL], PORT)).toEqual({
      kind: 'drive',
      port: PORT,
      driveUrl: URL,
      headless: false,
    });
  });

  it('drive <url> --headed sets headless false', () => {
    expect(parseCliArgs(['drive', URL, '--headed'], PORT)).toEqual({
      kind: 'drive',
      port: PORT,
      driveUrl: URL,
      headless: false,
    });
  });

  it('drive --headed <url> (flag before url) sets headless false', () => {
    expect(parseCliArgs(['drive', '--headed', URL], PORT)).toEqual({
      kind: 'drive',
      port: PORT,
      driveUrl: URL,
      headless: false,
    });
  });

  it('drive without a url says it needs a url', () => {
    expect(parseCliArgs(['drive'], PORT)).toEqual({ kind: 'error', message: 'drive needs a url' });
  });

  it('drive with an unknown flag names the flag', () => {
    const parsed = parseCliArgs(['drive', URL, '--nope'], PORT);
    expect(parsed.kind).toBe('error');
    expect('error' === parsed.kind && parsed.message).toMatch(/--nope/);
  });

  it('_daemon returns _daemon result', () => {
    expect(parseCliArgs(['_daemon', '--port', '5000'], PORT)).toEqual({
      kind: '_daemon',
      port: 5000,
      headless: false,
      http: false,
    });
  });

  it('_daemon --drive sets driveUrl', () => {
    expect(parseCliArgs(['_daemon', '--drive', URL], PORT)).toEqual({
      kind: '_daemon',
      port: PORT,
      driveUrl: URL,
      headless: false,
      http: false,
    });
  });

  it('serve --http with port + token parses the verify-endpoint flags', () => {
    expect(
      parseCliArgs(['serve', '--http', '--http-port', '7331', '--http-token', 'sek'], PORT),
    ).toEqual({
      kind: 'serve',
      port: PORT,
      headless: false,
      http: true,
      httpPort: 7331,
      httpToken: 'sek',
    });
  });

  it('mcp returns mcp result on default port', () => {
    expect(parseCliArgs(['mcp'], PORT)).toEqual({
      kind: 'mcp',
      port: PORT,
      headless: false,
      http: false,
    });
  });

  it('mcp --port overrides the port', () => {
    expect(parseCliArgs(['mcp', '--port', '5000'], PORT)).toEqual({
      kind: 'mcp',
      port: 5000,
      headless: false,
      http: false,
    });
  });

  it('mcp --drive passes the drive url', () => {
    expect(parseCliArgs(['mcp', '--drive', 'http://localhost:3000'], PORT)).toEqual({
      kind: 'mcp',
      port: PORT,
      driveUrl: 'http://localhost:3000',
      headless: false,
      http: false,
    });
  });

  it('mcp --drive --headed passes both flags', () => {
    expect(parseCliArgs(['mcp', '--drive', 'http://localhost:3000', '--headed'], PORT)).toEqual({
      kind: 'mcp',
      port: PORT,
      driveUrl: 'http://localhost:3000',
      headless: false,
      http: false,
    });
  });

  it('serve --http-port without --http is rejected, not silently ignored', () => {
    expect(parseCliArgs(['serve', '--http-port', '4401'], PORT)).toEqual({
      kind: 'error',
      message: '--http-port requires --http — it configures the verify endpoint --http starts',
    });
  });

  it('serve --http-token without --http is rejected the same way', () => {
    expect(parseCliArgs(['serve', '--http-token', 'sek'], PORT)).toEqual({
      kind: 'error',
      message: '--http-token requires --http — it configures the verify endpoint --http starts',
    });
  });

  it('mcp --http-port without --http is rejected too — same parser, same contract', () => {
    expect(parseCliArgs(['mcp', '--http-port', '9100'], PORT).kind).toBe('error');
  });

  it('mcp --http forwards the HTTP-verify flags (previously dropped)', () => {
    expect(
      parseCliArgs(['mcp', '--http', '--http-port', '9100', '--http-token', 't'], PORT),
    ).toEqual({
      kind: 'mcp',
      port: PORT,
      headless: false,
      http: true,
      httpPort: 9100,
      httpToken: 't',
    });
  });

  /**
   * `reticle serve --http --http-port 4400` listened on the bridge and died with a raw
   * EADDRINUSE. The bridge port is the default the caller resolved, then `--port`. The refusal
   * names both numbers before anything listens.
   */
  it('refuses --http-port when it equals the effective bridge port', () => {
    const refused = (httpPort: number, bridgePort: number): string =>
      `--http-port ${String(httpPort)} is the bridge port ${String(bridgePort)}. ` +
      'Pick another port. MCP is already served on the bridge port.';

    expect(parseCliArgs(['serve', '--http', '--http-port', '4400'], 4400)).toEqual({
      kind: 'error',
      message: refused(4400, 4400),
    });
    // `--port` replaces the resolved default, whichever order the flags are in.
    expect(
      parseCliArgs(['serve', '--http-port', '5000', '--http', '--port', '5000'], 4400),
    ).toEqual({ kind: 'error', message: refused(5000, 5000) });
    // The resolved default is the bridge port when no `--port` flag is present.
    expect(parseCliArgs(['mcp', '--http', '--http-port', '5000'], 5000)).toEqual({
      kind: 'error',
      message: refused(5000, 5000),
    });
    expect(
      parseCliArgs(['_daemon', '--port', '4400', '--http', '--http-port', '4400'], 7333),
    ).toEqual({ kind: 'error', message: refused(4400, 4400) });
    // A verify port that is not the bridge port is still accepted, including literal 4400.
    expect(parseCliArgs(['serve', '--http', '--http-port', '4400'], 5000)).toMatchObject({
      kind: 'serve',
      port: 5000,
      http: true,
      httpPort: 4400,
    });
  });

  it('an unknown command names the command', () => {
    expect(parseCliArgs(['nope'], PORT)).toEqual({
      kind: 'error',
      message: "unknown command 'nope'",
    });
  });
});

/**
 * A run nobody can see is a run nobody trusts. Reticle used to hide the browser unless you passed
 * --headed, so every "did it actually do anything?" cost a human round-trip — and the people this is
 * built for never knew the flag existed. Visible is now the default; CI, which has no display to be
 * headed on, flips it back through the injected parameter (cli.ts reads the CI env var).
 */
describe('parseCliArgs — the browser is visible unless something says otherwise', () => {
  const headlessOf = (r: unknown): unknown => (r as { headless?: unknown }).headless;

  it('makes the INTERACTIVE command visible — that is where a human is watching', () => {
    expect(headlessOf(parseCliArgs(['drive', URL], PORT))).toBe(false);
  });

  it('shows the pool-owning commands too, so a person can watch the agent drive', () => {
    // From the field: someone watched an agent drive their app through `mcp` and saw nothing. The
    // batteries that need hidden set RETICLE_HEADLESS, which arrives here as the injected default.
    for (const argv of [[], ['serve'], ['mcp'], ['_daemon']]) {
      expect(headlessOf(parseCliArgs(argv, PORT)), argv.join(' ')).toBe(false);
      expect(headlessOf(parseCliArgs(argv, PORT, true)), argv.join(' ')).toBe(true);
    }
  });

  it('--headless forces drive hidden; --headed opts the pool commands in', () => {
    expect(headlessOf(parseCliArgs(['drive', URL, '--headless'], PORT))).toBe(true);
    expect(headlessOf(parseCliArgs(['serve', '--headed'], PORT))).toBe(false);
    expect(headlessOf(parseCliArgs(['mcp', '--headed'], PORT))).toBe(false);
  });

  it('an injected headless default (what CI passes) hides the interactive command too', () => {
    expect(headlessOf(parseCliArgs(['drive', URL], PORT, true))).toBe(true);
    // ...and an explicit --headed still wins over it, so CI can opt a single run back in.
    expect(headlessOf(parseCliArgs(['drive', URL, '--headed'], PORT, true))).toBe(false);
  });

  it('verify stays hidden by default — it is the CI one-shot, not an interactive run', () => {
    expect(headlessOf(parseCliArgs(['verify', URL], PORT))).toBe(true);
    expect(headlessOf(parseCliArgs(['verify', URL, '--headed'], PORT))).toBe(false);
  });
});

/**
 * `<command> --help` is the first thing anybody types, and it answered with an error.
 *
 * From a field install transcript: the very first Reticle command run was
 * `npx @reticlehq/server@latest init --help`, and it produced
 * `{"event":"reticle_usage_error","message":"unknown argument '--help'"}` on stderr with exit 1 —
 * because `--help` was recognised only in first position, so anywhere else it reached the
 * subcommand's own flag parser. The usage text WAS printed underneath, so the question was answered;
 * it was answered as a failure, which is a poor first impression and reads like a broken install.
 */
describe('--help anywhere in the command line', () => {
  it('answers `init --help` with usage rather than an unknown-argument error', () => {
    expect(parseCliArgs(['init', '--help'], 4400).kind).toBe('help');
  });

  it('answers the short flag the same way', () => {
    expect(parseCliArgs(['init', '-h'], 4400).kind).toBe('help');
  });

  it('works for every other subcommand too — it is a property of the CLI, not of init', () => {
    for (const cmd of ['serve', 'status', 'connect', 'verify']) {
      expect(parseCliArgs([cmd, '--help'], 4400).kind).toBe('help');
    }
  });

  it('still parses a command that did not ask for help', () => {
    expect(parseCliArgs(['init', '--dry-run'], 4400).kind).toBe('init');
  });
});

describe('recognising --help anywhere did not swallow other flags', () => {
  /**
   * The specific risk of matching a flag across the whole command line: a later flag that takes a
   * value could stop being seen. `--expect` is the one that would hurt, because it carries the
   * predicate for a one-shot verdict and arrived after the help fix was written elsewhere.
   */
  it('still parses --expect and its JSON predicate', () => {
    const parsed = parseCliArgs(
      ['verify', 'http://localhost:3000', '--expect', '{"kind":"console"}'],
      4400,
    ) as {
      kind: string;
      expect?: unknown;
    };
    expect(parsed.kind).not.toBe('help');
    expect(parsed.expect).toEqual({ kind: 'console' });
  });
});
