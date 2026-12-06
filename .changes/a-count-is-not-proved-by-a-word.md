### Fixed

- **`@reticlehq/server` — a count of controls passed because the word was on the page.** A task said "check that exactly two "Delete" buttons are left", and the run was proved as soon as the word "Delete" showed, without counting anything. Now a quoted control name after a count ("exactly two", "3") and before a control noun ("buttons", "links") is a count, not a text goal, so no run passes on the word. Such a task now ends not proved, with no text goal to check.
