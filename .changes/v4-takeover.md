### Added

- **`@reticlehq/browser`: the HUD notices when a person uses the page while the agent drives.** A card at the person's cursor offers "Pause agent" or "Keep going". The person's click still goes through. A person who goes on working for 3 seconds has taken over, so the agent pauses by itself. "You have the controls" stays until the person presses "Resume agent": the agent never resumes by itself. "Keep going" keeps the card away for 2 minutes. Input that Reticle makes for the agent never brings the card.

### Fixed

- **`@reticlehq/browser`: the pointer tip no longer says "Agent working" after the agent hands the tab back.** A yield, an end or a pause now takes the tip away at once.
