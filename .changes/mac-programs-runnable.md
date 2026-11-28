### Fixed

- **The computer realm starts on a Mac from the npm package.** In 3.11.0 the package held `reticle-ax` and `reticle-hud` without the execute bit, because pnpm keeps that bit only for `bin` files. The realm could not start its helper (`EACCES`). Now `reticle-computer` gives each program the bit before it starts it.
