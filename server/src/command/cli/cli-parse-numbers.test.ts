import { describe, expect, it } from 'vitest';
import { parseCliArgs } from './cli-parse.js';

const PORT = 4400;
const TEST_PORT = 14400;

/*
 * Every number flag reads the whole value. `parseInt` read only the digits at the start, so
 * `--port 14400abc` was port 14400, `--port 1e3` was port 1 and `--timeout 5s` was 5 ms.
 */
const MALFORMED = ['14400abc', '1e3', '5s', '-5', '1.5', ''];

const NUMBER_FLAGS: ReadonlyArray<{ name: string; argv: (value: string) => string[] }> = [
  { name: 'serve --port', argv: (v) => ['serve', '--port', v] },
  { name: 'serve --http-port', argv: (v) => ['serve', '--http', '--http-port', v] },
  { name: 'verify --port', argv: (v) => ['verify', 'http://a/', '--port', v] },
  { name: 'verify --timeout', argv: (v) => ['verify', 'http://a/', '--timeout', v] },
  { name: 'init --port', argv: (v) => ['init', '--port', v] },
  { name: 'init --timeout', argv: (v) => ['init', '--timeout', v] },
  { name: 'stop --port', argv: (v) => ['stop', '--port', v] },
  { name: 'status --port', argv: (v) => ['status', '--port', v] },
  { name: 'compare --port', argv: (v) => ['compare', 'http://a/', 'http://b/', '--port', v] },
];

describe('number flags', () => {
  for (const flag of NUMBER_FLAGS) {
    for (const value of MALFORMED) {
      it(`${flag.name} refuses '${value}'`, () => {
        const result = parseCliArgs(flag.argv(value), PORT);
        expect(result.kind).toBe('error');
        expect('message' in result ? result.message : '').toContain(
          `expects a number, got '${value}'`,
        );
      });
    }

    it(`${flag.name} takes a whole number`, () => {
      expect(parseCliArgs(flag.argv(String(TEST_PORT)), PORT).kind).not.toBe('error');
    });
  }

  it('stop --port with a bad value does not fall back to the default daemon', () => {
    expect(parseCliArgs(['stop', '--port', '80abc'], PORT).kind).toBe('error');
    expect(parseCliArgs(['stop', '--port', String(TEST_PORT)], PORT)).toMatchObject({
      kind: 'stop',
      port: TEST_PORT,
    });
    expect(parseCliArgs(['stop', '--port'], PORT)).toEqual({
      kind: 'error',
      message: '--port needs a value',
    });
  });
});
