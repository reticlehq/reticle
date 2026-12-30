import { describe, expect, it } from 'vitest';
import { statusPayload, strandedClientsNote, unsavedOriginsNote } from './status-payload.js';

// #812: `restart --force` upgraded the daemon past the agent's own MCP server, which a running
// agent cannot restart, and nothing said so first.
describe('a restart that would strand attached agents', () => {
  it('names the older versions and how to restart at theirs', () => {
    const note = strandedClientsNote({ mcpPeers: ['3.5.0', '3.5.0', '3.6.0'] }, '3.6.0');
    expect(note).toContain('3 agent MCP server(s) are attached at 3.5.0');
    expect(note).toContain('npx @reticlehq/server@3.5.0 restart');
  });

  it('says nothing when every attached agent matches, or the daemon did not say', () => {
    expect(strandedClientsNote({ mcpPeers: ['3.6.0'] }, '3.6.0')).toBeUndefined();
    expect(strandedClientsNote(undefined, '3.6.0')).toBeUndefined();
    expect(strandedClientsNote({ running: true }, '3.6.0')).toBeUndefined();
  });
});

describe('unsaved allowed origins across daemon restart (#2653)', () => {
  it('includes allowedOrigins in statusPayload only when non-empty', () => {
    const none = statusPayload(0, []);
    expect('allowedOrigins' in none).toBe(false);

    const active = statusPayload(
      0,
      [],
      undefined,
      undefined,
      undefined,
      [],
      [],
      undefined,
      undefined,
      ['http://myapp.test:5173'],
    );
    expect(active.allowedOrigins).toEqual(['http://myapp.test:5173']);
  });

  it('warns and names the save command when a running daemon allows unsaved origins', () => {
    const note = unsavedOriginsNote({ allowedOrigins: ['http://myapp.test:5173'] }, undefined);
    expect(note).toContain('http://myapp.test:5173');
    expect(note).toContain('reticle config --allowed-origins http://myapp.test:5173');
  });

  it('keeps already-saved origins in the suggested save command', () => {
    const note = unsavedOriginsNote(
      { allowedOrigins: ['http://a.test:5173', 'http://b.test:5173'] },
      ['http://a.test:5173'],
    );
    expect(note).toContain('this daemon allows http://b.test:5173');
    expect(note).toContain(
      'reticle config --allowed-origins http://a.test:5173,http://b.test:5173',
    );
  });

  it('says nothing when every active origin is already covered or none are configured', () => {
    expect(
      unsavedOriginsNote({ allowedOrigins: ['http://myapp.test:5173'] }, [
        'http://MyApp.test:5173/',
      ]),
    ).toBeUndefined();
    expect(unsavedOriginsNote({ running: true }, undefined)).toBeUndefined();
    expect(unsavedOriginsNote(undefined, undefined)).toBeUndefined();
  });
});
