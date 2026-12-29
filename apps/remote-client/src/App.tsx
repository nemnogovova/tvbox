import { useEffect, useState } from 'react';
import { useStore } from './store/store';
import { AuthScreen, Backdrop } from './components/AuthScreen';
import { LinkPage } from './components/LinkPage';
import { JoinPage, NoHomeScreen } from './components/Homes';
import { Shell, useIsDesktop } from './components/Shell';
import { useNav, type Tab } from './store/nav';
import { useTvSettings } from './store/tvSettings';
import { MorePage, MORE_TITLES } from './pages/MorePage';
import { WatchPage } from './pages/WatchPage';
import { RemotePanel } from './components/RemotePanel';
import { GlobalInputs } from './components/GlobalInputs';
import { Spinner, Toasts } from './components/ui';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MusicPage } from './pages/MusicPage';
import { AppsPage } from './pages/AppsPage';
import { PartyPage } from './pages/PartyPage';
import { useBack } from './lib/back';

function usePath(): string {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const on = () => setPath(window.location.pathname);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  return path;
}

export default function App() {
  const auth = useStore((s) => s.auth);
  const path = usePath();
  const linkMatch = /^\/link\/?([A-Za-z0-9-]*)/.exec(path);
  const joinMatch = /^\/join\/?([A-Za-z0-9-]*)/.exec(path);
  const partyMatch = /^\/party\/([A-Za-z0-9-]+)/.exec(path);
  const user = useStore((s) => s.user);
  const tvId = useStore((s) => s.presence.tvId);

  let body;
  // guests of the jukebox: no account, nothing but the queue
  if (partyMatch)
    body = (
      <ErrorBoundary>
        <PartyPage code={partyMatch[1]} />
      </ErrorBoundary>
    );
  else if (linkMatch) body = <LinkPage initialCode={linkMatch[1] || ''} />;
  else if (joinMatch) body = <JoinPage initialCode={joinMatch[1] || ''} />;
  else if (auth === 'unknown')
    body = (
      <div className="relative flex h-full items-center justify-center">
        <Backdrop />
        <Spinner size={26} className="text-fg-muted" />
      </div>
    );
  else if (auth === 'anon') body = <AuthScreen />;
  // signed in, but no TV yet: connect one or join a home by invitation
  // (a server older than homes sends no homeId at all — then there is just its one TV)
  else if (user?.homeId === null) body = <NoHomeScreen />;
  // another home is a different TV: everything starts fresh
  else body = <Main key={JSON.stringify([user?.homeId, tvId])} />;

  return (
    <>
      {body}
      <Toasts />
    </>
  );
}

function Main() {
  const desktop = useIsDesktop();
  const tab = useNav((s) => s.tab);
  const go = useNav((s) => s.go);
  const more = useNav((s) => s.more);
  const resetTv = useTvSettings((s) => s.reset);
  // another home is another TV: its settings are loaded fresh
  useEffect(() => resetTv, [resetTv]);
  const effective: Tab = desktop && tab === 'remote' ? 'watch' : tab;
  // back from any tab leads to the remote first (phones), then out of the app
  useBack(!desktop && effective !== 'remote', () => go('remote'), 0);

  return (
    <>
      <Shell
        tab={effective}
        onTab={(t) => go(t)}
        title={effective === 'more' && more ? MORE_TITLES[more] : undefined}
        remote={
          <ErrorBoundary>
            <RemotePanel compact={!desktop} />
          </ErrorBoundary>
        }
        content={
          <ErrorBoundary resetKey={`${effective}:${more}`}>
          {effective === 'watch' ? (
            <WatchPage onWatch={() => !desktop && go('remote')} />
          ) : effective === 'apps' ? (
            <AppsPage />
          ) : effective === 'music' ? (
            <MusicPage />
          ) : effective === 'more' ? (
            <MorePage />
          ) : null}
          </ErrorBoundary>
        }
      />
      <GlobalInputs />
    </>
  );
}
