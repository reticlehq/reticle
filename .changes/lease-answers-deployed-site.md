### Fixed

- **`@reticlehq/server` — a click on a link that did not leave the page was called "torn down".** A link to another origin started a navigation that the browser cancelled or sent to another window. The page stayed, but the verdict said that the page left its document and that the outcome was not seen. Now the verdict keeps the real failure and says that the page did not leave.
- **`@reticlehq/server` — a lease on a deployed site said to run `init`.** A site with a public name, such as `https://app.example.com`, has no folder on this machine. The first answer no longer tells the agent to wire it.
- **`@reticlehq/engine` — a wrong correction for a route predicate.** `{ kind: "route", matches: "terms" }` was corrected to `pathname: "terms"`, which never matches `/legal/terms`. A value with no leading slash is now corrected to `contains`.
