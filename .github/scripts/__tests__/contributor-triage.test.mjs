import { describe, expect, it, vi } from 'vitest';
import {
  CHECKIN_DAYS,
  MAINTAINER_ALLOWLIST,
  UNASSIGN_DAYS,
  checkinMarkerFor,
  computeDaysSince,
  findAssignedAt,
  handleClaimComment,
  hasCheckinForAssignment,
  hasLinkedOpenPR,
  isBotSender,
  isClaimComment,
  isMaintainer,
  runStaleUnassign,
  stripQuotedAndCodeBlocks,
} from '../contributor-triage.mjs';

function makeMockGithub(overrides = {}) {
  const issues = {
    listForRepo: vi.fn().mockResolvedValue({ data: [] }),
    addAssignees: vi.fn().mockResolvedValue({ data: {} }),
    removeAssignees: vi.fn().mockResolvedValue({ data: {} }),
    createComment: vi.fn().mockResolvedValue({ data: { id: 1 } }),
    listEventsForTimeline: vi.fn().mockResolvedValue({ data: [] }),
    listComments: vi.fn().mockResolvedValue({ data: [] }),
    ...overrides,
  };
  const paginate = vi.fn(async (method, params) => {
    const res = await method(params);
    return Array.isArray(res) ? res : (res.data ?? []);
  });
  return {
    rest: { issues },
    paginate,
  };
}

function makeIssueCommentContext({
  body = '/assign',
  login = 'new-contributor',
  senderType = 'User',
  issueNumber = 42,
  state = 'open',
  assignees = [],
  isPR = false,
} = {}) {
  return {
    repo: { owner: 'reticlehq', repo: 'reticle' },
    payload: {
      issue: {
        number: issueNumber,
        state,
        assignees,
        ...(isPR ? { pull_request: { url: 'https://api.github.com/pulls/42' } } : {}),
      },
      comment: {
        id: 1001,
        body,
        user: { login, type: senderType },
      },
      sender: { login, type: senderType },
    },
  };
}

describe('stripQuotedAndCodeBlocks', () => {
  it('removes markdown blockquotes, fenced code blocks, and inline code', () => {
    const raw = [
      '> /assign',
      '> Can I work on this?',
      '```bash',
      '/claim',
      '```',
      'Look at `/take` in the docs.',
      'Thanks!',
    ].join('\n');
    expect(stripQuotedAndCodeBlocks(raw)).toBe('Look at  in the docs.\nThanks!');
  });
});

describe('isClaimComment', () => {
  it('matches explicit claim commands', () => {
    expect(isClaimComment('/assign')).toBe(true);
    expect(isClaimComment('/claim')).toBe(true);
    expect(isClaimComment('/take')).toBe(true);
    expect(isClaimComment('  /ASSIGN please ')).toBe(true);
  });

  it('matches common natural claim phrases case-insensitively', () => {
    const phrases = [
      'Can I work on this?',
      'can i take this issue?',
      'Assign this to me please',
      'Please assign me',
      "I'd like to work on this!",
      'I would like to take this',
      'May I work on this?',
      "I'll take this.",
      'Let me take this one',
    ];
    for (const phrase of phrases) {
      expect(isClaimComment(phrase), phrase).toBe(true);
    }
  });

  it('ignores claims inside quotes or code blocks', () => {
    expect(isClaimComment('> /assign\nJust quoting the earlier comment.')).toBe(false);
    expect(isClaimComment('```\nCan I work on this?\n```')).toBe(false);
    expect(isClaimComment('You can type `/assign` to claim issues.')).toBe(false);
  });

  it('rejects negative statements, unassign requests, and non-claim comments', () => {
    expect(isClaimComment("Please don't assign me yet.")).toBe(false);
    expect(isClaimComment('Do not assign this to me.')).toBe(false);
    expect(isClaimComment('Can you unassign me from this?')).toBe(false);
    expect(isClaimComment('I reproduced this on Windows 11.')).toBe(false);
    expect(isClaimComment('')).toBe(false);
    expect(isClaimComment(null)).toBe(false);
  });
});

