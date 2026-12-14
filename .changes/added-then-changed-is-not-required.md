### Fixed

- **`@reticlehq/server` — a task that renamed what it added could not pass.** An item that a task says to add must show at the end. In `Add a todo "buy bread", change it to "buy rice"`, the task itself renames "buy bread", so the done task was graded as missing it. Now an added item that a later clause changes, renames or deletes (by its name, or as "it" before any other quote) is not required to show. Other added items still are.
