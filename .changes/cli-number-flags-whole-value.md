### Fixed

- The CLI reads the whole value of a number flag. Before, `--port 14400abc` was port 14400, `--port 1e3` was port 1 and `verify --timeout 5s` was 5 ms. Now these values give the error `--port expects a number, got '14400abc'`. `stop`, `restart`, `status`, `doctor`, `open` and `computer` also give this error. Before, they used the default port, so `reticle stop --port 80abc` stopped the daemon on port 4400.
