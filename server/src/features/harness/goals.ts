/**
 * The goals a drive was asked to prove, and whether it did.
 *
 * A drive asked to "check that "Ada Lovelace" and "Grace Hopper" are listed" replayed old journeys,
 * dismissed a reminder and reported `finished` without looking for either name (#1316). The driver's
 * word for it is not evidence, so after every drive the harness checks each goal itself, with the
 * same assert any agent would make, and reports one verdict per goal.
 */
import {
  ElementState,
  PredicateKind,
  QueryBy,
  ReticleTool,
  Verified,
  VerifiedReason,
  asRecord,
} from '@reticlehq/core';

/** More than this and the persona is a document, not a set of goals. */
const MAX_GOALS = 10;
const MAX_GOAL_LENGTH = 200;

/**
 * A string the persona quoted: "straight" or “curly”. Single quotes are apostrophes too often.
 *
 * A straight quote opens only after a space, a bracket or the start, and closes only before one or
 * before sentence punctuation, so a goal that quotes text with quotes in it — the issue title
 * `"Check failed: an element matching {"testid":"pay"}"` — stays one goal. Matching any `"` split
 * that title into `{`, `:` and `}`, and graded the fragments.
 */
// Mixed pairs too: macOS makes the first `"` typed in a WebKit text area a curly one.
const QUOTED =
  /(?<![^\s([])"([^\n]{1,200}?)"(?![^\s.,;!?)\]])|“([^”"\n]{1,200})[”"]|"([^"”\n]{1,200})”/g;

/**
 * A negation in the same clause just before a quote: "must not show "payments"". The window stops
 * at the previous quote or clause end, so `doesn't show "X" until you click "Y"` negates X only. A
 * comma ends the clause too: "place the order without the coupon, ending on "Order confirmed"" read
 * its end as text that must be absent, and the journey failed with no goal to reach.
 */
