/**
 * A strict CSP blocks the bridge and nothing on our side ever knows.
 *
 * Two independent reports, both Next, both on the same release: `init` reports every wiring step
 * successful, the SDK mounts, the dial URL is built correctly, and the browser refuses the WebSocket
 * because `connect-src` does not admit the bridge origin. The violation appears only in the
 * browser's own console, which nothing on the Reticle side reads — so `status` and `doctor` stay
 * green while the app is permanently unreachable.
 *
 * A setup step that exits 0 while leaving the user broken is the worst failure mode this repo has,
 * and this is that step. The check is a text scan, deliberately: `headers()` is a function we cannot
 * execute from `init`, and the thing worth finding is the policy string a developer typed.
 *
 * The rule it enforces is narrow on purpose. It fires only when a `connect-src` is present AND does
 * not admit the bridge — never on a project with no CSP, and never on one whose policy already
 * covers us. A false warning here costs exactly what a false green costs, in the other direction.
 */

import { describe, expect, it } from 'vitest';
import { cspConnectSrcProblem, devCspAddition, patchCspMetaConnectSrc } from './csp-check.js';

const PORT = 4400;

describe('cspConnectSrcProblem', () => {
  it('says nothing about a file with no CSP at all', () => {
    expect(
      cspConnectSrcProblem('module.exports = { reactStrictMode: true };', PORT),
    ).toBeUndefined();
  });

  it('says nothing about a connect-src that already admits the bridge on localhost', () => {
    const source = `"Content-Security-Policy": "connect-src 'self' ws://localhost:4400 ws://127.0.0.1:4400"`;
    expect(cspConnectSrcProblem(source, PORT)).toBeUndefined();
  });

  it('accepts development bridge origins embedded in a template literal expression', () => {
    const source = `
      const dev = process.env.NODE_ENV === 'development';
      const csp = \`default-src 'self'; connect-src 'self' \${dev ? 'ws://localhost:4400 ws://127.0.0.1:4400' : ''}\`;
    `;

    expect(cspConnectSrcProblem(source, PORT)).toBeUndefined();
  });

  it('accepts development bridge origins in a double-quoted branch of a template expression', () => {
    // #2335: the double quote inside `${...}` ended the source list, so doctor reported a bridge
    // that the development branch admits.
    const source = `
      const csp = \`default-src 'self'; connect-src 'self'\${dev ? " ws://localhost:4400 ws://127.0.0.1:4400" : ""}; img-src 'self'\`;
    `;

    expect(cspConnectSrcProblem(source, PORT)).toBeUndefined();
  });

  it('accepts a template expression whose condition holds a double-quoted string', () => {
    const source = `
      const csp = \`connect-src 'self'\${process.env.NODE_ENV === "development" ? ' ws://localhost:4400 ws://127.0.0.1:4400' : ''}\`;
    `;

    expect(cspConnectSrcProblem(source, PORT)).toBeUndefined();
  });

  it('flags a template expression when neither double-quoted branch admits the bridge', () => {
    const source = `
      const csp = \`connect-src 'self'\${dev ? " ws://localhost:4400 https://api.example.com" : ""}\`;
    `;

    expect(cspConnectSrcProblem(source, PORT)).toContain('bridge: ws://127.0.0.1:4400 is missing');
  });

  it('accepts development bridge origins before a template-expression closing brace', () => {
    const source = `
      const csp = \`connect-src 'self' \${dev && 'ws://localhost:4400 ws://127.0.0.1:4400'}\`;
    `;

    expect(cspConnectSrcProblem(source, PORT)).toBeUndefined();
  });

  it('accepts bridge origins in any connect-src occurrence, including a ternary second branch', () => {
    const source = `
      const csp = production
        ? "connect-src 'self' https://api.example.com"
        : "connect-src 'self' ws://localhost:4400 ws://127.0.0.1:4400";
    `;

    expect(cspConnectSrcProblem(source, PORT)).toBeUndefined();
  });

  it('flags a connect-src that excludes the bridge', () => {
    const source = `value: "default-src 'self'; connect-src 'self' https://api.example.com"`;
    expect(cspConnectSrcProblem(source, PORT)).toBeDefined();
  });

  it('flags when any separately declared policy excludes the bridge', () => {
    const source = `
      headers: [
        { key: 'Content-Security-Policy', value: "connect-src 'self'" },
        { key: 'Content-Security-Policy', value: "connect-src 'self' ws://localhost:4400 ws://127.0.0.1:4400" },
      ],
    `;

    expect(cspConnectSrcProblem(source, PORT)).toBeDefined();
  });

  it('flags a connect-src that names localhost over http but not over ws', () => {
    // A real reported shape: the app allows its own API over http and the WebSocket is still blocked,
    // because `ws:` is a different scheme and CSP does not infer it.
    const source = `connect-src 'self' http://localhost:4400`;
    expect(cspConnectSrcProblem(source, PORT)).toBeDefined();
  });

  it('accepts a wildcard scheme source that genuinely admits any ws origin', () => {
    expect(cspConnectSrcProblem(`connect-src 'self' ws:`, PORT)).toBeUndefined();
  });

  it('accepts a bare `*`, which admits everything', () => {
    expect(cspConnectSrcProblem(`connect-src *`, PORT)).toBeUndefined();
  });

  it.each([
    ['any port', 'ws://localhost:* ws://127.0.0.1:*'],
    ['any host on the bridge port', 'ws://*:4400'],
    ['any host and any port', 'ws://*:*'],
  ])('accepts a source that admits %s, as the browser does', (_admits, sources) => {
    expect(cspConnectSrcProblem(`connect-src 'self' ${sources}`, PORT)).toBeUndefined();
  });

  it.each([
    ['another port', 'ws://localhost:3000 ws://127.0.0.1:3000'],
    ['any host on another port', 'ws://*:3000'],
    ['any port of another host', 'ws://example.com:*'],
    ['any port over http', 'http://localhost:* http://127.0.0.1:*'],
    ['no port, which means port 80', 'ws://localhost ws://127.0.0.1'],
  ])('flags a source that admits only %s', (_admits, sources) => {
    expect(cspConnectSrcProblem(`connect-src 'self' ${sources}`, PORT)).toBeDefined();
  });

  it('names only the host that a port wildcard leaves out', () => {
    const problem = cspConnectSrcProblem(`connect-src 'self' ws://localhost:*`, PORT) ?? '';
    expect(problem).toContain('bridge: ws://127.0.0.1:4400 is missing');
  });

  it('accepts a bridge on port 80, the default port of `ws:`', () => {
    const policy = 'connect-src ws://localhost:80 ws://127.0.0.1:80';
    expect(cspConnectSrcProblem(policy, 80)).toBeUndefined();
  });

  it('reads a CSP meta tag as well as a config value', () => {
    const html = `<meta http-equiv="Content-Security-Policy" content="connect-src 'self'">`;
    expect(cspConnectSrcProblem(html, PORT)).toBeDefined();
  });

  it('names BOTH hosts in the problem, since the SDK may dial either', () => {
    const problem = cspConnectSrcProblem(`connect-src 'self'`, PORT) ?? '';
    expect(problem).toContain('ws://localhost:4400');
    expect(problem).toContain('ws://127.0.0.1:4400');
  });

  it('names only the origin missing from a blocking policy', () => {
    const problem = cspConnectSrcProblem(`connect-src 'self' ws://localhost:4400`, PORT) ?? '';

    expect(problem).toContain('bridge: ws://127.0.0.1:4400 is missing');
    expect(problem).not.toContain('bridge: ws://localhost:4400');
  });

  it('checks the port the daemon is actually on, not a hardcoded one', () => {
    const problem = cspConnectSrcProblem(`connect-src 'self'`, 4711) ?? '';
    expect(problem).toContain('4711');
  });

  it('is satisfied by a policy that admits localhost on the right port only', () => {
    expect(
      cspConnectSrcProblem(`connect-src ws://localhost:4400 ws://127.0.0.1:4400`, 4711),
    ).toBeDefined();
  });
});

