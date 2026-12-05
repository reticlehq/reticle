### Fixed

- **`@reticlehq/server` — a task that quoted nothing could never be proved.** The Harness took its goals only from quoted text. "Check that the page says You clicked: Ok" gave no goal, so every run of it ended "not proved". When a task quotes nothing, the Harness now reads the text after "says", "shows", "displays", "reads" or "contains" in a check sentence ("check", "verify", "confirm", "make sure", "ensure"). A negated check ("does not show Error 500") is text that must be absent. A quoted task works as before.
