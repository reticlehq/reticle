### Fixed

- **`@reticlehq/browser` — captured console messages kept their `%s`/`%d`/`%c` specifiers raw.** `console.error('Failed to load %s', url)` reached the agent as `Failed to load %s https://…`, and a `%c` style left its CSS in the message, so the agent read a message the page never showed. The console observer now applies the format string the way DevTools does: specifiers take their arguments, `%c` is consumed, `%%` is a percent sign, and a specifier with no argument left stays as written. A failed `console.assert` formats its message the same way.
