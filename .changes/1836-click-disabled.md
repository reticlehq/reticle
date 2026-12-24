### Fixed

- **`@reticlehq/browser` — a click or tap on a natively disabled control was dispatched.** `check`, `uncheck` and `fill` already refuse one, because a person could not operate it; `click` and `tap` did not, so an app handler could run for a gesture no user could make. Both now refuse with "a real user could not, so neither will Reticle". `aria-disabled` alone still dispatches, because it does not block a real click in Chrome. Closes [#1836](https://github.com/reticlehq/reticle/issues/1836).
