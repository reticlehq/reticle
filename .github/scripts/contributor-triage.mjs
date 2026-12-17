/**
 * Automated contributor issue assignment and stale-assignment triage.
 * Runs from GitHub Actions via `actions/github-script` with zero external dependencies.
 */

export const MAINTAINER_ALLOWLIST = new Set(['divshekhar']);

export const DAY_MS = 24 * 60 * 60 * 1000;
export const CHECKIN_DAYS = 4;
export const UNASSIGN_DAYS = 6;

export const CHECKIN_MARKER_PREFIX = '<!-- contributor-triage:checkin:';
export const UNASSIGN_MARKER_PREFIX = '<!-- contributor-triage:unassigned:';

const BOT_TYPE = 'Bot';
const BOT_SUFFIX = '[bot]';

const EXPLICIT_CLAIM_COMMANDS = /(?:^|\s)\/(?:assign|claim|take)\b/i;

const CLAIM_PHRASES = [
  /\b(?:can|could|may)\s+i\s+(?:work\s+on|take|claim|pick\s+up)\s+this\b/i,
  /\b(?:please\s+)?assign\s+(?:this\s+(?:issue\s+)?to\s+me|me(?:\s+to\s+this)?)\b/i,
  /\bi(?:'d|\s+would)\s+like\s+to\s+(?:work\s+on|take|claim)\s+this\b/i,
  /\bi(?:'ll|\s+will)\s+(?:take|claim|work\s+on)\s+this\b/i,
  /\blet\s+me\s+(?:work\s+on|take|claim)\s+this\b/i,
  /\bi\s+want\s+to\s+work\s+on\s+this\b/i,
];

const NEGATIVE_OR_META_PATTERNS = [
  /\b(?:do\s+not|don't|dont|not)\s+(?:assign|claim|take)\b/i,
  /\bunassign\b/i,
  /\bremove\s+(?:my|the)\s+assignment\b/i,
  /\bhow\s+do\s+i\s+(?:claim|assign)\b/i,
  /\bwhat\s+is\s+the\s+claim\b/i,
];

/** Remove fenced code blocks, inline code, and markdown blockquotes before matching. */
export function stripQuotedAndCodeBlocks(body) {
  if ('string' !== typeof body) {
    return '';
  }
  return body
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/`[^`\n]*`/g, '')
    .replace(/^\s*>.*$/gm, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** Return true when a comment asks to claim or assign the issue. */
export function isClaimComment(body) {
  const cleaned = stripQuotedAndCodeBlocks(body);
  if ('' === cleaned) {
    return false;
  }
  for (const pattern of NEGATIVE_OR_META_PATTERNS) {
    if (pattern.test(cleaned)) {
      return false;
    }
  }
  if (EXPLICIT_CLAIM_COMMANDS.test(cleaned)) {
    return true;
  }
  return CLAIM_PHRASES.some((pattern) => pattern.test(cleaned));
}

/** Return true when the GitHub account is missing or is a bot. */
export function isBotSender(sender) {
  if (null === sender || undefined === sender || 'object' !== typeof sender) {
    return true;
  }
  if (BOT_TYPE === sender.type) {
    return true;
  }
  const login = 'string' === typeof sender.login ? sender.login.toLowerCase() : '';
  return '' === login || login.endsWith(BOT_SUFFIX);
}

/** Return true when the login belongs to a maintainer exempted from the 1-issue rule. */
export function isMaintainer(login, allowlist = MAINTAINER_ALLOWLIST) {
  if ('string' !== typeof login) {
    return false;
  }
  return allowlist.has(login.toLowerCase());
}

/** Build the HTML marker used to keep Day 4 check-ins idempotent per assignment. */
export function checkinMarkerFor(assignedAtIso) {
  return `${CHECKIN_MARKER_PREFIX}${assignedAtIso} -->`;
}

/** Build the HTML marker recorded on automatic Day 6 unassignment. */
export function unassignMarkerFor(assignedAtIso) {
  return `${UNASSIGN_MARKER_PREFIX}${assignedAtIso} -->`;
}

/** Find the most recent `assigned` timestamp for the given assignee in timeline events. */
export function findAssignedAt(timelineEvents, assigneeLogin) {
  if (!Array.isArray(timelineEvents)) {
    return null;
  }
  const target = 'string' === typeof assigneeLogin ? assigneeLogin.toLowerCase() : '';
  let latestMs = -1;
  let latestIso = null;

  for (const item of timelineEvents) {
    if (null === item || 'object' !== typeof item || 'assigned' !== item.event) {
      continue;
    }
    const eventAssignee = item.assignee?.login;
    if (
      '' !== target &&
      'string' === typeof eventAssignee &&
      eventAssignee.toLowerCase() !== target
    ) {
      continue;
    }
    const createdAt = item.created_at;
    if ('string' !== typeof createdAt) {
      continue;
    }
    const ms = Date.parse(createdAt);
    if (!Number.isFinite(ms)) {
      continue;
    }
    if (ms >= latestMs) {
      latestMs = ms;
      latestIso = createdAt;
    }
  }
  return latestIso;
}

/** Return true when an issue timeline links to at least one open pull request. */
export function hasLinkedOpenPR(timelineEvents) {
  if (!Array.isArray(timelineEvents)) {
    return false;
  }
  for (const item of timelineEvents) {
    if (null === item || 'object' !== typeof item) {
      continue;
    }
    if ('cross-referenced' === item.event) {
      const refIssue = item.source?.issue;
      if (Boolean(refIssue?.pull_request) && 'open' === refIssue?.state) {
        return true;
      }
    }
    if ('connected' === item.event) {
      const subject = item.subject ?? item.source?.issue;
      const isPR =
        Boolean(subject?.pull_request) ||
        'PullRequest' === item.subject_type ||
        'PullRequest' === subject?.type;
      const state = subject?.state ?? item.state;
      if (isPR && 'open' === state) {
        return true;
      }
    }
  }
  return false;
}

/** Return elapsed days since assignment, or null if the timestamp is invalid. */
export function computeDaysSince(assignedAtIso, now = new Date()) {
  if ('string' !== typeof assignedAtIso) {
    return null;
  }
  const assignedMs = Date.parse(assignedAtIso);
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));
  if (!Number.isFinite(assignedMs) || !Number.isFinite(nowMs)) {
    return null;
  }
  return (nowMs - assignedMs) / DAY_MS;
}

/** Return true if any issue comment already carries the Day 4 marker for this assignment. */
export function hasCheckinForAssignment(comments, assignedAtIso) {
  if (!Array.isArray(comments) || 'string' !== typeof assignedAtIso) {
    return false;
  }
  const marker = checkinMarkerFor(assignedAtIso);
  return comments.some((c) => 'string' === typeof c?.body && c.body.includes(marker));
}

function formatIssueList(issues) {
  return issues.map((item) => `#${item.number}`).join(', ');
}

function buildWelcomeComment(commenter, issueNumber) {
  return [
    `Hi @${commenter}, you are assigned to this issue.`,
    '',
    'Before you open your pull request:',
    `- Reference \`Closes #${issueNumber}\` in the PR description.`,
    '- Sign off every commit with `git commit -s` for the DCO check.',
    '- Run `pnpm verify` locally before pushing.',
    '',
    `An automated check-in runs at **Day ${CHECKIN_DAYS}** if no open PR is linked, and the issue returns to the pool at **Day ${UNASSIGN_DAYS}**.`,
  ].join('\n');
}

/** Handle an `issue_comment.created` event to enforce 1-issue-per-contributor assignment. */
export async function handleClaimComment({
  github,
  context,
  dryRun = false,
  allowlist = MAINTAINER_ALLOWLIST,
}) {
  const issue = context.payload?.issue;
  const comment = context.payload?.comment;
  const sender = context.payload?.sender;

  if (
    null === issue ||
    undefined === issue ||
    Boolean(issue.pull_request) ||
    'open' !== issue.state
  ) {
    return { action: 'ignored' };
  }
  if (isBotSender(sender) || isBotSender(comment?.user)) {
    return { action: 'ignored' };
  }
  if (!isClaimComment(comment?.body)) {
    return { action: 'ignored' };
  }

  const { owner, repo } = context.repo;
  const commenter = comment.user.login;
  const commenterLower = commenter.toLowerCase();
  const assignees = Array.isArray(issue.assignees) ? issue.assignees : [];

  if (
    assignees.some((a) => 'string' === typeof a?.login && a.login.toLowerCase() === commenterLower)
  ) {
    if (!dryRun) {
      await github.rest.issues.createComment({
        owner,
        repo,
        issue_number: issue.number,
        body: `Hi @${commenter}, you are already assigned to this issue.`,
      });
    }
    return { action: 'already-assigned-self', dryRun };
  }

  if (0 < assignees.length) {
    const names = assignees.map((a) => `@${a.login}`).join(', ');
    if (!dryRun) {
      await github.rest.issues.createComment({
        owner,
        repo,
        issue_number: issue.number,
        body: `Hi @${commenter}, this issue is already assigned to ${names}. Issues without a linked open PR are released after ${UNASSIGN_DAYS} days.`,
      });
    }
    return { action: 'already-assigned-other', dryRun };
  }

  if (!isMaintainer(commenter, allowlist)) {
    const assigned = await github.paginate(github.rest.issues.listForRepo, {
      owner,
      repo,
      state: 'open',
      assignee: commenter,
      per_page: 100,
    });
    const activeIssues = assigned.filter(
      (item) => !item.pull_request && item.number !== issue.number,
    );
    if (0 < activeIssues.length) {
      const refs = formatIssueList(activeIssues);
      if (!dryRun) {
        await github.rest.issues.createComment({
          owner,
          repo,
          issue_number: issue.number,
          body: `Hi @${commenter}, we assign one issue per contributor at a time so good first issues stay open for new contributors. You currently have ${refs} assigned — please open your PR for that first. Once your PR is up, feel free to claim another open issue!`,
        });
      }
      return {
        action: 'blocked-active-issue',
        activeIssues: activeIssues.map((item) => item.number),
      };
    }
  }

  if (!dryRun) {
    await github.rest.issues.addAssignees({
      owner,
      repo,
      issue_number: issue.number,
      assignees: [commenter],
    });
    await github.rest.issues.createComment({
      owner,
      repo,
      issue_number: issue.number,
      body: buildWelcomeComment(commenter, issue.number),
    });
  }

  return { action: 'assigned', assignee: commenter, dryRun };
}

/** Scan open assigned issues and post Day 4 check-ins or unassign stale ones at Day 6. */
export async function runStaleUnassign({
  github,
  context,
  dryRun = false,
  now = () => new Date(),
  allowlist = MAINTAINER_ALLOWLIST,
}) {
  const { owner, repo } = context.repo;
  const openItems = await github.paginate(github.rest.issues.listForRepo, {
    owner,
    repo,
    state: 'open',
    per_page: 100,
  });

  const assignedIssues = openItems.filter(
    (item) => !item.pull_request && Array.isArray(item.assignees) && 0 < item.assignees.length,
  );

  const summary = {
    scanned: assignedIssues.length,
    checkedIn: [],
    unassigned: [],
    skipped: [],
    dryRun,
  };

  const currentNow = now();

  for (const issue of assignedIssues) {
    const nonMaintainers = issue.assignees
      .map((a) => a.login)
      .filter((login) => 'string' === typeof login && !isMaintainer(login, allowlist));

    if (0 === nonMaintainers.length) {
      summary.skipped.push({ number: issue.number, reason: 'maintainer' });
      continue;
    }

    const timeline = await github.paginate(github.rest.issues.listEventsForTimeline, {
      owner,
      repo,
      issue_number: issue.number,
      per_page: 100,
    });

    if (hasLinkedOpenPR(timeline)) {
      summary.skipped.push({ number: issue.number, reason: 'linked-open-pr' });
      continue;
    }

    const primaryAssignee = nonMaintainers[0];
    const assignedAt = findAssignedAt(timeline, primaryAssignee);
    if (null === assignedAt) {
      summary.skipped.push({ number: issue.number, reason: 'missing-assigned-event' });
      continue;
    }

    const daysSince = computeDaysSince(assignedAt, currentNow);
    if (null === daysSince) {
      summary.skipped.push({ number: issue.number, reason: 'invalid-timestamp' });
      continue;
    }

    if (daysSince >= UNASSIGN_DAYS) {
      const mentions = nonMaintainers.map((login) => `@${login}`).join(', ');
      if (!dryRun) {
        await github.rest.issues.removeAssignees({
          owner,
          repo,
          issue_number: issue.number,
          assignees: nonMaintainers,
        });
        await github.rest.issues.createComment({
          owner,
          repo,
          issue_number: issue.number,
          body: [
            `Hi ${mentions}, this issue has had no linked open pull request for ${Math.floor(daysSince)} days, so it is returning to the open pool for other contributors.`,
            '',
            'If you are still working on it and ready to open a PR, feel free to re-claim it.',
            unassignMarkerFor(assignedAt),
          ].join('\n'),
        });
      }
      summary.unassigned.push(issue.number);
      continue;
    }

    if (daysSince >= CHECKIN_DAYS) {
      const comments = await github.paginate(github.rest.issues.listComments, {
        owner,
        repo,
        issue_number: issue.number,
        per_page: 100,
      });
      if (hasCheckinForAssignment(comments, assignedAt)) {
        summary.skipped.push({ number: issue.number, reason: 'already-checked-in' });
        continue;
      }

      const mentions = nonMaintainers.map((login) => `@${login}`).join(', ');
      if (!dryRun) {
        await github.rest.issues.createComment({
          owner,
          repo,
          issue_number: issue.number,
          body: [
            `Hi ${mentions}, just checking in on this issue (assigned ${Math.floor(daysSince)} days ago).`,
            '',
            `If you have a draft or work in progress, please link an open PR mentioning \`Closes #${issue.number}\`. Otherwise, this issue will automatically return to the open pool at Day ${UNASSIGN_DAYS}.`,
            checkinMarkerFor(assignedAt),
          ].join('\n'),
        });
      }
      summary.checkedIn.push(issue.number);
      continue;
    }

    summary.skipped.push({ number: issue.number, reason: 'within-sla' });
  }

  return summary;
}