describe('devCspAddition', () => {
  it('is the exact text to paste, not a description of what to do', () => {
    const addition = devCspAddition(PORT);
    expect(addition).toContain('ws://localhost:4400');
    expect(addition).toContain('ws://127.0.0.1:4400');
    expect(addition).toContain('connect-src');
  });

  it('says out loud that it is development-only', () => {
    expect(devCspAddition(PORT)).toMatch(/development|dev only|NODE_ENV/i);
  });
});

/**
 * A re-run with a new `--port` over an electron-vite renderer whose CSP `init` had already opened:
 * the new pair was APPENDED beside the old one, so the policy grew a stale pair on every move and
 * kept admitting a port nothing listens on any more.
 */
describe('patchCspMetaConnectSrc on a port move', () => {
  const meta = (policy: string): string =>
    `<head><meta http-equiv="Content-Security-Policy" content="${policy}" /></head>`;

  it('replaces the pair it wrote, rather than appending a second', () => {
    const once = patchCspMetaConnectSrc(meta("default-src 'self'"), 4400) ?? '';
    const moved = patchCspMetaConnectSrc(once, 4411) ?? '';
    expect(moved).toContain('ws://localhost:4411 ws://127.0.0.1:4411');
    expect(moved).not.toContain(':4400');
    expect(moved.match(/connect-src/g)).toHaveLength(1);
    expect(patchCspMetaConnectSrc(moved, 4411)).toBeUndefined();
  });

  it('keeps a loopback source the app wrote itself, which is not a bridge pair', () => {
    const own = meta("connect-src 'self' ws://localhost:3000");
    const patched = patchCspMetaConnectSrc(own, 4411) ?? '';
    expect(patched).toContain('ws://localhost:3000');
    expect(patched).toContain('ws://localhost:4411 ws://127.0.0.1:4411');
  });
});
