/**
 * A flow call the agent made, as one check of the session it made it from. Recorded at the tool and
 * not by the replay: a parallel suite replays on leased tabs, and a person can replay from the page.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { asString } from '@reticlehq/core';
import { trackTabVerdict } from '@/surface/tools/reticle-result.js';
import type { ToolDef, ToolDeps } from '@/surface/tools/tool-kit.js';

/** Set while a flow check runs, so a suite inside `verify change` records nothing of its own. */
const inside = new AsyncLocalStorage<true>();

/** `tool`, recording `effectOf` each answer. A session end waits for it, as for any verdict. */
export function flowCheck<R>(
  effectOf: (result: R, args: Record<string, unknown>) => object | undefined,
  tool: ToolDef,
): ToolDef {
  return {
    ...tool,
    handler: (deps, args, call) => {
      const run = async (): Promise<R> => (await tool.handler(deps, args, call)) as R;
      if (true === inside.getStore()) {
        return run();
      }
      // Chosen before the call: the focused tab can change while a suite runs.
      const tab = tabOf(deps, asString(args['sessionId']));
      const running = inside.run(true, run);
      if (tab === undefined) {
        return running;
      }
      const recorded = running.then(async (result) => {
        const effect = effectOf(result, args);
        if (effect !== undefined) {
          // A tab still reloading after the last flow does not resolve: the old one writes the
          // same journal, and is flushed so an end that follows reads the record.
          const now = tabOf(deps, tab.id) ?? tab;
          now.recordAction?.(tool.name, {}, effect);
          await now.flushJournal?.();
        }
        return result;
      });
      return trackTabVerdict(tab.id, recorded);
    },
  };
}

/** The tab, or undefined when there is no one tab to record on. */
function tabOf(deps: ToolDeps, sessionId: string | undefined) {
  try {
    return deps.sessions.resolve(sessionId);
  } catch {
    return undefined;
  }
}
