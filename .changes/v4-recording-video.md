### Added

- **`@reticlehq/server` — a recording also makes `recording.mp4` when `ffmpeg` is installed.** Each frame shows until the next one was taken, so the video plays at the speed of the run. `ffmpeg` is optional: without it, release answers `videoSkipped` with the reason, and the frames and manifest are complete.
