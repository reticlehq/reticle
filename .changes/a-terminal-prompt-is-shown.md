### Fixed

- **`@reticlehq/computer` — a terminal prompt with no newline is shown.** A command that printed `Name? ` and waited for input showed an empty output list, so an agent could not see that the program waited for it. The text after the last newline is now the newest output line, and is replaced when the line ends.
