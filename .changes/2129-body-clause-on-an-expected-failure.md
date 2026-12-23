### Fixed

- **`@reticlehq/server`, `@reticlehq/browser` - a check on the body of an expected 4xx or 5xx was refused as "not recording" bodies.** The page keeps the body of a failed response by default, so `{ kind: "net", status: 400, bodyMatches: … }` was answerable. It now runs. Reticle still refuses a clause on a request body or on a successful response while `captureNetworkBodies` is off, and refuses every body clause on a page that also sets `captureErrorBodies: false`. Closes [#2129](https://github.com/reticlehq/reticle/issues/2129).
