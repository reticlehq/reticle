### Fixed

- **`@reticlehq/server` — a locked screen was reported as a possible defect in Reticle.** While the Mac's screen is locked, macOS gives no window, and every computer-realm call fails. The agent was told "This error is not one Reticle recognizes" and asked to file a report. It now gets the hint about the person at the machine: the screen is locked, do not work around it, and wait for the person.
