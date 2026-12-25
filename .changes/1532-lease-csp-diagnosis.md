### Fixed

- **`@reticlehq/server`, `@reticlehq/init` — a lease that did not connect blamed the page's CSP when `connect-src` allows the bridge.** A `script-src` with a nonce, or without `'unsafe-inline'`, was enough to cause it. The hint also hid a dial that the bridge refused, so the agent changed a correct policy. The lease now checks only `connect-src` (or `default-src`), and a refused dial of the leased page comes before the CSP. Closes [#1532](https://github.com/reticlehq/reticle/issues/1532).