describe('isBotSender and isMaintainer', () => {
  it('identifies bots by type or [bot] suffix', () => {
    expect(isBotSender({ login: 'github-actions[bot]', type: 'Bot' })).toBe(true);
    expect(isBotSender({ login: 'dependabot[bot]', type: 'User' })).toBe(true);
    expect(isBotSender({ login: 'octocat', type: 'User' })).toBe(false);
    expect(isBotSender(null)).toBe(true);
  });

  it('matches maintainer allowlist case-insensitively', () => {
    expect(MAINTAINER_ALLOWLIST.has('divshekhar')).toBe(true);
    expect(isMaintainer('divshekhar')).toBe(true);
    expect(isMaintainer('DivShekhar')).toBe(true);
    expect(isMaintainer('contributor1')).toBe(false);
  });
});

describe('timeline helpers', () => {
  it('picks the most recent assigned event for the current assignee', () => {
    const timeline = [
      {
        event: 'assigned',
        created_at: '2026-11-01T00:00:00Z',
        assignee: { login: 'old-user' },
      },
      {
        event: 'unassigned',
        created_at: '2026-11-05T00:00:00Z',
        assignee: { login: 'old-user' },
      },
      {
        event: 'assigned',
        created_at: '2026-11-10T12:00:00Z',
        assignee: { login: 'Alice' },
      },
      {
        event: 'assigned',
        created_at: '2026-11-15T12:00:00Z',
        assignee: { login: 'alice' },
      },
    ];
    expect(findAssignedAt(timeline, 'alice')).toBe('2026-11-15T12:00:00Z');
  });

  it('detects linked open PRs via cross-referenced and connected events', () => {
    expect(
      hasLinkedOpenPR([
        {
          event: 'cross-referenced',
          source: { issue: { state: 'open', pull_request: { url: 'https://...' } } },
        },
      ]),
    ).toBe(true);

    expect(
      hasLinkedOpenPR([
        {
          event: 'cross-referenced',
          source: { issue: { state: 'closed', pull_request: { url: 'https://...' } } },
        },
      ]),
    ).toBe(false);

    expect(
      hasLinkedOpenPR([
        {
          event: 'cross-referenced',
          source: { issue: { state: 'open' } },
        },
      ]),
    ).toBe(false);

    expect(
      hasLinkedOpenPR([
        {
          event: 'connected',
          subject: { state: 'open', pull_request: { url: 'https://...' } },
        },
      ]),
    ).toBe(true);

    expect(
      hasLinkedOpenPR([
        {
          event: 'connected',
          subject: { state: 'closed', pull_request: { url: 'https://...' } },
        },
      ]),
    ).toBe(false);
  });

  it('computes days since assignment and matches idempotent checkin markers', () => {
    const assignedAt = '2026-11-20T00:00:00.000Z';
    const day4 = new Date('2026-11-24T00:00:00.000Z');
    expect(computeDaysSince(assignedAt, day4)).toBe(CHECKIN_DAYS);
    expect(UNASSIGN_DAYS).toBe(6);

    const marker = checkinMarkerFor(assignedAt);
    expect(hasCheckinForAssignment([{ body: `Checking in!\n${marker}` }], assignedAt)).toBe(true);
    expect(
      hasCheckinForAssignment([{ body: `Checking in!\n${marker}` }], '2026-11-25T00:00:00.000Z'),
    ).toBe(false);
  });
});

