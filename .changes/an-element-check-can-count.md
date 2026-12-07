### Added

- **`@reticlehq/core`, `@reticlehq/engine` — an element check can count.** Give `count` on an `element` predicate: `{ kind: "element", query: { role: "button", name: "Delete" }, count: 2 }`. It counts the elements a person can see, unless `state` names another state. `count: 0` means none. A failed count says how many matched.
- **`@reticlehq/server` — the Harness proves a count of controls.** A task that says "check that exactly two "Delete" buttons are left" is now graded with a count check. Before, such a task ended not proved. A count of controls in a state is graded too: "check that both checkboxes are checked". A count the page showed before the drive proves nothing.
