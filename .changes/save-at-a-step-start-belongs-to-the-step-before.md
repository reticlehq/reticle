### Fixed

- **`@reticlehq/engine` — a step that saved twice could read as one save in each of two steps.** In a sequence, the check that finds a double submit gives each landed write to the step that started before it. A write in the same millisecond as the next step's start went to the next step, so `[2, 0]` read as `[1, 1]` and the double submit was missed. A write at a step's exact start now belongs to the step before, because a step's own write needs a full round trip after its command. (#2804)
