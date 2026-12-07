### Fixed

- **`@reticlehq/core` — "mark all of them as complete" did not ask for "Mark all as complete".** A task said "Mark all of them as complete and check that the page says "0 items left"", and the Harness was refused the control as a state change the journey did not ask for: "of them" stood between "mark all" and "as complete". The words a person uses ("mark them all as done", "mark every todo as complete") now ask for it, and a negation still forbids it.
