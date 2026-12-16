### Fixed

- **`@reticlehq/server` — `gate --since=main` and `--port=5000` were silently ignored.** `gate` then checked the working tree, which is clean in CI, and passed; `stop --port=5000` stopped the daemon on the default port. Both spellings are now read. `gate` and `gate --list` also refuse a flag they do not know, or `--since` with no ref, instead of dropping it.
