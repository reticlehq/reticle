### Fixed

- **`@reticlehq/server` — the Harness looked for a goal on routes of another site.** One project kept one Harness map, so a project that drives several sites (Reticle Desktop runs every task in one) mixed their routes. The hunt for a goal on one site then opened paths of another site on its host, such as Wikipedia's `/w/index.php` on a shop. The map is now one file for each origin (`harness-map-<origin hash>.json`). A page with no origin keeps the old single file.
