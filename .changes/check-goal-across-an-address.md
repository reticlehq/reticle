### Fixed

- **`@reticlehq/server` — a check that names the site's address now has a goal.** "Check that https://example.com says Example Domain" was "Not proved: nothing was checked". The full stop in "example.com" read as the end of a sentence, so the unquoted check found no goal, and no run of the task could be proved. A "." or "?" with no space after it now reads as part of an address.
