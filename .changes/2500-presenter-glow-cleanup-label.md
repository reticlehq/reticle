### Fixed

- **`@reticlehq/browser` — the presenter glow turns off when no agent drives the tab and shows a Reticle label while on.** Background tabs can delay timers, so the viewport border stayed on after a session ended or went idle and looked like an app border. The presenter now checks elapsed time on `visibilitychange`, turns the glow off immediately on session end and idle end, and renders a small `Reticle` label in the corner while the glow is on. Closes [#2500](https://github.com/reticlehq/reticle/issues/2500).