describe('handleClaimComment', () => {
  it('ignores PR comments, closed issues, bots, and non-claim comments', async () => {
    const github = makeMockGithub();

    const prRes = await handleClaimComment({
      github,
      context: makeIssueCommentContext({ isPR: true }),
    });
    expect(prRes.action).toBe('ignored');

    const closedRes = await handleClaimComment({
      github,
      context: makeIssueCommentContext({ state: 'closed' }),
    });
    expect(closedRes.action).toBe('ignored');

    const botRes = await handleClaimComment({
      github,
      context: makeIssueCommentContext({ login: 'helper[bot]', senderType: 'Bot' }),
    });
    expect(botRes.action).toBe('ignored');

    const chatRes = await handleClaimComment({
      github,
      context: makeIssueCommentContext({ body: 'Thanks for the quick fix!' }),
    });
    expect(chatRes.action).toBe('ignored');

    expect(github.rest.issues.addAssignees).not.toHaveBeenCalled();
    expect(github.rest.issues.createComment).not.toHaveBeenCalled();
  });

  it('assigns an unassigned issue when contributor has 0 active issues and posts welcome comment', async () => {
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({ data: [] }),
    });
    const res = await handleClaimComment({
      github,
      context: makeIssueCommentContext({
        body: 'Can I work on this?',
        login: 'alice',
        issueNumber: 99,
      }),
    });

    expect(res).toEqual({ action: 'assigned', assignee: 'alice', dryRun: false });
    expect(github.rest.issues.addAssignees).toHaveBeenCalledWith({
      owner: 'reticlehq',
      repo: 'reticle',
      issue_number: 99,
      assignees: ['alice'],
    });
    const commentBody = github.rest.issues.createComment.mock.calls[0][0].body;
    expect(commentBody).toContain('Closes #99');
    expect(commentBody).toContain('git commit -s');
    expect(commentBody).toContain('pnpm verify');
    expect(commentBody).toContain('Day 4');
    expect(commentBody).toContain('Day 6');
  });

  it('blocks assignment when non-maintainer already has an open issue assigned (ignoring open PRs)', async () => {
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [
          { number: 12, pull_request: { url: 'https://api.github.com/pulls/12' } },
          { number: 2408 },
        ],
      }),
    });

    const res = await handleClaimComment({
      github,
      context: makeIssueCommentContext({ body: '/assign', login: 'alice', issueNumber: 2500 }),
    });

    expect(res).toEqual({ action: 'blocked-active-issue', activeIssues: [2408] });
    expect(github.rest.issues.addAssignees).not.toHaveBeenCalled();
    const commentBody = github.rest.issues.createComment.mock.calls[0][0].body;
    expect(commentBody).toContain('#2408');
    expect(commentBody).not.toContain('#12');
  });

  it('allows assignment when contributor only has an open PR assigned (not an issue)', async () => {
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [{ number: 12, pull_request: { url: 'https://api.github.com/pulls/12' } }],
      }),
    });

    const res = await handleClaimComment({
      github,
      context: makeIssueCommentContext({ body: '/claim', login: 'alice', issueNumber: 55 }),
    });

    expect(res.action).toBe('assigned');
    expect(github.rest.issues.addAssignees).toHaveBeenCalledTimes(1);
  });

  it('exempts maintainers in MAINTAINER_ALLOWLIST from the 1-issue limit', async () => {
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({ data: [{ number: 100 }, { number: 101 }] }),
    });

    const res = await handleClaimComment({
      github,
      context: makeIssueCommentContext({ body: '/assign', login: 'divshekhar', issueNumber: 200 }),
    });

    expect(res.action).toBe('assigned');
    expect(github.rest.issues.addAssignees).toHaveBeenCalledTimes(1);
  });

  it('replies cleanly when issue is already assigned to self or another user', async () => {
    const githubSelf = makeMockGithub();
    const selfRes = await handleClaimComment({
      github: githubSelf,
      context: makeIssueCommentContext({
        login: 'Alice',
        assignees: [{ login: 'alice' }],
      }),
    });
    expect(selfRes.action).toBe('already-assigned-self');
    expect(githubSelf.rest.issues.addAssignees).not.toHaveBeenCalled();

    const githubOther = makeMockGithub();
    const otherRes = await handleClaimComment({
      github: githubOther,
      context: makeIssueCommentContext({
        login: 'bob',
        assignees: [{ login: 'alice' }],
      }),
    });
    expect(otherRes.action).toBe('already-assigned-other');
    expect(githubOther.rest.issues.addAssignees).not.toHaveBeenCalled();
    expect(githubOther.rest.issues.createComment.mock.calls[0][0].body).toContain('@alice');
  });
});

