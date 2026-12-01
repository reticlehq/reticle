/**
 * Agent feedback: "reticle init stops on a project with no package.json, although the plain HTML
 * path needs no package.json." The project was an ASP.NET Core MVC app. `init` wrote
 * `.reticle.json`, printed the script-tag snippet and wrote the token module, and then answered
 * `ok: false` (exit 1) and reported `no_package_json` to the funnel: a failure on the path that
 * works. The static-page path had the same answer once, and it was fixed the same way.
 */
import { describe, expect, it } from 'vitest';
import { InitStop } from '@reticlehq/core';
import { runInit, type InitOptions } from './run.js';
import { memoryIo } from './memory-io.test-helpers.js';
import { STATIC_TOKEN_MODULE } from './patch/static-page.js';

const OPTS: InitOptions = {
  cwd: '/app',
  port: undefined,
  mcp: false,
  install: false,
  dryRun: false,
};

describe('init on a project that is not JavaScript', () => {
  it('succeeds, with the snippet as the one manual step, and reports a success', () => {
    // Any ecosystem `init` recognises reaches the same tail; Python is the one every build knows.
    const io = memoryIo({ 'requirements.txt': 'flask\n', 'app.py': '' });
    const outcomes: unknown[] = [];
    io.host = { ...io.host, reportOutcome: (o: unknown) => outcomes.push(o) };
    const result = runInit(OPTS, io);
    expect(result.ok).toBe(true);
    expect(result.manual).toBe(1);
    expect(io.written['.reticle.json']).toBeDefined();
    expect(io.written[STATIC_TOKEN_MODULE]).toBeDefined();
    // A success that a funnel can still split out: the snippet is not pasted yet. Without the mark,
    // the change from a failure to a success would read as more people set up.
    expect(outcomes).toEqual([
      expect.objectContaining({ ok: true, stop: InitStop.MANUAL_SNIPPET }),
    ]);
  });

  it('still fails in a folder that is not a project at all', () => {
    const io = memoryIo({ 'README.md': '# notes' });
    expect(runInit(OPTS, io).ok).toBe(false);
  });

  // ASP.NET serves only `wwwroot/`, so a page cannot import a token module beside the .csproj. But
  // `dotnet publish` copies all of `wwwroot` into the deployed site, and `.gitignore` does not stop
  // it: a module written there would put the developer's pairing token on the live site. So init
  // writes no token into `wwwroot`, as it writes none into an Electron renderer, and says how to
  // serve it in development only.
  it('never writes the token into wwwroot, and says how to keep it out of a publish', () => {
    const io = memoryIo({ 'requirements.txt': 'flask\n', 'wwwroot/css/site.css': '' });
    runInit(OPTS, io);
    expect(io.written[`wwwroot/${STATIC_TOKEN_MODULE}`]).toBeUndefined();
    expect(io.written[STATIC_TOKEN_MODULE]).toBeDefined();
    expect(io.lines.join('\n')).toContain('CopyToPublishDirectory="Never"');
  });

  it('prints a snippet that also finds the token module at the site root', () => {
    const io = memoryIo({ 'requirements.txt': 'flask\n' });
    runInit(OPTS, io);
    expect(io.lines.join('\n')).toContain(`import('/${STATIC_TOKEN_MODULE}')`);
  });
});
