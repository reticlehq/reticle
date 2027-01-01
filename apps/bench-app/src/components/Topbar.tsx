import { useApp, type ViewId } from '../store/store.js';
import { IconSearch } from './icons.js';

const TITLES: Record<ViewId, { title: string; sub: string }> = {
  overview: { title: 'Overview', sub: 'fleet health at a glance' },
  deployments: { title: 'Deployments', sub: 'every ship, every service' },
  compose: { title: 'Compose', sub: 'generate a release note' },
  diagnostics: { title: 'Diagnostics', sub: 'inject faults, watch the wire' },
  hostile: { title: 'Hostile', sub: 'a page that never goes quiet' },
  enterprise: { title: 'Enterprise', sub: 'ten thousand nodes, fifteen deep' },
  'saved-items': { title: 'Saved Items', sub: 'server-backed write · response-ignored fixture' },
  'expiring-auth': {
    title: 'Expiring Token',
    sub: '401 · refresh · retry once — the false-contradiction fixture',
  },
  awkward: { title: 'Awkward Controls', sub: 'file input · unnamed icon button · canvas' },
  'stale-race': { title: 'Stale Race', sub: 'fan-out · filter race' },
  'rule-pairs': { title: 'Rule Pairs', sub: 'echo · no effect · pagination' },
  'ack-pairs': { title: 'Ack Pairs', sub: 'acknowledged failed writes' },
  'claim-pairs': { title: 'Claim Pairs', sub: 'route · absence by testid' },
  'field-verdicts': { title: 'Field Verdicts', sub: 'covered click · typed secret' },
};

export function Topbar(): React.ReactElement {
  const view = useApp((s) => s.view);
  const setPalette = useApp((s) => s.setPalette);
  const signOut = useApp((s) => s.signOut);
  const auth = useApp((s) => s.auth);
  const t = TITLES[view];

  return (
    <header className="topbar">
      <div className="crumb">
        <span className="eyebrow">Reticle</span>
        <span className="sep">/</span>
        <h1>{t.title}</h1>
        <span style={{ color: 'var(--faint)', fontSize: 13 }}>{t.sub}</span>
      </div>
      <div className="spacer" />
      <button
        type="button"
        className="kbd-search"
        data-testid="cmdk-open"
        onClick={() => setPalette(true)}
      >
        <IconSearch size={15} />
        Search or jump to…
        <span className="kbd">⌘K</span>
      </button>
      <button type="button" className="kbd-search" data-testid="sign-out" onClick={() => signOut()}>
        Sign out
      </button>
      <div
        title={auth?.email}
        style={{
          width: 34,
          height: 34,
          borderRadius: 999,
          background: 'var(--reticle)',
          display: 'grid',
          placeItems: 'center',
          color: '#0a0b12',
          fontWeight: 800,
          fontSize: 13,
        }}
      >
        {(auth?.email ?? 'A')[0]?.toUpperCase()}
      </div>
    </header>
  );
}
