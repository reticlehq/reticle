### Changed

- **`@reticlehq/computer` — `window` with `arrange: "restore"` keeps full screen.** Before, `restore` took a window out of full screen. An agent used it to bring an application here from another Space, so Dia left full screen each time. Now `restore` undoes a minimize, and brings a window in full screen to the front in full screen. To leave full screen, ask for a layout: `zoom`, `left`, `right` or a `frame`. Each one leaves full screen first.

### Fixed

- **`@reticlehq/computer` — a click under an overlay that lets clicks through could not be sent.** An assistant window that only draws (for example a pointer companion) answers the system hit test, so the realm refused the click as covered. The recovery said to pass `allowOccluded: true`, but the computer realm did not read it. Now it does, on macOS, Windows and Linux, and the refusal says when to use it. On macOS it never clicks through a normal window of another application (layer 0), because the real pointer would click that window.
- **`@reticlehq/server` — `reticle_open_realm` said "call again with launch: true" for every join error.** It now says it only when the application is not open.
- **`@reticlehq/server` — `reticle_open_realm` failed in the Reticle repository with "reticle-computer: command not found".** It now runs the computer realm of the workspace when that has the same version. A published install still uses `npx`.
