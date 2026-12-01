### Changed

- **`@reticlehq/server`: an agent hears about a version skew when it connects.** When the agent's MCP server and the daemon are different builds, the first line of the `initialize` instructions now says so. The first tool result still names both versions and the fix. The daemon writes this line, so an older MCP server that forwards the instructions carries it too.
