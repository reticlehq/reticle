import { ReticleStorageKey } from '@/storage-keys.js';

/**
 * Spotlight: one line beside the agent's pointer for Reticle's own news, and a slot the platform
 * may fill with a sponsored line (design system, Spotlight).
 *
 * The pointer is the most seen place on the screen, so the rules are strict and live here, in one
 * pure function the tests drive:
 * - Reticle's own lines speak only when nothing else does: the agent has been working 8 s, or the
 *   run ended. Never while a step runs or answers, never while paused or lost.
 * - A sponsored line may show beside a step (founder decision, 2026-12-02), but never while paused
 *   or lost.
 * - Nothing shows over an ask card, a secret, the takeover card, or in Presenting (`blocked`).
 * - One line per run, three per day; a line closed with × never comes back, and what is new and
 *   each tip are said once (the caller adds them to `dismissed` when they show).
 *
 * The OSS never chooses a sponsored line or a team line. The platform pushes them on the impact
 * snapshot (`spotlight`), and this file only decides when they may show.
 */

export const SpotlightKind = {
  LIMIT: 'limit',
  IMPACT: 'impact',
  TEAM: 'team',
  NEW: 'new',
  TIP: 'tip',
  MEMORY: 'memory',
  SPONSORED: 'sponsored',
} as const;
export type SpotlightKind = (typeof SpotlightKind)[keyof typeof SpotlightKind];

export const SPOTLIGHT_LIMITS = {
  /** The design's "Working after 8 s". */
  QUIET_MS: 8000,
  PER_DAY: 3,
  /** A limit is "near" at this many left or fewer, or a tenth of the limit, whichever is larger. */
  NEAR_LIMIT_LEFT: 2,
} as const;

/**
 * The order own lines are preferred in: a real limit first, then what this run saved (it is about
 * this run, and said once), then the month, the team, what is new, and a tip last.
 */
const OWN_ORDER: readonly SpotlightKind[] = [
  SpotlightKind.LIMIT,
  SpotlightKind.MEMORY,
  SpotlightKind.IMPACT,
  SpotlightKind.TEAM,
  SpotlightKind.NEW,
  SpotlightKind.TIP,
];

export interface SpotlightCandidate {
  kind: SpotlightKind;
  /** Stable per message, so a line closed with × is not shown again. */
  id: string;
  text: string;
  sub?: string | undefined;
  url?: string | undefined;
}

/** What the tip shows now, and what has been shown, at the moment a line could appear. */
export interface SpotlightMoment {
  /** The pointer tip's tone, or undefined when it shows nothing. */
  tone: string | undefined;
  /** How long the agent has been quiet. */
  quietMs: number;
  /** An ask card, a secret, the takeover card, or Presenting is on screen. */
  blocked: boolean;
  shownThisRun: boolean;
  shownToday: number;
  /** Ids the person closed with ×. */
  dismissed: readonly string[];
}

const OWN_TONES_AT_END = new Set(['done']);
const SPONSORED_TONES = new Set(['act', 'ok', 'fail', 'work', 'done']);

/** Whether a line on screen may stay at this tone: an own line leaves when the next step starts. */
export function spotlightMayStay(kind: SpotlightKind, tone: string): boolean {
  if (SpotlightKind.SPONSORED === kind) {
    return SPONSORED_TONES.has(tone);
  }
  return 'work' === tone || OWN_TONES_AT_END.has(tone);
}

/** The one line to show now, or undefined. Pure: the caller keeps the counts. */
export function pickSpotlight(
  candidates: readonly SpotlightCandidate[],
  at: SpotlightMoment,
): SpotlightCandidate | undefined {
  if (at.blocked || at.shownThisRun || at.shownToday >= SPOTLIGHT_LIMITS.PER_DAY) {
    return undefined;
  }
  const open = candidates.filter((c) => !at.dismissed.includes(c.id));
  const ownMayShow =
    ('work' === at.tone && at.quietMs >= SPOTLIGHT_LIMITS.QUIET_MS) ||
    (at.tone !== undefined && OWN_TONES_AT_END.has(at.tone));
  if (ownMayShow) {
    for (const kind of OWN_ORDER) {
      const line = open.find((c) => kind === c.kind);
      if (line !== undefined) {
        return line;
      }
    }
  }
  if (at.tone !== undefined && SPONSORED_TONES.has(at.tone)) {
    return open.find((c) => SpotlightKind.SPONSORED === c.kind);
  }
  return undefined;
}