describe('runStaleUnassign', () => {
  const NOW = new Date('2026-11-29T00:00:00.000Z');

  it('does nothing at Day 3', async () => {
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [{ number: 10, assignees: [{ login: 'alice' }] }],
      }),
      listEventsForTimeline: vi.fn().mockResolvedValue({
        data: [
          {
            event: 'assigned',
            created_at: '2026-11-26T00:00:00.000Z',
            assignee: { login: 'alice' },
          },
        ],
      }),
    });

    const summary = await runStaleUnassign({
      github,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      now: () => NOW,
    });

    expect(summary.checkedIn).toEqual([]);
    expect(summary.unassigned).toEqual([]);
    expect(github.rest.issues.createComment).not.toHaveBeenCalled();
    expect(github.rest.issues.removeAssignees).not.toHaveBeenCalled();
  });

  it('posts an idempotent Day 4 check-in once and skips a second run', async () => {
    const assignedAt = '2026-11-24T12:00:00.000Z';
    const githubFirst = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [{ number: 11, assignees: [{ login: 'alice' }] }],
      }),
      listEventsForTimeline: vi.fn().mockResolvedValue({
        data: [{ event: 'assigned', created_at: assignedAt, assignee: { login: 'alice' } }],
      }),
      listComments: vi.fn().mockResolvedValue({ data: [] }),
    });

    const first = await runStaleUnassign({
      github: githubFirst,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      now: () => NOW,
    });
    expect(first.checkedIn).toEqual([11]);
    const body = githubFirst.rest.issues.createComment.mock.calls[0][0].body;
    expect(body).toContain(checkinMarkerFor(assignedAt));

    const githubSecond = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [{ number: 11, assignees: [{ login: 'alice' }] }],
      }),
      listEventsForTimeline: vi.fn().mockResolvedValue({
        data: [{ event: 'assigned', created_at: assignedAt, assignee: { login: 'alice' } }],
      }),
      listComments: vi.fn().mockResolvedValue({ data: [{ body }] }),
    });

    const second = await runStaleUnassign({
      github: githubSecond,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      now: () => NOW,
    });
    expect(second.checkedIn).toEqual([]);
    expect(githubSecond.rest.issues.createComment).not.toHaveBeenCalled();
  });

  it('unassigns and posts a release comment at Day 6 when no open PR is linked', async () => {
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [{ number: 12, assignees: [{ login: 'alice' }] }],
      }),
      listEventsForTimeline: vi.fn().mockResolvedValue({
        data: [
          {
            event: 'assigned',
            created_at: '2026-11-23T00:00:00.000Z',
            assignee: { login: 'alice' },
          },
        ],
      }),
    });

    const summary = await runStaleUnassign({
      github,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      now: () => NOW,
    });

    expect(summary.unassigned).toEqual([12]);
    expect(github.rest.issues.removeAssignees).toHaveBeenCalledWith({
      owner: 'reticlehq',
      repo: 'reticle',
      issue_number: 12,
      assignees: ['alice'],
    });
    expect(github.rest.issues.createComment).toHaveBeenCalledTimes(1);
  });

  it('skips unassign and check-in when an open PR is linked or assignee is a maintainer', async () => {
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [
          { number: 13, assignees: [{ login: 'alice' }] },
          { number: 14, assignees: [{ login: 'divshekhar' }] },
        ],
      }),
      listEventsForTimeline: vi.fn().mockResolvedValue({
        data: [
          {
            event: 'assigned',
            created_at: '2026-11-10T00:00:00.000Z',
            assignee: { login: 'alice' },
          },
          {
            event: 'cross-referenced',
            source: { issue: { state: 'open', pull_request: { url: 'https://...' } } },
          },
        ],
      }),
    });

    const summary = await runStaleUnassign({
      github,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      now: () => NOW,
    });

    expect(summary.unassigned).toEqual([]);
    expect(summary.checkedIn).toEqual([]);
    expect(github.rest.issues.removeAssignees).not.toHaveBeenCalled();
    expect(github.rest.issues.createComment).not.toHaveBeenCalled();
  });

  it('respects dry_run mode without making any write API calls', async () => {
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [{ number: 15, assignees: [{ login: 'alice' }] }],
      }),
      listEventsForTimeline: vi.fn().mockResolvedValue({
        data: [
          {
            event: 'assigned',
            created_at: '2026-11-20T00:00:00.000Z',
            assignee: { login: 'alice' },
          },
        ],
      }),
    });

    const summary = await runStaleUnassign({
      github,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      dryRun: true,
      now: () => NOW,
    });

    expect(summary.unassigned).toEqual([15]);
    expect(github.rest.issues.removeAssignees).not.toHaveBeenCalled();
    expect(github.rest.issues.createComment).not.toHaveBeenCalled();
  });

  it('resets the SLA clock when an issue is re-assigned to a new contributor', async () => {
    const firstAssigned = '2026-11-10T00:00:00.000Z';
    const secondAssigned = '2026-11-27T00:00:00.000Z';
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [{ number: 16, assignees: [{ login: 'bob' }] }],
      }),
      listEventsForTimeline: vi.fn().mockResolvedValue({
        data: [
          { event: 'assigned', created_at: firstAssigned, assignee: { login: 'alice' } },
          {
            event: 'unassigned',
            created_at: '2026-11-16T00:00:00.000Z',
            assignee: { login: 'alice' },
          },
          { event: 'assigned', created_at: secondAssigned, assignee: { login: 'bob' } },
        ],
      }),
    });

    const summary = await runStaleUnassign({
      github,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      now: () => NOW,
    });

    expect(summary.unassigned).toEqual([]);
    expect(summary.checkedIn).toEqual([]);
    expect(summary.skipped).toEqual([{ number: 16, reason: 'within-sla' }]);
  });

  it('posts a fresh Day 4 check-in for a new assignment even if a previous assignment had one', async () => {
    const oldAssigned = '2026-11-01T00:00:00.000Z';
    const newAssigned = '2026-11-24T12:00:00.000Z';
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [{ number: 17, assignees: [{ login: 'bob' }] }],
      }),
      listEventsForTimeline: vi.fn().mockResolvedValue({
        data: [
          { event: 'assigned', created_at: oldAssigned, assignee: { login: 'alice' } },
          { event: 'assigned', created_at: newAssigned, assignee: { login: 'bob' } },
        ],
      }),
      listComments: vi.fn().mockResolvedValue({
        data: [{ body: `Old checkin\n${checkinMarkerFor(oldAssigned)}` }],
      }),
    });

    const summary = await runStaleUnassign({
      github,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      now: () => NOW,
    });

    expect(summary.checkedIn).toEqual([17]);
    expect(github.rest.issues.createComment.mock.calls[0][0].body).toContain(
      checkinMarkerFor(newAssigned),
    );
  });

  it('unassigns only non-maintainer assignees when co-assigned with a maintainer', async () => {
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [{ number: 18, assignees: [{ login: 'divshekhar' }, { login: 'bob' }] }],
      }),
      listEventsForTimeline: vi.fn().mockResolvedValue({
        data: [
          { event: 'assigned', created_at: '2026-11-20T00:00:00.000Z', assignee: { login: 'bob' } },
        ],
      }),
    });

    const summary = await runStaleUnassign({
      github,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      now: () => NOW,
    });

    expect(summary.unassigned).toEqual([18]);
    expect(github.rest.issues.removeAssignees).toHaveBeenCalledWith({
      owner: 'reticlehq',
      repo: 'reticle',
      issue_number: 18,
      assignees: ['bob'],
    });
  });

  it('skips safely when timeline has no matching assigned event', async () => {
    const github = makeMockGithub({
      listForRepo: vi.fn().mockResolvedValue({
        data: [{ number: 19, assignees: [{ login: 'alice' }] }],
      }),
      listEventsForTimeline: vi.fn().mockResolvedValue({ data: [] }),
    });

    const summary = await runStaleUnassign({
      github,
      context: { repo: { owner: 'reticlehq', repo: 'reticle' } },
      now: () => NOW,
    });

    expect(summary.skipped).toEqual([{ number: 19, reason: 'missing-assigned-event' }]);
    expect(github.rest.issues.removeAssignees).not.toHaveBeenCalled();
  });
});

