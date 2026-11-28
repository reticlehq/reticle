### Fixed

- **The computer realm uses the Mac programs in the npm package.** npm gives each file the time it wrote it, so the shipped `reticle-ax` looked older than its source. The realm then built it again with `swiftc`, which took about 5 seconds on each new install. On a Mac with no Swift compiler, the realm did not start. Now an installed package uses its shipped programs, and only a checkout builds them again.