/** A line the platform pushed: a team line or a sponsored line. */
export interface PushedSpotlight {
  kind: string;
  id: string;
  text: string;
  sub?: string | undefined;
  url?: string | undefined;
}

export interface SpotlightSources {
  now: number;
  /** The project's impact days (`YYYY-MM-DD`, local), from the impact snapshot. */
  days: readonly { date: string; counts: { failed: number } }[];
  credits?: { used: number; limit: number };
  pushed?: readonly PushedSpotlight[];
  /** This SDK's release: what is new is said once per release. */
  version?: string;
  /** A flow saved during this run (it appeared after the page's first flow list). */
  saved?: string;
}

/** What is new in this release, said once. Change it with each release that has news. */
const WHATS_NEW = 'New: your agent can ask you a question right here, beside its pointer';

/** One feature a person may not have used yet. Each is said once. */
const TIPS: readonly { id: string; text: string }[] = [
  { id: 'tip-takeover', text: 'Tip: click the page while the agent works, and it waits for you' },
  { id: 'tip-note', text: 'Tip: write to the agent from this panel; it reads it on its next step' },
  { id: 'tip-pause', text: 'Tip: Pause in the HUD stops the agent until you resume' },
];

const PUSHED_KINDS: ReadonlySet<string> = new Set([SpotlightKind.TEAM, SpotlightKind.SPONSORED]);

const WORDS = {
  // Failed checks, not bugs: an agent that checks unfinished work, a flaky check and a wrong check
  // all fail too, and nothing on the page can tell those from a real break. So the line says what
  // was counted, and that the agent saw each one.
  impact: (n: number) =>
    `${String(n)} failed check${1 === n ? '' : 's'} this month, each one seen by your agent`,
  limit: (left: number, limit: number) =>
    `${String(left)} of ${String(limit)} Harness runs left this month`,
  LIMIT_SUB: 'Upgrade keeps it going',
  saved: (flow: string) => `Saved as flow ${flow}`,
  SAVED_SUB: 'Your agent replays it after a change',
} as const;

/** The lines this page can say now, from what it already knows. Order does not matter. */
export function spotlightCandidates(from: SpotlightSources): SpotlightCandidate[] {
  const memory: SpotlightCandidate[] =
    from.saved === undefined
      ? []
      : [
          {
            kind: SpotlightKind.MEMORY,
            id: `memory-${from.saved.slice(0, 64)}`,
            text: WORDS.saved(from.saved),
            sub: WORDS.SAVED_SUB,
          },
        ];
  return [...memory, ...ownAndPushed(from)];
}