const NEGATED_BEFORE = /(?:\b(?:not|never|no|nor|without|no longer)|n't)\b[^"“”.,;!?]{0,40}$/i;

/**
 * A check that quotes nothing: "check that the page says <text>", "verify the list shows <text>".
 * Group 1 is the clause up to the verb (it can negate); group 2 is the text, up to the end of its
 * sentence, a ";" or ",", or an "and"/"then" that starts the next step. Read only when the persona
 * quotes nothing: "the button that says Next" has no check word, so it names a control, not a goal.
 */
const UNQUOTED_CHECK =
  /\b(?:check|verify|confirm|make sure|ensure)\b([^.;!?"“”]{0,60}?)\b(?:say|show|display|read|contain)s?\s+([^\n"“”]{1,200}?)\s*(?=[.!?](?:\s|$)|[;,]\s|\s(?:and|then)\s|$)/gi;

/**
 * A verb that acts on a control, just before a quote: `click "Click for JS Confirm"`, `press the
 * "Save" button`. The quote names the control, not the end state. A long task graded its button as
 * a goal: it was on the page before the drive started, so it read "already true" and nothing was
 * proved. A quote the task opens (`open the tag "love"`) names a thing to open, not an end, too.
 */
const CONTROL_BEFORE =
  /\b(?:(?:click|press|tap|hit|push|select|choose)(?:\s+(?:on|the|a))*|(?:open|go to|visit)(?:\s+(?:the|a|an))?(?:\s+[a-z]+){0,2}?)\s*$/i;

/**
 * A quote that names a kind of control: `two "Delete" buttons`. With a count before it, the persona
 * asks how many there are, not for a text. A long task's "exactly two "Delete" buttons are left"
 * passed because the word "Delete" was on the page.
 */
const CONTROL_NOUN_AFTER =
  /^\s*(?:buttons?|links?|tabs?|checkbox(?:es)?|fields?|rows?|options?|items?)\b/i;
const COUNT_BEFORE =
  /\b(?:exactly|only|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b[^"“”.,;]{0,20}$/i;

/** One goal: text the page must show, or — when the persona negated it — must not. */
export interface Goal {
  text: string;
  /** The persona said the page must NOT show it: an absence goal, graded by asserting it is not there. */
  absent?: true;
  /** The persona named where it stands: `the first row is "Bach"`. Checked in that item only. */
  position?: Position;
  /** The persona said a field holds it: `the field holds "42"`. Checked as the field's value. */
  field?: true;
  /**
   * For a short number: the words just before it (`the cart badge shows "1"` → cart, badge). The
   * number also counts inside a name that holds one of them ("Cart, 1 items").
   */
  near?: string[];
}

/** `the field holds`, `the search box shows`: a value in a field, which no text check can read. */
const FIELD_BEFORE =
  /\b(?:field|box|input|textbox)\s+(?:now\s+)?(?:holds|has|contains|shows|reads|says)\s*$/i;
/** The roles a field a person types into has in a page read. */
const FIELD_ROLES = ['textbox', 'spinbutton', 'searchbox', 'combobox'] as const;

type Position = 'first' | 'last';

/**
 * `the first row of the first table is "Bach"`, `the last item is "Zed"`. The words between the
 * position and the verb name the list; "and", "then", "check" and "that" end the phrase, so "log in
 * first and check that the page shows" names no position.
 */
const POSITION_BEFORE =
  /\b(first|top|last|bottom)\b(?:\s+(?!and\b|then\b|check\b|that\b)[\w-]+){0,6}\s+(?:is|are|shows|reads|says)\s*$/i;

function positionIn(before: string): Position | undefined {
  const word = POSITION_BEFORE.exec(before)?.[1]?.toLowerCase();
  if (word === undefined) {
    return undefined;
  }
  return 'first' === word || 'top' === word ? 'first' : 'last';
}

const TREE_LINE = /^(\s*)- (\w+)(.*)$/;

/** The words a tree line names, between its quotes. */
const nameOf = (line: string): string => /"([^"]*)"/.exec(line)?.[1] ?? '';
/** Two words that start a name: "View details" of "View details for Sauce Labs Onesie". */
const leadOf = (line: string): string => nameOf(line).split(/\s+/).slice(0, 2).join(' ');

/**
 * The first (or last) item of the list that holds `text` in a page read: from the text's own line up,
 * the nearest line that has same-role siblings under one parent. Where two or more siblings share the
 * first words of its name ("View details for ..."), only those are the list, so a flat product list
 * is not mixed with its "Add to cart" buttons. A table's header row is in its own row group.
 * Undefined when no list holds the text.
 */
export function positionItem(
  tree: string,
  text: string,
  position: Position,
): { line: string } | undefined {
  const lines = tree.split('\n').flatMap((line) => {
    const m = TREE_LINE.exec(line);
    return null === m ? [] : [{ indent: m[1]?.length ?? 0, role: m[2] ?? '', line }];
  });
  let at = lines.findIndex((l) => nameOf(l.line).includes(text));
  while (0 <= at) {
    const node = lines[at];
    if (node === undefined) {
      return undefined;
    }
    let parent = at - 1;
    while (0 <= parent && (lines[parent]?.indent ?? 0) >= node.indent) {
      parent -= 1;
    }
    const end = lines.findIndex((l, i) => i > parent && l.indent <= (lines[parent]?.indent ?? -1));
    const sameRole = lines
      .slice(parent + 1, -1 === end ? lines.length : end)
      .filter((l) => l.indent === node.indent && l.role === node.role);
    const lead = leadOf(node.line);
    const sameLead = sameRole.filter((l) => 0 < lead.length && leadOf(l.line) === lead);
    const siblings = 2 <= sameLead.length ? sameLead : sameRole;
    const item = 'first' === position ? siblings[0] : siblings.at(-1);
    if (2 <= siblings.length && item !== undefined) {
      return { line: item.line };
    }
    at = parent;
  }
  return undefined;
}

export interface GoalCheck {
  /** The text that had to be on the page (or, for an absence goal, not on it). */
  text: string;
  /** Set for an absence goal. */
  absent?: true;
  /** The engine's verdict on it: only `yes` is proved. */
  verified: string;
  /** Why it was not checked, when it was not. */
  reason?: string;
}

/** Said of a goal the page showed before the drive did anything. */
const ALREADY_SHOWN = `${VerifiedReason.ALREADY_TRUE}: it was on the page before the drive started, so seeing it proves nothing`;

/**
 * Said of a goal the page the drive ended on never showed, even scrolled. Undecided, never `no`: the
 * drive may not have reached the page that shows it, and a "no" there blamed the app for where the
 * Harness stopped.
 */
const NOT_REACHED = `${VerifiedReason.INCONCLUSIVE}: not on the page the drive ended on, even scrolled; the drive may not have reached the page that shows it`;

/** Said of a goal the page showed when looked at, which the text check nonetheless did not find. */
const SHOWN_NOT_HELD = `${VerifiedReason.INCONCLUSIVE}: shown on the page when looked at, but the text check did not find it (a field's value, or text it cannot read)`;

/** Said of a position goal when no list on the page holds its text. */
const POSITION_UNCHECKED = `${VerifiedReason.INCONCLUSIVE}: the goal names a position, and no list on the page holds the text, so its position was not checked`;

/** Said of an absence goal beside a goal the drive never reached: absent from the wrong page proves nothing. */
const ABSENCE_UNREACHED = `${VerifiedReason.INCONCLUSIVE}: the drive did not reach the page it ends on, so its absence there proves nothing`;

/** How the snapshot and the element reader end a text they cut short. */
const CUT = '…';
const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * Whether `shown` — one element's text, maybe cut short with "…" — is text the Harness wrote itself
 * rather than the app: one of `own` (its journey, the names of the plan and the flows it saved), in
 * full or cut short, holding `goal`. A Harness asked to rename a plan stopped on the /plans list and
 * was graded PROVED on every quote: the plan it had just saved was named after the journey, and the
 * journey quoted them all. An element showing exactly the goal is the app's, whoever else wrote it.
 */
export function writtenByHarness(shown: string, goal: string, own: readonly string[]): boolean {
  const full = collapse(shown);
  const cut = full.endsWith(CUT);
  const text = cut ? full.slice(0, -CUT.length).trimEnd() : full;
  const wanted = collapse(goal);
  if (text.length <= wanted.length) {
    return false;
  }
  return own.some((o) => {
    const mine = collapse(o);
    if (0 === mine.length || !mine.includes(wanted)) {
      return false;
    }
    if (cut && mine.startsWith(text)) {
      return true;
    }
    // Its own text first ("<journey> and 5 more"): what follows it is not the Harness's.
    return text.startsWith(mine) && !text.slice(mine.length).includes(wanted);
  });
}

/** A goal that is a number of one to three digits: "the cart badge shows "2"". */
const SHORT_NUMBER = /^\d{1,3}$/;

/**
 * The page shows `number` as a whole text: an element whose quoted text is that number and nothing
 * else. Seen on a held-out task: a badge goal of "2" passed on "$29.99", with one item in the cart.
 */
function numberAlone(page: string, number: string, near: readonly string[] = []): boolean {
  // The number as a word of its own: not a part of "$29.99", "1.5" or "12".
  const word = new RegExp(`(?:^|[\\s(,])${number}(?=[\\s),]|$)`);
  return page.split('\n').some((line) => {
    if (line.includes(`"${number}"`)) {
      return true;
    }
    const name = /"([^"]*)"/.exec(line)?.[1]?.toLowerCase();
    return name !== undefined && word.test(name) && near.some((w) => name.includes(w));
  });
}

