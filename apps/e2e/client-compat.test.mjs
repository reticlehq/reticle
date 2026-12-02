import { describe, expect, it } from 'vitest';
import { MCP_CLIENTS } from '../../init/dist/register/mcp-clients.js';
import { AGENT_CLIENTS } from '../../server/dist/command/setup/agent-configs.js';
import { SUPPORTED_CLIENT_IDS, validateRecord } from './matrix.mjs';
import { allClientTargets, extractClientCommand, toMatrixRecord } from './client-compat.mjs';

describe('client-compat covers every supported MCP client', () => {
  it('includes every client from both MCP_CLIENTS and AGENT_CLIENTS', () => {
    const targets = allClientTargets();
    const ids = new Set(targets.map((t) => t.id));
    for (const c of MCP_CLIENTS) {
      expect(ids.has(c.id), `missing MCP_CLIENTS entry ${c.id}`).toBe(true);
    }
    for (const c of AGENT_CLIENTS) {
      expect(ids.has(c.id), `missing AGENT_CLIENTS entry ${c.id}`).toBe(true);
    }
  });

  /**
   * Prevents `matrix.mjs`'s standalone client list from drifting behind `MCP_CLIENTS` /
   * `AGENT_CLIENTS`: CI's `matrix-records` job runs `matrix.mjs` without a build, so it keeps a
   * plain list that this test pins to the real registries.
   */
  it('keeps SUPPORTED_CLIENT_IDS in matrix.mjs synced with init and setup registries', () => {
    const expected = allClientTargets().map((t) => t.id).sort();
    expect([...SUPPORTED_CLIENT_IDS].sort()).toEqual(expected);
  });

  it('extracts commands from context_servers, amp.mcpServers, servers, and Continue YAML', () => {
    expect(
      extractClientCommand('json', 'context_servers', {
        context_servers: { reticle: { command: 'npx', args: ['@reticlehq/server@3.11.1', 'mcp'], env: {} } },
      }),
    ).toEqual({ cmd: 'npx', args: ['@reticlehq/server@3.11.1', 'mcp'] });

    expect(
      extractClientCommand('json', 'amp.mcpServers', {
        'amp.mcpServers': { reticle: { command: 'npx', args: ['@reticlehq/server@3.11.1', 'mcp'] } },
      }),
    ).toEqual({ cmd: 'npx', args: ['@reticlehq/server@3.11.1', 'mcp'] });

    expect(
      extractClientCommand('yaml-manual', 'mcpServers', [
        'mcpServers:',
        '  - name: reticle',
        '    type: stdio',
        '    command: npx',
        '    args: ["@reticlehq/server@3.11.1","mcp"]',
        '',
      ].join('\n')),
    ).toEqual({ cmd: 'npx', args: ['@reticlehq/server@3.11.1', 'mcp'] });
  });

  it('emits matrix records that pass matrix.mjs --validate', () => {
    const rec = toMatrixRecord(
      {
        client: 'zed',
        label: 'Zed',
        format: 'json',
        checks: { writes: true, parses: true, initialize: true, tools: 10 },
        verdict: 'runnable-unverified',
      },
      { version: '3.11.1', commit: 'abc1234', os: 'win32 10.0', node: 'v22.15.0' },
    );
    expect(validateRecord(rec)).toEqual([]);
  });
});
