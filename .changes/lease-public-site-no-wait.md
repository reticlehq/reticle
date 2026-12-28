### Changed

- **`@reticlehq/server` — a lease on a public site is ready about 10 s sooner.** Before the zero-install reader went in, each lease waited 10 s for the app's own SDK to connect. The daemon refuses an app SDK from a public origin that it does not allow, so on such a site the wait could only run out. The reader now goes in at once there. A local page, an origin in `RETICLE_ALLOWED_ORIGINS` and a production-mode lease keep the full wait. Measured on example.com: about 16 s before, 3 s after. A local page still waits the full time. (#2148)
