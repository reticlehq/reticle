### Fixed

- **`@reticlehq/init`, `@reticlehq/server` — `init`, `doctor` and a lease blamed a CSP that allows the bridge.** A `connect-src` with `ws://localhost:* ws://127.0.0.1:*` or `ws://*:4400` read as a block. `init` then exited 1, or added origins to a `<meta>` policy that did not need them. `doctor` and a lease also read two CSP headers as one policy. They could blame two headers that allow the bridge, or miss a header that blocks it. They now check each header.
