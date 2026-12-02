### Changed

- **`@reticlehq/server`, `@reticlehq/browser` — `reticle_look { action: "page" }` takes `limit`.** The MCP instructions say `limit` caps what a tool returns, so agents sent it to the page too, and it was refused there. Now the page stops its walk at `limit` elements and says so: `truncated: true`, with the refs it did not enter in `unread`, so a capped tree is never read as the whole page. A page whose SDK is older than this sends its whole tree, and the answer says so in `note`.
