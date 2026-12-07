### Fixed

- **`@reticlehq/server` — hidden text is not a goal the page shows.** A task said "hover over the first user picture and check that the page shows "name: user1"". The caption is in the page but hidden until the hover, and the Harness found it, so the goal read as shown before the drive and the plan never drove. A match the page hides no longer counts as shown.