function ownAndPushed(from: SpotlightSources): SpotlightCandidate[] {
  const lines: SpotlightCandidate[] = [];
  const today = new Date(from.now);
  const month = `${String(today.getFullYear())}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const caught = from.days
    .filter((d) => d.date.startsWith(month))
    .reduce((n, d) => n + d.counts.failed, 0);
  if (0 < caught) {
    lines.push({ kind: SpotlightKind.IMPACT, id: `impact-${month}`, text: WORDS.impact(caught) });
  }
  const credits = from.credits;
  if (credits !== undefined && 0 < credits.limit) {
    const left = Math.max(0, credits.limit - credits.used);
    const near = Math.max(SPOTLIGHT_LIMITS.NEAR_LIMIT_LEFT, Math.floor(credits.limit / 10));
    if (left <= near) {
      lines.push({
        kind: SpotlightKind.LIMIT,
        id: `limit-${month}-${String(left)}`,
        text: WORDS.limit(left, credits.limit),
        sub: WORDS.LIMIT_SUB,
      });
    }
  }
  if (from.version !== undefined) {
    lines.push({ kind: SpotlightKind.NEW, id: `new-${from.version}`, text: WHATS_NEW });
  }
  for (const tip of TIPS) {
    lines.push({ kind: SpotlightKind.TIP, id: tip.id, text: tip.text });
  }
  for (const p of from.pushed ?? []) {
    if (PUSHED_KINDS.has(p.kind)) {
      lines.push({
        kind: p.kind as SpotlightKind,
        id: p.id,
        text: p.text,
        ...(p.sub === undefined ? {} : { sub: p.sub }),
        ...(p.url === undefined ? {} : { url: p.url }),
      });
    }
  }
  return lines;
}

/** Where the slot keeps its memory. The page's localStorage; tests give their own. */
export interface SpotlightStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

interface Memory {
  /** `YYYY-MM-DD` of `count`. */
  day: string;
  count: number;
  /** Ids closed with ×, and what is new and each tip once said. */
  done: string[];
}

const MEMORY_KEY = ReticleStorageKey.SPOTLIGHT;
/** Kinds said once and then not again (an impact line comes back next month with a new id). */
const ONCE: ReadonlySet<SpotlightKind> = new Set([
  SpotlightKind.NEW,
  SpotlightKind.TIP,
  SpotlightKind.MEMORY,
  SpotlightKind.IMPACT,
  SpotlightKind.LIMIT,
  SpotlightKind.TEAM,
  SpotlightKind.SPONSORED,
]);
const MAX_REMEMBERED = 200;

const browserStore: SpotlightStore = {
  get: (k) => window.localStorage.getItem(k),
  set: (k, v) => {
    window.localStorage.setItem(k, v);
  },
};

/** The counts and memory behind `pickSpotlight`: one per run, three per day, × never comes back. */
export class SpotlightSlot {
  readonly #store: SpotlightStore;
  readonly #now: () => number;
  #sources: Omit<SpotlightSources, 'now'> = { days: [] };
  #shownThisRun = false;
  #knownFlows: Set<string> | undefined;
  #saved: string | undefined;

  constructor(options: { store?: SpotlightStore; now: () => number }) {
    this.#store = options.store ?? browserStore;
    this.#now = options.now;
  }

  setSources(sources: Omit<SpotlightSources, 'now'>): void {
    this.#sources = sources;
  }

  /**
   * The project's flow names now (the HUD's flow list). The first list a page gets is what was
   * already saved; a name that appears after it was saved during this run, so Spotlight can say so.
   */
  flowsNow(names: readonly string[]): void {
    const known = this.#knownFlows;
    if (known !== undefined) {
      const fresh = names.find((name) => !known.has(name));
      if (fresh !== undefined) {
        this.#saved = fresh;
      }
    }
    this.#knownFlows = new Set(names);
  }

  newRun(): void {
    this.#shownThisRun = false;
  }

  /** The line to show now, recorded as shown, or undefined. */
  consider(at: {
    tone: string | undefined;
    quietMs: number;
    blocked: boolean;
    /** The person turned sponsored lines on (Settings). Off by default: none is offered. */
    sponsored?: boolean;
  }): SpotlightCandidate | undefined {
    const memory = this.#read();
    const saved = this.#saved === undefined ? {} : { saved: this.#saved };
    const candidates = spotlightCandidates({ now: this.#now(), ...this.#sources, ...saved }).filter(
      (c) => true === at.sponsored || SpotlightKind.SPONSORED !== c.kind,
    );
    const line = pickSpotlight(candidates, {
      ...at,
      shownThisRun: this.#shownThisRun,
      shownToday: memory.count,
      dismissed: memory.done,
    });
    if (line === undefined) {
      return undefined;
    }
    this.#shownThisRun = true;
    this.#write({
      day: memory.day,
      count: memory.count + 1,
      done: ONCE.has(line.kind) ? [...memory.done, line.id].slice(-MAX_REMEMBERED) : memory.done,
    });
    return line;
  }

  /** The person closed the line with ×: it never comes back. */
  close(id: string): void {
    const memory = this.#read();
    if (!memory.done.includes(id)) {
      this.#write({ ...memory, done: [...memory.done, id].slice(-MAX_REMEMBERED) });
    }
  }

  #today(): string {
    const d = new Date(this.#now());
    return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  #read(): Memory {
    const today = this.#today();
    try {
      const raw: unknown = JSON.parse(this.#store.get(MEMORY_KEY) ?? 'null');
      if (null !== raw && 'object' === typeof raw) {
        const m = raw as Partial<Memory>;
        const done = Array.isArray(m.done)
          ? m.done.filter((x): x is string => 'string' === typeof x)
          : [];
        const count = today === m.day && 'number' === typeof m.count ? m.count : 0;
        return { day: today, count, done };
      }
    } catch {
      // No storage (a private window, a blocked origin): every page starts fresh, which is safe.
    }
    return { day: today, count: 0, done: [] };
  }

  #write(memory: Memory): void {
    try {
      this.#store.set(MEMORY_KEY, JSON.stringify(memory));
    } catch {
      // As above: without storage the limits hold for this page only.
    }
  }
}
