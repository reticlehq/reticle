### Fixed

- **`@reticlehq/server`: a refused app or command says which kind to allow in Reticle Desktop.** `reticle_open_realm` refused an unlisted app or program and sent the person to "Settings, Permissions, Apps and commands". That form asks for App or Command, and the message did not say which. A program allowed as an app still failed. The refusal for an app now says "choose App", and the refusal for a program now names the Desktop setting and says "choose Command".
