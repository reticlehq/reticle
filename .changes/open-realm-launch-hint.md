### Fixed

- **`reticle_open_realm` says how to start an app that is not running.** The answer gave the command-line words, "add --open". An agent sent `open: true` and the tool refused it. Now the answer tells the agent to call again with `launch: true`.
