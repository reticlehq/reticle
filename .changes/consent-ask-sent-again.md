### Fixed

- **`@reticlehq/server`: an unanswered "may an agent open this app?" question is sent again to a reader that came later.** The engine asks the person once, and an open waits on that question until it is answered. A panel that started reading after the question (Reticle Desktop reads at the start of each task) never saw it, so the open waited on a question that nothing showed. Each open that waits now sends the same question again, with the same `askId`. The person is still asked once.
