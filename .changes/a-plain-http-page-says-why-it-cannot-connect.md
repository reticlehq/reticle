### Fixed

- **`@reticlehq/server` — a lease on a plain-http site gave the wrong advice.** A lease on a public `http://` page always answered `sdk_never_dialled`, and the hint said the app may carry no SDK and to run `init`. The reader was on the page. The browser blocks a page that is not a secure context from connecting to this machine, so no install could help. The hint now says so, and names the `https://` address to acquire instead, or a copy of the app on localhost.
