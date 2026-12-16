import { describe, expect, it } from 'vitest';
import { parseCliArgs } from './cli-parse.js';

const PORT = 4400;
const TEST_PORT = 14400;

/*
 * `--name=value` is a common way to write a flag. `--since=main` was dropped without a word, so
 * `gate` checked the working tree instead, and `stop --port=14400` stopped the default daemon.
 */
describe('flags written --name=value', () => {
  it('gate --since=<ref> checks against that ref', () => {
    expect(parseCliArgs(['gate', '--since=main'], PORT)).toMatchObject({
      kind: 'gate',
      since: 'main',
    });
  });

  // `affected` is the older name for `gate --list` and shares its parser.
  it('affected --since=<ref> lists against that ref', () => {
    expect(parseCliArgs(['affected', '--since=main'], PORT)).toMatchObject({
      kind: 'affected',
      since: 'main',
    });
  });

  it('gate refuses --since with no ref', () => {
    expect(parseCliArgs(['gate', '--since'], PORT).kind).toBe('error');
    expect(parseCliArgs(['gate', '--since='], PORT).kind).toBe('error');
  });

  it('gate refuses a flag it does not read', () => {
    expect(parseCliArgs(['gate', '--sinse', 'main'], PORT).kind).toBe('error');
  });

  it('stop --port=<n> stops that daemon, not the default one', () => {
    expect(parseCliArgs(['stop', `--port=${String(TEST_PORT)}`], PORT)).toMatchObject({
      kind: 'stop',
      port: TEST_PORT,
    });
  });

  it('stop --port= with a bad value does not fall back to the default daemon', () => {
    expect(parseCliArgs(['stop', '--port=80abc'], PORT).kind).toBe('error');
  });
});
