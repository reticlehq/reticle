import { describe, expect, it } from 'vitest';
import { nodeProcess, terminalCommandOf, terminalJoined } from './serve.js';

describe('terminalCommandOf: the command a terminal session runs', () => {
  it('reads --command as a JSON list of words, and --cwd', () => {
    expect(terminalCommandOf(['--command', '["npm","run","migrate"]', '--cwd', '/app'])).toEqual({
      argv: ['npm', 'run', 'migrate'],
      cwd: '/app',
    });
  });

  it('refuses a command that is not a list of words, and says the form', () => {
    const asked = terminalCommandOf(['--command', 'npm run migrate']);
    expect('error' in asked && asked.error).toMatch(/JSON list/);
  });

  it('refuses an empty list', () => {
    expect('error' in terminalCommandOf(['--command', '[]'])).toBe(true);
  });
});

describe('terminalJoined: the line that tells the opener the session is up', () => {
  it('has joined:true and the sessionId, as reticle_open_realm reads it', () => {
    const joined = terminalJoined('npm run migrate', 'term-7', 7, undefined);
    expect(joined).toMatchObject({ joined: true, sessionId: 'term-7', pid: 7, realm: 'terminal' });
    expect(String(joined['next'])).toMatch(/stdin/);
  });
});

describe('nodeProcess: a real child process behind the port', () => {
  it('passes stdin to the program and its lines and exit back', async () => {
    const lines: string[] = [];
    const ended = new Promise<number | undefined>((resolve) => {
      const port = nodeProcess(
        [
          process.execPath,
          '-e',
          "process.stdin.once('data', d => { process.stdout.write('got ' + String(d).trim() + '\\n'); process.exit(3) })",
        ],
        undefined,
        {
          onLine: (_stream, line) => lines.push(line),
          onExit: (code) => {
            resolve(code);
          },
        },
      );
      expect(port.pid).toBeGreaterThan(0);
      port.write('hi\n');
    });
    expect(await ended).toBe(3);
    expect(lines).toContain('got hi');
  });
});