/** Words before a quoted goal that say nothing about where it shows. */
const NOT_NEAR =
  /^(?:the|an?|that|check|shows|says|reads|is|now|displays|has|and|of|its|page|screen|text|site|app)$/;

/** The words just before a short-number goal that name what shows it: `the cart badge shows`. */
function nearWords(before: string): string[] {
  return before
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => 2 < w.length && !NOT_NEAR.test(w))
    .slice(-2);
}

/**
 * Whether a snapshot shows `goal` anywhere but inside text the Harness wrote itself. Read as text,
 * not parsed: the journey quotes its goals, so its quotes cut a parsed name short.
 */
function shownByApp(
  page: string,
  goal: string,
  own: readonly string[],
  near: readonly string[] = [],
): boolean {
  if (SHORT_NUMBER.test(goal)) {
    return numberAlone(page, goal, near);
  }
  const tree = withoutOptions(page);
  const wanted = collapse(goal);
  const mine = own.map(collapse).filter((o) => wanted.length < o.length && o.includes(wanted));
  if (0 === mine.length) {
    return tree.includes(goal);
  }
  return tree.split('\n').some((line) => {
    let rest = collapse(line);
    for (const o of mine) {
      rest = rest.split(o).join('');
      rest = withoutCutStart(rest, o, wanted.length);
    }
    return rest.includes(wanted);
  });
}

/** `line` without each start of `own` the snapshot cut short with "…" (longer than `min`). */
function withoutCutStart(line: string, own: string, min: number): string {
  let rest = line;
  for (let at = rest.indexOf(CUT); -1 !== at; at = rest.indexOf(CUT, at + 1)) {
    const before = rest.slice(0, at);
    for (let n = Math.min(own.length, before.length); min < n; n -= 1) {
      if (!before.endsWith(own.slice(0, n))) {
        continue;
      }
      rest = `${rest.slice(0, at - n)}${rest.slice(at + CUT.length)}`;
      at -= n;
      break;
    }
  }
  return rest;
}

/**
 * Words a site shows in place of its whole page when it refuses an automated browser: a bot check
 * or a browser check. Several words each, so a page that only mentions robots is not one. Not a
 * reCAPTCHA badge or an "I'm not a robot" checkbox: a login or sign-up page with one still works,
 * and Reticle must test it (a side agent's review of the first version, which blocked them).
 */
const BOT_WALL_MARKERS = [
  'request is automated',
  'robot policy',
  'verify you are human',
  'are you a robot',
  'unusual traffic',
  'just a moment...',
  'checking your browser',
] as const;

/** What the run says when the site refused the browser, in the person's words. */
export const BLOCKED_BY_SITE =
  "The site refused Reticle's automated browser (a bot check), so its page was never shown. Nothing on it was checked.";

/**
 * Why the page cannot be driven: the site showed a bot check in place of its page. Seen with
 * Wikipedia: the drive spent 45 actions on the check page and said the goal was "not found".
 */
export function blockedBy(page: string | undefined): string | undefined {
  const lower = page?.toLowerCase() ?? '';
  return BOT_WALL_MARKERS.some((m) => lower.includes(m)) ? BLOCKED_BY_SITE : undefined;
}

/** How a clause that asks to look and prove begins. */
const CHECK_LEADS = [
  'check',
  'verify',
  'confirm',
  'ensure',
  'make sure',
  'see that',
  'see if',
] as const;
/** How a clause that only goes to a page or reads it begins. */
const LOOK_LEADS = [
  'open',
  'go to',
  'visit',
  'navigate to',
  'load',
  'view',
  'read',
  'look at',
] as const;
/** Where one clause of a task ends: a comma, a sentence, "and", "then". */
const CLAUSE_END = /[,;]|\.(?=\s|$)|\band then\b|\bthen\b|\band\b/;
/** An address, set aside before the task is cut into clauses: its dots end no sentence. */
const ADDRESS = /\b(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?:\/\S*)?/g;

