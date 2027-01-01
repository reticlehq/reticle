import { describe, expect, it } from 'vitest';
import { EventType, type ReticleEvent } from '@reticlehq/core';
import { findEchoMismatches } from './echo-mismatch.js';

/** What the finding says about a 200 answer to this write, or undefined when there is no finding. */
function finding(requestBody: unknown, responseBody: unknown): string | undefined {
  const event = {
    type: EventType.NET_REQUEST,
    t: 1,
    data: {
      id: 'n1',
      method: 'POST',
      url: '/api/members',
      status: 200,
      ok: true,
      requestBody: JSON.stringify(requestBody),
      responseBody: JSON.stringify(responseBody),
    },
  } as unknown as ReticleEvent;
  return findEchoMismatches([event])[0]?.counter;
}

const SUSPEND = { id: 7, status: 'suspended' };

/**
 * `{ status: "success", message: "updated" }` says how the call went. It does not say that the
 * server stored `success` in the `status` the request set to `suspended` (#1767).
 */
describe('findEchoMismatches: the result word of an envelope is not a stored field', () => {
  it.each(['success', 'ok', 'error', 'failed', 'SUCCESS'])(
    'has no finding for a status of "%s" next to a message',
    (status) => {
      expect(finding(SUSPEND, { status, message: 'updated' })).toBeUndefined();
    },
  );

  it('has no finding for a result word next to data that does not repeat the field', () => {
    expect(finding(SUSPEND, { status: 'success', data: { id: 7 } })).toBeUndefined();
  });

  it('has no finding when the record in data has the value that was asked for', () => {
    expect(
      finding(SUSPEND, { status: 'success', data: { id: 7, status: 'suspended' } }),
    ).toBeUndefined();
  });

  it('has no finding for a batch answer with one envelope per item', () => {
    expect(finding([SUSPEND], [{ status: 'success', message: 'updated' }])).toBeUndefined();
  });
});

describe('findEchoMismatches: a dropped write is still reported next to a result word', () => {
  it.each(['success', 'ok', 'error', 'failed'])(
    'reports a plain record whose stored status is "%s"',
    (status) => {
      expect(finding(SUSPEND, { id: 7, status })).toContain(`asked suspended, got ${status}`);
    },
  );

  it('reports the value in the record, and does not name the result word', () => {
    const counter = finding(SUSPEND, { status: 'success', data: { id: 7, status: 'active' } });
    expect(counter).toContain('asked suspended, got active');
    expect(counter).not.toContain('success');
  });

  it('reports a record that has a message field of its own', () => {
    expect(
      finding({ status: 'suspended', message: 'hi' }, { status: 'ok', message: 'hi' }),
    ).toContain('asked suspended, got ok');
  });

  it('reports a status next to a message when it is not a result word', () => {
    expect(finding(SUSPEND, { status: 'active', message: 'updated' })).toContain(
      'asked suspended, got active',
    );
  });

  it('reports a result word inside the record, where it is a stored value', () => {
    expect(
      finding(SUSPEND, { ok: true, saved: { id: 7, status: 'error', message: 'quota' } }),
    ).toContain('asked suspended, got error');
  });
});
