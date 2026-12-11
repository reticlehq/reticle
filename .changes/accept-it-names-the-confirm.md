### Fixed

- **`@reticlehq/server` — the Harness declined a confirm the task said to accept.** A task such as `Click "Click for JS Confirm", accept it, and check …` asks for a yes to that confirm, but only "accept the dialog" (or "click OK") was read as one. Every `confirm()` was answered no, and the drive pressed the button until it ran out of steps. Now "accept it", "accept that" or "accept this" is a yes when the same sentence names the confirm, alert, dialog, prompt or pop-up before it. "Do not accept it" is still a no, and "accept it" in a sentence that names no dialog is not a yes.
