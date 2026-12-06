### Fixed

- **`@reticlehq/computer` — the terminal realm did not see a Python program's output.** On a pipe, Python holds its output in a buffer until the buffer is full or the program ends. `python3 -m http.server` served pages, but its "Serving HTTP" line never reached the realm, and an assert on the line said "no". The terminal realm now starts each command with `PYTHONUNBUFFERED=1`, so each line arrives at once.
