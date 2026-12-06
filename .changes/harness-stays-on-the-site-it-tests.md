### Fixed

- **`@reticlehq/browser`, `@reticlehq/core` — the Harness followed links off the site it was testing.** A long TodoMVC task clicked "real TodoMVC app." to another site, then a link to GitHub, and drove those pages until its budget ran out. Now a Harness command refuses a link whose address is on another origin than the page, with "would need to leave the site". The task allows it only in words that say so: "external link", "another site", "leave the app", "follow the link". The app's own address in a task does not allow it. An agent's own clicks are not gated.
