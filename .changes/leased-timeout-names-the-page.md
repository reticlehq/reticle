### Fixed

- **`@reticlehq/server` — a timeout on a leased tab asked a person to bring the tab to the front.** Reticle owns a leased tab, so it is never in the background. A frozen or busy page in a lease now gets a timeout that says the page's own code is busy or stopped. The recovery tells the agent to read the console, retry once, then acquire a new lease. (#2781)