const leads = (clause: string, starts: readonly string[]): boolean =>
  starts.some((s) => clause === s || clause.startsWith(`${s} `));

/** What a clause that only looks may name after its lead: the page or its path, never a thing on it. */
const PAGE_ITSELF =
  /^(?:it|\/\S*|(?:the|this|that) (?:page|site|website|app|url|address|home ?page))?$/;

/**
 * The clause goes to a page or reads it, and names nothing on it. "Open the book X" names a thing
 * on the page, so it acts: seen on a held-out task, where "open" read as going to a page and the
 * home page's text proved a goal for a book that was never opened.
 */
const onlyLooks = (clause: string): boolean =>
  LOOK_LEADS.some(
    (s) =>
      (clause === s || clause.startsWith(`${s} `)) &&
      PAGE_ITSELF.test(clause.slice(s.length).trim()),
  );

/**
 * Whether the task only looks: every clause goes to a page, reads it or checks it, and one checks.
 * For such a task a goal the opening page shows is the answer, so it is proved there. Seen in
 * Reticle Desktop: "Open https://example.com and check that the page says documentation
 * examples" ended "Not proved: on the page when it opened", for words the page plainly showed.
 *
 * An allow list, never a list of actions: a side agent's review found that "rename the file, then
 * check it says X" read as only checking against a list of actions, and would have passed on text
 * that was there all along. A clause that begins with anything else means the task acts.
 */
export function asksOnlyToCheck(persona: string | undefined): boolean {
  if (persona === undefined) {
    return false;
  }
  const clauses = persona
    .replace(QUOTED, ' ')
    .replace(ADDRESS, ' ')
    .toLowerCase()
    .split(CLAUSE_END)
    .map((c) => c.replace(/\s+/g, ' ').trim())
    .filter((c) => 0 < c.length);
  // Every clause looks or checks, and one checks. A goal written without quotes that holds "and"
  // reads as acting: that costs a proof, never a false pass.
  return (
    clauses.some((c) => leads(c, CHECK_LEADS)) &&
    clauses.every((c) => leads(c, CHECK_LEADS) || onlyLooks(c))
  );
}

/**
 * The end state a goal quotes: its last quoted text that it does not negate. A goal that names a
 * position is not an end by its word: the word can be on the page before the list is in order.
 */
export function endOf(goal: string): string | undefined {
  return parseGoals(goal)
    .filter((g) => true !== g.absent && g.position === undefined)
    .at(-1)?.text;
}

/** The observable goals in a persona: whatever it quoted, each marked absent when it was negated. */
export function parseGoals(persona: string | undefined): Goal[] {
  if (persona === undefined) {
    return [];
  }
  const out = new Map<string, Goal>();
  const controls = new Set<string>();
  let counted = false;
  for (const m of persona.matchAll(QUOTED)) {
    const text = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (0 === text.length || out.has(text)) {
      continue;
    }
    const before = persona.slice(0, m.index);
    const after = persona.slice(m.index + m[0].length);
    // A counted control is not a text to find: no text goal can grade a count.
    if (CONTROL_NOUN_AFTER.test(after) && COUNT_BEFORE.test(before)) {
      counted = true;
      continue;
    }
    const absent = NEGATED_BEFORE.test(before);
    const position = absent ? undefined : positionIn(before);
    // "the first box says" names where a text stands, not what a field holds.
    if (!absent && position === undefined && FIELD_BEFORE.test(before)) {
      out.set(text, { text, field: true });
      continue;
    }
    const near = SHORT_NUMBER.test(text) ? nearWords(before.slice(-60)) : [];
    out.set(
      text,
      absent
        ? { text, absent }
        : {
            text,
            ...(position === undefined ? {} : { position }),
            ...(0 < near.length ? { near } : {}),
          },
    );
    if (CONTROL_BEFORE.test(before)) {
      controls.add(text);
    }
  }
  // A quoted control is a goal only when no other quote names an end to show.
  const ends = [...out.values()].filter((g) => true !== g.absent && !controls.has(g.text));
  // A count named the end: the controls the persona clicks on the way are not goals either.
  if (0 < ends.length || counted) {
    for (const text of controls) {
      out.delete(text);
    }
  }
  // A person who quotes nothing still names the end: "check that the page says You clicked: Ok".
  // Without this the drive had no goal, and no run of such a task could be proved.
  if (0 === out.size) {
    for (const m of persona.matchAll(UNQUOTED_CHECK)) {
      const text = (m[2] ?? '').trim();
      if (0 === text.length || out.has(text)) {
        continue;
      }
      const absent = NEGATED_BEFORE.test(m[1] ?? '');
      out.set(text, absent ? { text, absent } : { text });
    }
  }
  return [...out.values()].slice(0, MAX_GOALS);
}

