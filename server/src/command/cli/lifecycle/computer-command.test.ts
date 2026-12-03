import { describe, expect, it } from 'vitest';

import { computerArgs, handleComputer } from './computer-command.js';

describe('reticle computer', () => {
  it('opens the control panel when nothing else is asked, on this daemon', () => {
    expect(computerArgs([], 4400)).toEqual(['--panel', '--port', '4400']);
  });

  it('passes what was asked to reticle-computer, with the port of this daemon once', () => {
    expect(computerArgs(['--app', 'Mail', '--port', '4500'], 4500)).toEqual([
      '--app',
      'Mail',
      '--port',
      '4500',
    ]);
  });

  it('starts the daemon before the computer, so the panel has a run to show', async () => {
    const order: string[] = [];
    const code = await handleComputer(14400, [], {
      ensureDaemon: (port) => {
        order.push(`daemon ${String(port)}`);
        return Promise.resolve();
      },
      run: (_cmd, args) => {
        order.push(`computer ${args.slice(-3).join(' ')}`);
        return Promise.resolve(0);
      },
    });
    expect(code).toBe(0);
    expect(order).toEqual(['daemon 14400', 'computer --panel --port 14400']);
  });
});
