### Fixed

- **`@reticlehq/computer` — an agent's ask now shows on the macOS HUD.** During a desktop run, an ask from `reticle_session { action: "yield", ask }` was refused by the computer realm, so no card showed and the agent waited for an answer that could not come. The macOS HUD now draws the same ask card as a page, at the agent's pointer, and the person's answer goes back to the agent. A secret ask asks the person to type it into the app, and the agent learns only that it was typed.