/** Plain-text goals (a planned journey's), each short number with the words the journey put before it. */
export function withNear(goals: readonly (string | Goal)[], journey: string | undefined): Goal[] {
  const parsed = parseGoals(journey);
  return goals.map((g) => {
    if ('string' !== typeof g) {
      return g;
    }
    const near = parsed.find((p) => p.text === g.trim())?.near;
    return near === undefined ? { text: g } : { text: g, near };
  });
}

/** The texts a persona says must be on the page: the quoted goals it did not negate. */
export function goalsIn(persona: string | undefined): string[] {
  return parseGoals(persona).flatMap((g) => (true === g.absent ? [] : [g.text]));
}

/** A count the persona names: `exactly two "Delete" buttons`. */
export interface CountGoal {
  /** The quoted name, when the persona gave one: `two "Delete" buttons`. */
  name?: string;
  role: string;
  count: number;
  /** The state they are in: `both checkboxes are checked`. Only a state the page read shows. */
  state?: string;
}

const COUNT_WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
/**
 * `both checkboxes are checked`, `3 buttons are disabled`. Only the states a page read prints, so a
 * count the page showed before the drive can be told apart.
 */
const STATE_COUNT =
  /\b(both|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:of\s+the\s+)?((?:checkbox(?:es)?|buttons?|links?|tabs?|options?|items?|rows?|fields?))\s+(?:are|is|stay|remain)\s+(?:still\s+)?(checked|disabled|expanded|pressed)\b/gi;
const NUMBER_WORD = /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi;
/** The role a person's word for a control names. */
const CONTROL_ROLES: readonly (readonly [RegExp, string])[] = [
  [/^\s*buttons?\b/i, 'button'],
  [/^\s*links?\b/i, 'link'],
  [/^\s*tabs?\b/i, 'tab'],
  [/^\s*checkbox(?:es)?\b/i, 'checkbox'],
  [/^\s*fields?\b/i, 'textbox'],
  [/^\s*rows?\b/i, 'row'],
  [/^\s*options?\b/i, 'option'],
  [/^\s*items?\b/i, 'listitem'],
];

/** The counts of controls a persona names. A count with no number ("only") gives nothing to count. */
export function countGoalsIn(persona: string | undefined): CountGoal[] {
  const out: CountGoal[] = [];
  for (const m of (persona ?? '').matchAll(QUOTED)) {
    const name = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    const before = persona?.slice(0, m.index) ?? '';
    const after = persona?.slice(m.index + m[0].length) ?? '';
    const said = COUNT_BEFORE.exec(before)?.[0];
    const role = CONTROL_ROLES.find(([noun]) => noun.test(after))?.[1];
    const word = [...(said ?? '').matchAll(NUMBER_WORD)].at(-1)?.[1]?.toLowerCase();
    if (0 === name.length || role === undefined || word === undefined) {
      continue;
    }
    out.push({ name, role, count: COUNT_WORDS[word] ?? Number(word) });
  }
  for (const m of (persona ?? '').matchAll(STATE_COUNT)) {
    const word = (m[1] ?? '').toLowerCase();
    const role = CONTROL_ROLES.find(([noun]) => noun.test(m[2] ?? ''))?.[1];
    const state = (m[3] ?? '').toLowerCase();
    if (role !== undefined) {
      const count = 'both' === word ? 2 : (COUNT_WORDS[word] ?? Number(word));
      out.push({ role, count, state });
    }
  }
  return out.slice(0, MAX_GOALS);
}

/**
 * Grade each count with an element check that counts the controls a person can see. A count the
 * page already showed before the drive proves nothing, the same as a text goal.
 */
export async function checkCounts(
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  counts: readonly CountGoal[],
  opening?: string,
): Promise<GoalCheck[]> {
  const out: GoalCheck[] = [];
  for (const c of counts) {
    const named = c.name === undefined ? '' : ` ${JSON.stringify(c.name)}`;
    const text = `${String(c.count)}${named} ${c.role}(s)${c.state === undefined ? '' : ` ${c.state}`}`;
    const line = `- ${c.role}${named}`;
    const inState = (l: string): boolean =>
      c.state === undefined || true === /\[([^\]]*)\]/.exec(l)?.[1]?.split(',').includes(c.state);
    const shown = (opening ?? '')
      .split('\n')
      .filter((l) => l.trim().startsWith(line) && inState(l)).length;
    if (opening !== undefined && shown === c.count) {
      out.push({ text, verified: Verified.UNKNOWN, reason: ALREADY_SHOWN });
      continue;
    }
    const query = { role: c.role, ...(c.name === undefined ? {} : { name: c.name }) };
    const predicate = {
      kind: PredicateKind.ELEMENT,
      query,
      count: c.count,
      ...(c.state === undefined ? {} : { state: c.state }),
    };
    let verified: string = Verified.UNKNOWN;
    try {
      const result = asRecord(await invoke(ReticleTool.ASSERT, { predicate }));
      verified = 'string' === typeof result['verified'] ? result['verified'] : Verified.UNKNOWN;
    } catch {
      verified = Verified.UNKNOWN;
    }
    out.push({ text, verified });
  }
  return out;
}

