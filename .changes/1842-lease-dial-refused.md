### Fixed

- **`@reticlehq/core`, `@reticlehq/server` — a lease whose page dialled and was refused said the SDK never dialled.** The hint named the refusal, but `notReadyReason` said `sdk_never_dialled`, so the agent checked the install. `notReadyReason` now says `sdk_dial_refused`, and the hint still gives the cause. A refusal from an earlier call does not count. A wait with no dial still says `sdk_never_dialled`. See [#1842](https://github.com/reticlehq/reticle/issues/1842).
