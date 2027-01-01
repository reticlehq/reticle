/**
 * Agent feedback: the daemon exited before it bound its port on Node 24. Its log said that
 * `--optimize-for-size` is not allowed in NODE_OPTIONS. The daemon took NODE_OPTIONS from the
 * process that started it, and Node refuses to start a process with a flag it does not allow
 * there, so `reticle serve` and the MCP start failed the same way.
 */
import { describe, expect, it } from 'vitest';
import { nodeOptionsNodeAccepts } from './daemon-argv.js';

const allowed = new Set(['--max-old-space-size', '--require', '-r', '--enable-source-maps']);

describe('nodeOptionsNodeAccepts', () => {
  it('drops a flag that Node does not allow in NODE_OPTIONS, and keeps the others', () => {
    expect(
      nodeOptionsNodeAccepts('--optimize-for-size --max-old-space-size=4096', allowed),
    ).toEqual({ value: '--max-old-space-size=4096', dropped: ['--optimize-for-size'] });
  });

  it('keeps the value that follows a kept flag, and drops the value of a dropped one', () => {
    expect(nodeOptionsNodeAccepts('-r ./hook.js --stack-size 900', allowed)).toEqual({
      value: '-r ./hook.js',
      dropped: ['--stack-size'],
    });
  });

  it('changes nothing when every flag is allowed, or there is no value', () => {
    expect(nodeOptionsNodeAccepts('--enable-source-maps', allowed)).toEqual({
      value: '--enable-source-maps',
      dropped: [],
    });
    expect(nodeOptionsNodeAccepts(undefined, allowed)).toEqual({ value: undefined, dropped: [] });
  });

  it('agrees with the Node that runs it about the flag in the report', () => {
    const real = nodeOptionsNodeAccepts('--optimize-for-size', process.allowedNodeEnvironmentFlags);
    expect(real.dropped).toEqual(['--optimize-for-size']);
  });
});