/**
 * Check each goal on the page the drive ended on, recording ONE assert for the drive.
 *
 * Each quote used to be its own assert, and every assert is a check in the drive's run, so a goal
 * that quotes where it starts ("from "Count is 0" to "Count is 1"") recorded a "no" for the start
 * text a working app had rightly replaced, and the run synced as a failing flow. The page is let
 * settle, read once, and each goal is scrolled to by its text — one below the fold read `unknown`
 * on a drive that never scrolled. The one recorded assert covers the goals found. A goal not found
 * is undecided, not failed: nothing here knows the drive reached the page that would show it. A
 * check that cannot run is `unknown`, never skipped.
 */
export async function checkGoals(
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  goals: readonly (string | Goal)[],
  /** The page as it read before the drive: a goal it already showed proves nothing at the end. */
  opening?: string,
  /** Text the Harness wrote itself (its journey, its plan's and flows' names): never evidence. */
  own: readonly string[] = [],
): Promise<GoalCheck[]> {
  const byText = new Map<string, Goal>();
  for (const goal of goals.slice(0, MAX_GOALS)) {
    const g = 'string' === typeof goal ? { text: goal } : goal;
    const text = g.text.trim().slice(0, MAX_GOAL_LENGTH);
    if (0 < text.length && !byText.has(text)) {
      byText.set(text, { ...g, text });
    }
  }
  const all = [...byText.values()];
  // A field goal was shown before when the field held the value; a position goal, when its item
  // already held it.
  const shownBefore = (g: Goal): boolean => {
    if (true === g.field) {
      return true === opening?.includes(`value=${JSON.stringify(g.text)}`);
    }
    if (g.position === undefined) {
      return SHORT_NUMBER.test(g.text)
        ? numberAlone(opening ?? '', g.text, g.near)
        : true === shownText(opening)?.includes(g.text);
    }
    return true === positionItem(opening ?? '', g.text, g.position)?.line.includes(g.text);
  };
  const before = new Set(all.filter((g) => true !== g.absent && shownBefore(g)).map((g) => g.text));
  const unchecked = (g: Goal, reason: string): GoalCheck => ({
    text: g.text,
    ...(true === g.absent ? { absent: true } : {}),
    verified: Verified.UNKNOWN,
    reason,
  });
  // A position goal that held before is still read at the end: a drive that moved it is a "no".
  const todo = all.filter((g) => !before.has(g.text) || g.position !== undefined);
  if (0 === todo.length) {
    return all.map((g) => unchecked(g, ALREADY_SHOWN));
  }
  await settle(invoke);
  const page = await readOpening(invoke);
  const found = new Set<string>();
  const unplaced = new Set<string>();
  const misplaced = new Map<string, string>();
  const values = new Map<string, string>();
  for (const g of todo) {
    if (true === g.absent) {
      continue;
    }
    if (true === g.field) {
      values.set(g.text, await assertValue(invoke, g.text));
      continue;
    }
    if (g.position !== undefined) {
      const item = positionItem(page ?? '', g.text, g.position);
      if (item === undefined) {
        unplaced.add(g.text);
        continue;
      }
      if (!nameOf(item.line).includes(g.text)) {
        misplaced.set(g.text, nameOf(item.line));
        continue;
      }
      if (before.has(g.text)) {
        continue;
      }
    }
    // A short number is part of too many texts ("2" of "$29.99"): it is found only alone.
    if (
      (!SHORT_NUMBER.test(g.text) && (await scrolledTo(invoke, g.text, own))) ||
      shownByApp(page ?? '', g.text, own, g.near)
    ) {
      found.add(g.text);
    }
  }
  // A position goal the page read already decided is not a goal the drive failed to reach.
  const decided = (g: Goal): boolean =>
    misplaced.has(g.text) || unplaced.has(g.text) || before.has(g.text) || values.has(g.text);
  const unreached = todo.some((g) => true !== g.absent && !decided(g) && !found.has(g.text));
  const absences = unreached ? [] : todo.filter((g) => true === g.absent);
  const recorded = [...todo.filter((g) => found.has(g.text)), ...absences];
  const verified: string =
    0 < recorded.length ? await assertGoals(invoke, recorded) : Verified.UNKNOWN;
  // One joint check that failed says only that SOMETHING did not hold: each goal is asked on its own,
  // so a goal that held is not graded "no" for a neighbour that did not.
  const each = new Map<string, string>();
  if (Verified.NO === verified && 1 < recorded.length) {
    for (const g of recorded) {
      each.set(g.text, await assertGoals(invoke, [g]));
    }
  }
  // A goal the page read showed that the text check did not find may be the name of a picture.
  for (const g of recorded) {
    if (true !== g.absent && Verified.NO === (each.get(g.text) ?? verified)) {
      const picture = await assertPicture(invoke, g.text);
      if (Verified.YES === picture) {
        each.set(g.text, picture);
      }
    }
  }
  const verdictOf = (g: Goal): string => each.get(g.text) ?? verified;
  return all.map((g) => {
    const instead = misplaced.get(g.text);
    if (instead !== undefined) {
      return {
        text: g.text,
        verified: Verified.NO,
        reason: `the ${g.position ?? ''} item of the list is "${instead}", not "${g.text}"`,
      };
    }
    if (before.has(g.text)) {
      return unchecked(g, ALREADY_SHOWN);
    }
    const value = values.get(g.text);
    if (value !== undefined) {
      return { text: g.text, verified: value };
    }
    if (true === g.absent) {
      return unreached
        ? unchecked(g, ABSENCE_UNREACHED)
        : { text: g.text, absent: true, verified: verdictOf(g) };
    }
    if (unplaced.has(g.text)) {
      return unchecked(g, POSITION_UNCHECKED);
    }
    if (!found.has(g.text)) {
      return unchecked(g, NOT_REACHED);
    }
    // In the item its position names, so a "no" from the text check is a real "no".
    if (g.position !== undefined) {
      return { text: g.text, verified: verdictOf(g) };
    }
    // Seen on the page yet the text check says no: a field's value, or text the check cannot read.
    return Verified.NO === verdictOf(g)
      ? unchecked(g, SHOWN_NOT_HELD)
      : { text: g.text, verified: verdictOf(g) };
  });
}

