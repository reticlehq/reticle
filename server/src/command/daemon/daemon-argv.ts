/** The argv word that runs the daemon itself. `serve` and the MCP proxy spawn it; a person never types it. */
export const DAEMON_INNER_COMMAND = '_daemon';

/**
 * True when `commandLine` runs a Reticle daemon (#1937).
 *
 * The MCP proxy (`reticle mcp`) and every other process fail this test, so nothing that relies on
 * it can stop the agent's proxy or a stranger's process.
 */
export function isReticleDaemonCommand(commandLine: string): boolean {
  return commandLine.trim().split(/\s+/).includes(DAEMON_INNER_COMMAND);
}

/**
 * NODE_OPTIONS without the flags that this Node does not allow there.
 *
 * The daemon takes its environment from the process that starts it. Node refuses to start a
 * process whose NODE_OPTIONS holds a flag it does not allow (`--optimize-for-size` on Node 24), so
 * the daemon exited before it bound its port. `allowed` is `process.allowedNodeEnvironmentFlags`.
 * A word that is not a flag is the value of the flag before it, and goes with it.
 */
export function nodeOptionsNodeAccepts(
  value: string | undefined,
  allowed: ReadonlySet<string>,
): { value: string | undefined; dropped: string[] } {
  if (value === undefined) {
    return { value, dropped: [] };
  }
  const kept: string[] = [];
  const dropped: string[] = [];
  let keepValue = true;
  for (const word of value.trim().split(/\s+/)) {
    if (!word.startsWith('-')) {
      if (keepValue) {
        kept.push(word);
      }
      continue;
    }
    keepValue = allowed.has(word.split('=')[0] ?? word);
    if (keepValue) {
      kept.push(word);
    } else {
      dropped.push(word);
    }
  }
  return { value: kept.join(' '), dropped };
}
