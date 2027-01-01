// The IMPACT push: one account and project snapshot, painted everywhere it shows at once.
import type { HarnessDrive } from '@reticlehq/core';
import type { parseImpactSnapshot } from './chrome/presenter-report-copy.js';
import { platformDetails } from './presenter-account.js';
import { claimLog } from './chrome/log-memory.js';
import type { HudShell } from './presenter-shell.js';
import type { PointerTip } from './ask/pointer-tip.js';

type ImpactSnapshot = NonNullable<ReturnType<typeof parseImpactSnapshot>>;

export interface ImpactHost {
  shell: HudShell;
  tip: PointerTip;
  sdkVersion: string | undefined;
  paintHarnessRun(drive: HarnessDrive | undefined): void;
  clearRunLog(): void;
}

/** Paint one snapshot on every surface that shows it, so no two of them describe different moments. */
export function applyImpact(snapshot: ImpactSnapshot, host: ImpactHost): void {
  const { shell, tip } = host;
  shell.report.setSnapshot(snapshot);
  // The toolbar capsule too, from the same push. Signing in happens in a terminal while this
  // page stays open, so the chrome has to learn about it from the next snapshot rather than
  // from the mount it missed.
  // The menu's detail rows come from the SAME snapshot as the avatar, so the two can never
  // describe different moments. Project counts, not machine-wide: the question the menu answers
  // is "what has happened HERE".
  shell.paintNotices(snapshot.notices);
  // Same snapshot, same moment: the switch cannot disagree with the card above it.
  shell.paintHarness(snapshot.harnessConfig);
  shell.paintHarnessDrive(snapshot.harnessDrive, snapshot.lastDrive);
  host.paintHarnessRun(snapshot.harnessDrive);
  shell.paintAgent(snapshot.agent);
  tip.agents(snapshot.agent?.agents.length);
  tip.spotlightFrom(snapshot.project, snapshot.spotlight, host.sdkVersion);
  shell.paintImpact(snapshot.project.counts.verdicts);
  const owner = true === snapshot.account?.signedIn ? snapshot.account.email : undefined;
  if (claimLog(owner)) {
    host.clearRunLog();
  }
  shell.paintAccount(snapshot.account, snapshot.dashboardUrl, {
    projectName: snapshot.projectName,
    dashboardUrl: snapshot.dashboardUrl,
    verdicts: snapshot.project.counts.verdicts,
    defects: snapshot.project.counts.failed,
    ...platformDetails(snapshot.harnessConfig, snapshot.sync),
  });
}
