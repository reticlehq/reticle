/**
 * What the control panel knows beyond the run: the project's impact, the account, the Harness, and
 * the saved flows. From the daemon's own pushes (IMPACT, FLOWS), the same ones the page HUD read,
 * so the panel shows what the old HUD showed. Pure.
 */
import { buildShareText, parseImpactSnapshot } from '../presenter/chrome/presenter-report-copy.js';
import { isSafeDashboardUrl } from '../presenter/chrome/presenter-safe-html.js';

/** Days of the impact chart: two weeks, as on the mock's Impact tab. */
export const IMPACT_DAYS = 14;
/** Defects listed under "Broke most". */
export const IMPACT_DEFECTS = 3;

export interface ImpactDayView {
  date: string;
  passed: number;
  failed: number;
}

export interface ImpactView {
  projectName?: string;
  passed: number;
  failed: number;
  unknown: number;
  days: ImpactDayView[];
  defects: { title: string; source?: string }[];
  account?: { signedIn: boolean; who?: string };
  /** The Harness: Reticle's own agent. Absent when the platform said nothing about it. */
  harness?: { enabled: boolean; entitled: boolean };
  /** The coding agents connected now. Absent when the daemon said nothing about them. */
  agents?: string[];
  /** This project on the dashboard, once a repo is linked. Only a dashboard address. */
  dashboardUrl?: string;
  /** What Share posts about this project. Absent: no Share. */
  shareText?: string;
}

export interface FlowView {
  name: string;
}

/** The IMPACT push's snapshot as the panel shows it, or undefined when it is not a snapshot. */
export function impactViewFrom(value: unknown): ImpactView | undefined {
  const s = parseImpactSnapshot(value);
  if (s === undefined) {
    return undefined;
  }
  const counts = s.project.counts;
  const account = s.account;
  const who = account?.email ?? account?.org;
  return {
    ...(s.projectName === undefined ? {} : { projectName: s.projectName }),
    passed: counts.passed,
    failed: counts.failed,
    unknown: counts.unknown,
    days: s.project.days
      .slice(-IMPACT_DAYS)
      .map((d) => ({ date: d.date, passed: d.counts.passed, failed: d.counts.failed })),
    defects: s.project.defects.slice(0, IMPACT_DEFECTS).map((d) => ({
      title: d.title,
      ...(d.source === undefined ? {} : { source: d.source }),
    })),
    ...(account === undefined
      ? {}
      : { account: { signedIn: account.signedIn, ...(who === undefined ? {} : { who }) } }),
    ...(s.harnessConfig === undefined
      ? {}
      : {
          harness: {
            enabled: s.harnessConfig.harnessEnabled,
            entitled: s.harnessConfig.harnessEntitled,
          },
        }),
    ...(s.agent === undefined ? {} : { agents: [...s.agent.agents] }),
    ...(s.dashboardUrl !== undefined && isSafeDashboardUrl(s.dashboardUrl)
      ? { dashboardUrl: s.dashboardUrl }
      : {}),
    shareText: buildShareText(s.project, s.projectName),
  };
}

/** The FLOWS push's list: a name or an object with one. Anything else is left out. */
export function flowsFrom(value: unknown): FlowView[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: FlowView[] = [];
  for (const f of value) {
    if ('string' === typeof f && 0 < f.length) {
      out.push({ name: f });
    } else if ('object' === typeof f && f !== null) {
      const name = (f as Record<string, unknown>)['name'];
      if ('string' === typeof name && 0 < name.length) {
        out.push({ name });
      }
    }
  }
  return out;
}
