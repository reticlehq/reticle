import { MCP_SSE_PATH } from '@reticlehq/core';
import { probeUrlHost } from '@/command/daemon/binding/probe-host.js';

const MCP_CONNECTION_HINT = 'If your agent has no reticle_* tools, connect over HTTP/SSE at';

/** The same connection hint for a running daemon in `status` and `doctor`. */
export function mcpConnectionHint(port: number): string {
  return `${MCP_CONNECTION_HINT} http://${probeUrlHost()}:${String(port)}${MCP_SSE_PATH}`;
}
