### Fixed

- **`@reticlehq/server` — a Harness drive broke when the platform restarted during it.** The daemon asked for the next turn once more at once after a network failure. A platform that restarts (a deploy) is down for some seconds, so the second ask failed too, and the drive ended as broken with "fetch failed". A network failure is now asked again after 1, 3 and 8 seconds. A refusal from the platform is an answer and is not asked again.
