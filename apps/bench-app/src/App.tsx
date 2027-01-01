import { useEffect } from 'react';
import { useApp } from './store/store.js';
import { Sidebar } from './components/Sidebar.js';
import { Topbar } from './components/Topbar.js';
import { Toasts } from './components/Toasts.js';
import { CommandPalette } from './components/CommandPalette.js';
import { Login } from './components/Login.js';
import { Overview } from './views/Overview.js';
import { Deployments } from './views/Deployments.js';
import { Hostile } from './views/Hostile.js';
import { Compose } from './views/Compose.js';
import { Diagnostics } from './views/Diagnostics.js';
import { Enterprise } from './views/Enterprise.js';
import { SavedItems } from './views/SavedItems.js';
import { ExpiringAuth } from './views/ExpiringAuth.js';
import { AwkwardControls } from './views/AwkwardControls.js';
import { StaleRace } from './views/StaleRace.js';
import { RulePairs } from './views/RulePairs.js';
import { AckPairs } from './views/AckPairs.js';
import { ClaimPairs } from './views/ClaimPairs.js';
import { FieldVerdicts } from './views/FieldVerdicts.js';

export function App(): React.ReactElement {
  const auth = useApp((s) => s.auth);
  const view = useApp((s) => s.view);
  const setPalette = useApp((s) => s.setPalette);

  // ⌘K / Ctrl-K opens the command palette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && 'k' === e.key.toLowerCase()) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPalette]);

  if (null === auth) {
    return <Login />;
  }

  return (
    <div className="shell">
      <Sidebar />
      <div className="main">
        <Topbar />
        <div className="content">
          {'overview' === view ? <Overview /> : null}
          {'deployments' === view ? <Deployments /> : null}
          {'compose' === view ? <Compose /> : null}
          {'diagnostics' === view ? <Diagnostics /> : null}
          {'hostile' === view ? <Hostile /> : null}
          {'enterprise' === view ? <Enterprise /> : null}
          {'saved-items' === view ? <SavedItems /> : null}
          {'expiring-auth' === view ? <ExpiringAuth /> : null}
          {'awkward' === view ? <AwkwardControls /> : null}
          {'stale-race' === view ? <StaleRace /> : null}
          {'rule-pairs' === view ? <RulePairs /> : null}
          {'ack-pairs' === view ? <AckPairs /> : null}
          {'claim-pairs' === view ? <ClaimPairs /> : null}
          {'field-verdicts' === view ? <FieldVerdicts /> : null}
        </div>
      </div>
      <Toasts />
      <CommandPalette />
    </div>
  );
}
