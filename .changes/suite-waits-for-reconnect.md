### Fixed

- **`@reticlehq/server` — a flow suite stopped with "session lost" while the tab only loaded a page.** A flow that ends with a page load leaves its tab between two documents when the suite checks it. The page connects again under the same id, often within 100 ms. The suite now waits up to 5 s for it, then runs the next flow on that tab. Only a session that stays gone stops the suite. (#1125)
