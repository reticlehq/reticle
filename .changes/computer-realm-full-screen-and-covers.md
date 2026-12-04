### Changed

- **`@reticlehq/computer` — `window` with `arrange: "restore"` keeps full screen.** Before, `restore` took a window out of full screen. An agent used it to bring an application here from another Space, so Dia left full screen each time. Now `restore` undoes a minimize, and brings a window in full screen to the front in full screen. To leave full screen, ask for a layout: `zoom`, `left`, `right` or a `frame`. Each one leaves full screen first.

### Fixed

- **`@reticlehq/computer` — a click under an overlay that lets clicks through could not be sent.** An assistant window that only draws (for example a pointer companion) answers the system hit test, so the realm refused the click as covered. The recovery said to pass `allowOccluded: true`, but the computer realm did not read it. Now it does on macOS, and the refusal says when to use it. It never clicks through a normal window of another application (layer 0), because the real pointer would click that window.
- **`@reticlehq/server` — `reticle_open_realm` said "call again with launch: true" for every join error.** It now says it only when the application is not open.
- **`@reticlehq/server` — `reticle_open_realm` failed in the Reticle repository with "reticle-computer: command not found".** It now runs the computer realm of the workspace when that has the same version. A published install still uses `npx`.
- **`@reticlehq/computer` — Stop in Reticle's window locked the person out of every later join.** Stop wrote `~/.reticle/computer.stopped`, and no application was joined until somebody deleted that hidden file in a terminal. The window closed with the Stop, so nothing on the screen said how to undo it. Stop now ends the task in progress and frees the pointer, and blocks nothing after it. A stop file from 4.0.0 is removed at the next join.
- **`@reticlehq/computer` — `restore` read the wrong window of an application.** After it brought the windows from another Space, it took the first one. Dia's first window is a strip at the top of the screen, so `restore` reported that strip. It now takes the main window.