/** The verdict on a field holding `text` as its value, or unknown when it could not be asked. */
async function assertValue(
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  text: string,
): Promise<string> {
  const predicates = FIELD_ROLES.map((role) => ({
    kind: PredicateKind.ELEMENT,
    query: { role, value: text },
  }));
  try {
    const result = asRecord(
      await invoke(ReticleTool.ASSERT, { predicate: { kind: PredicateKind.ANY_OF, predicates } }),
    );
    return 'string' === typeof result['verified'] ? result['verified'] : Verified.UNKNOWN;
  } catch {
    return Verified.UNKNOWN;
  }
}

/** The verdict of one assert over `goals`, or unknown when it could not be asked. */
async function assertGoals(
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  goals: readonly Goal[],
): Promise<string> {
  try {
    const result = asRecord(await invoke(ReticleTool.ASSERT, { predicate: allOf(goals) }));
    return 'string' === typeof result['verified'] ? result['verified'] : Verified.UNKNOWN;
  } catch {
    return Verified.UNKNOWN;
  }
}

/**
 * Whether the page shows `text` once it has settled, scrolled to if need be — how a person looks
 * for something before saying it is not there. Records no check.
 */
export async function lookFor(
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  text: string,
  /** Text the Harness wrote itself: a match inside it is not the page showing the goal. */
  own: readonly string[] = [],
  /** For a short number: the words the task put before it (`Goal.near`). */
  near: readonly string[] = [],
): Promise<boolean> {
  await settle(invoke);
  if (shownByApp((await readOpening(invoke)) ?? '', text, own, near)) {
    return true;
  }
  // A text search finds a short number inside a longer text: the page read decides it alone.
  return !SHORT_NUMBER.test(text) && scrolledTo(invoke, text, own);
}

/** Long enough for a lazy route to render; short enough that a page that never quiets costs little. */
const SETTLE_MS = 3000;
/** Scrolls spent looking for one goal: a long page, not an endless feed. */
const GOAL_SCROLLS = 10;

/** Let a page that is still changing finish, so a view still swapping in is not read half-drawn. */
async function settle(
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
): Promise<void> {
  try {
    await invoke(ReticleTool.WAIT_FOR, {
      predicate: { kind: PredicateKind.SETTLED },
      timeout_ms: SETTLE_MS,
      // From the session's start, not from this call: a request the drive's last click opened is
      // in flight BEFORE this wait begins, and a window that starts now cannot see it. Driven over
      // MCP: the drive ended on "Generating…", the page read as settled, and a journey whose end
      // appeared a second later was failed. SETTLE_MS still bounds a request that never answers.
      since: 0,
    });
  } catch {
    /* a page that never settles is still read as it stands */
  }
}

/**
 * Bring a goal's text into view, the way a person scrolls to it. True when it was found, and not
 * inside text the Harness wrote itself.
 */
async function scrolledTo(
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  text: string,
  own: readonly string[],
): Promise<boolean> {
  try {
    const result = asRecord(
      await invoke(ReticleTool.SCROLL_TO, {
        by: QueryBy.TEXT,
        value: text,
        maxScrolls: GOAL_SCROLLS,
      }),
    );
    const element = asRecord(result['element']);
    const shown = element['text'] ?? element['name'];
    // Found in the page but hidden, as a caption is until its picture is hovered: not shown.
    return (
      true === result['found'] &&
      false !== element['visible'] &&
      !('string' === typeof shown && writtenByHarness(shown, text, own))
    );
  } catch {
    return false;
  }
}

const SNAPSHOT_FULL = 'full';