describe('additional claim and edge-case checks', () => {
  it('handles tilde fences, CRLF quotes, and dryRun on handleClaimComment', async () => {
    const crlf = '> /assign\r\n~~~\r\n/claim\r\n~~~\r\nI would like to work on this';
    expect(stripQuotedAndCodeBlocks(crlf)).toBe('I would like to work on this');
    expect(isClaimComment(crlf)).toBe(true);
    expect(isClaimComment('What is the claim policy?')).toBe(false);

    const github = makeMockGithub();
    const dryRes = await handleClaimComment({
      github,
      context: makeIssueCommentContext({
        body: 'May I take this?',
        login: 'carol',
        issueNumber: 77,
      }),
      dryRun: true,
    });
    expect(dryRes).toEqual({ action: 'assigned', assignee: 'carol', dryRun: true });
    expect(github.rest.issues.addAssignees).not.toHaveBeenCalled();
    expect(github.rest.issues.createComment).not.toHaveBeenCalled();
  });

  it('handles invalid inputs in timeline helpers gracefully', () => {
    expect(findAssignedAt(null, 'alice')).toBeNull();
    expect(findAssignedAt([{ event: 'assigned', created_at: 'bad-date' }], 'alice')).toBeNull();
    expect(
      findAssignedAt([{ event: 'assigned', created_at: '2026-11-01T00:00:00Z' }], 'alice'),
    ).toBe('2026-11-01T00:00:00Z');
    expect(hasLinkedOpenPR(null)).toBe(false);
    expect(
      hasLinkedOpenPR([{ event: 'connected', subject_type: 'PullRequest', state: 'open' }]),
    ).toBe(true);
    expect(computeDaysSince('invalid-iso')).toBeNull();
  });
});
