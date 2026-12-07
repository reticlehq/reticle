### Fixed

- **`@reticlehq/server` — a goal between mixed quotes was not read.** macOS makes the first `"` typed in a WebKit text area, such as the task box of Reticle Desktop, a curly `“`, and can leave the closing one straight. A task that said `check that the page says “You logged into a secure area!"` then had no goal and could never be proved. A curly open quote with a straight close, and a straight open quote with a curly close, now quote a goal.