/** The page as it reads now, or undefined when it cannot be read. Taken before a drive starts. */
export async function readOpening(
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
): Promise<string | undefined> {
  try {
    const tree = asRecord(await invoke(ReticleTool.SNAPSHOT, { mode: SNAPSHOT_FULL }))['tree'];
    return 'string' === typeof tree ? tree : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The verdict on a visible picture named `text`, asked when the text check said "no" for a goal the
 * page read showed. A shop often shows a title cut short and the whole title only on its picture
 * ("A Light in the ..." beside the cover of "A Light in the Attic").
 */
async function assertPicture(
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  text: string,
): Promise<string> {
  const predicate = {
    kind: PredicateKind.ELEMENT,
    query: { role: PICTURE_ROLE, name: text },
    state: ElementState.VISIBLE,
  };
  try {
    const result = asRecord(await invoke(ReticleTool.ASSERT, { predicate }));
    return 'string' === typeof result['verified'] ? result['verified'] : Verified.UNKNOWN;
  } catch {
    return Verified.UNKNOWN;
  }
}

/** The role a picture has in a page read. */
const PICTURE_ROLE = 'img';

function allOf(goals: readonly Goal[]): Record<string, unknown> {
  const each = goals.map((g) => {
    const shown = { kind: PredicateKind.TEXT, contains: g.text };
    return true === g.absent ? { kind: PredicateKind.NOT, predicate: shown } : shown;
  });
  return 1 === each.length ? (each[0] ?? {}) : { kind: PredicateKind.ALL_OF, predicates: each };
}

/**
 * The end state the caller declared, checked like any assert.
 *
 * Quoted text only proves some words are on the last page, which is how a drive that never used the
 * app could pass: from the field, "it only checks that I have certain titles on my page". An `expect`
 * names an OUTCOME — a route reached, a request made, state changed — in the same predicate grammar
 * as reticle_assert, and is graded the same way. A check that cannot run is `unknown`.
 */
export async function checkExpect(
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  predicate: Record<string, unknown>,
): Promise<GoalCheck> {
  let verified: string = Verified.UNKNOWN;
  try {
    const result = asRecord(await invoke(ReticleTool.ASSERT, { predicate }));
    if ('string' === typeof result['verified']) {
      verified = result['verified'];
    }
  } catch {
    /* stays unknown: the outcome was not proved */
  }
  return { text: `expect ${JSON.stringify(predicate).slice(0, MAX_GOAL_LENGTH)}`, verified };
}

/** Whether the drive met the goals it was given: undefined when it was given none. */
export function goalsMet(checks: readonly GoalCheck[]): boolean | undefined {
  return 0 === checks.length ? undefined : checks.every((c) => Verified.YES === c.verified);
}

/**
 * Whether the drive met its goal, as the answer and the run report it. The driver's own `goalMet`
 * is its word, never evidence: a run answered `goalMet: true` after zero actions on a tab that
 * already showed the end state, and another with both its goals `unknown`. With goals, met exactly
 * when every one was proved; with none, the driver's word stands, and only after an action ran.
 * Undefined when nothing judged it.
 */
export function goalOfDrive(
  claimed: boolean | undefined,
  checks: readonly GoalCheck[],
  acted: boolean,
): boolean | undefined {
  // Proved goals are the evidence: a `yes` was not on the page before the drive (that reads
  // already_true), so the run reached it, by the drive or by the hunt after it.
  if (0 < checks.length) {
    return true === goalsMet(checks);
  }
  return claimed === undefined ? undefined : acted && claimed;
}

/** One line naming the goals the drive did not prove, or undefined when it proved them all. */
export function unprovedGoals(checks: readonly GoalCheck[]): string | undefined {
  const missed = checks.filter((c) => Verified.YES !== c.verified);
  if (0 === missed.length) {
    return undefined;
  }
  return (
    `Not proved: ${missed.map((c) => `${true === c.absent ? 'no ' : ''}"${c.text}" (${c.reason ?? c.verified})`).join(', ')}. ` +
    'The drive did not finish the job it was given, whatever its own account says.'
  );
}

/**
 * The goals a drive is graded on: every quote, less a value the drive typed — an input, never
 * evidence — except the journey's end (its last text to show), which stays even when typed: saving
 * "Order 7" and then seeing it listed is the journey. Absence goals always stay.
 */
export function endGoalsOf(goals: readonly Goal[], typed: readonly string[]): Goal[] {
  const end = goals.filter((g) => true !== g.absent).at(-1);
  const inputs = new Set(typed.map((t) => t.trim()));
  return goals.filter((g) => true === g.absent || g === end || !inputs.has(g.text.trim()));
}

/** A line of a dropdown's option in a page read: `- option "Option 2" (ref=e11)`. */
const OPTION_LINE = /^\s*- option\b.*$/gm;

/**
 * A page read without its dropdown options. An option is a choice, not what the page shows: a long
 * task's "Choose "Option 2"" read as already shown, because "Option 2" was one of the options.
 */
export function withoutOptions(tree: string): string {
  return tree.replace(OPTION_LINE, '');
}

/** The page as it opened, as a person saw it: no dropdown option it did not show. */
function shownText(opening: string | undefined): string | undefined {
  return opening === undefined ? undefined : withoutOptions(opening);
}
