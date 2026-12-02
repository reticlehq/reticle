import { describe, expect, it } from 'vitest';
import { Verdict, render, validateRecord } from './matrix.mjs';

describe('matrix record validation and rendering', () => {
  it('sorts semver sections numerically newest-first (2.11.0 before 2.5.0)', () => {
    const sample = (version, clientId) => ({
      version,
      file: `${clientId}.json`,
      record: {
        reticle: { version, commit: 'abc1234' },
        client: { id: clientId },
        host: { os: 'win32 10.0', node: 'v22.15.0' },
        checks: { tools: 10 },
        verdict: Verdict.RUNNABLE_UNVERIFIED,
        by: 'machine (client-compat.mjs)',
      },
    });
    const md = render([sample('2.5.0', 'cursor'), sample('2.11.0', 'claude-code'), sample('3.11.1', 'zed')]);
    const idx311 = md.indexOf('## 3.11.1');
    const idx211 = md.indexOf('## 2.11.0');
    const idx25 = md.indexOf('## 2.5.0');
    expect(idx311).toBeGreaterThan(-1);
    expect(idx211).toBeGreaterThan(idx311);
    expect(idx25).toBeGreaterThan(idx211);
  });

  it('renders a per-client coverage summary distinguishing human works from machine-only checks', () => {
    const md = render([
      {
        version: '3.11.1',
        file: 'zed-machine.json',
        record: {
          reticle: { version: '3.11.1', commit: 'abc1234' },
          client: { id: 'zed' },
          host: { os: 'win32 10.0', node: 'v22.15.0' },
          checks: { initialize: true, tools: 10 },
          verdict: Verdict.RUNNABLE_UNVERIFIED,
          by: 'machine (client-compat.mjs)',
        },
      },
      {
        version: '3.11.1',
        file: 'claude-code-human.json',
        record: {
          reticle: { version: '3.11.1', commit: 'abc1234' },
          client: { id: 'claude-code', version: '2.1.228' },
          host: { os: 'win32 10.0', node: 'v22.15.0' },
          checks: { toolsVisible: 10 },
          verdict: Verdict.WORKS,
          by: 'tester',
        },
      },
    ]);
    expect(md).toContain('## Coverage across supported clients');
    expect(md).toContain('| claude-code | ✅ works (3.11.1');
    expect(md).toContain('| zed | unverified | ◐ 3.11.1 |');
  });

  it('requires evidence for works and clientError for broken', () => {
    expect(
      validateRecord({
        reticle: { version: '3.11.1' },
        client: { id: 'vscode' },
        host: { os: 'win32' },
        checks: {},
        verdict: Verdict.WORKS,
      }).length,
    ).toBeGreaterThan(0);

    expect(
      validateRecord({
        reticle: { version: '3.11.1' },
        client: { id: 'vscode' },
        host: { os: 'win32' },
        checks: { clientError: '' },
        verdict: Verdict.BROKEN,
      }).length,
    ).toBeGreaterThan(0);
  });
});
