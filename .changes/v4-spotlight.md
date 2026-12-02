### Added

- **`@reticlehq/browser` — Spotlight: one line from Reticle under the pointer tip.** When the agent has worked 8 s with no step, or the run ended, the tip can show one line: the breaks Reticle caught this month, a near credit limit, what is new in this release, or a tip. A × closes a line, and that line does not come back. The HUD shows one line for each run and three for each day. Nothing shows over an ask card or the takeover card.
- **`@reticlehq/core` — `spotlight` on the impact snapshot.** A platform can push team lines and sponsored lines (`SpotlightLineSchema`). The HUD labels a sponsored line "Sponsored" and opens its link in a new tab. A sponsored line can show beside a step, but not while the run is paused or the agent is lost.
