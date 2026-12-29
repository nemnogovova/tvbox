import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AppWindow, Clapperboard, Gamepad2, LayoutGrid, Library, Music2 } from 'lucide-react';
import { Events } from '@tvbox/shared';
import { act, isOwner, serverOutdated, useStore } from '../store/store';
import { APP_VERSION, newerVersion } from '../lib/releases';
import { useCast } from '../store/cast';
import { Logo } from './AuthScreen';
import { ScreenPicker } from './ScreenPicker';
import { cx } from './ui';

import type { Tab } from '../store/nav';

const NAV: { tab: Tab; label: string; icon: typeof Library }[] = [
  { tab: 'remote', label: 'Пульт', icon: Gamepad2 },
  { tab: 'watch', label: 'Смотреть', icon: Clapperboard },
  { tab: 'music', label: 'Музыка', icon: Music2 },
  { tab: 'apps', label: 'Игры', icon: AppWindow },
  { tab: 'more', label: 'Ещё', icon: LayoutGrid },
];

export function useIsDesktop(): boolean {
  const q = '(min-width: 1024px)';
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return m;
}

/** The server is older than this remote: new features would silently do nothing. */
function OutdatedBanner() {
  const outdated = useStore(serverOutdated);
  const tvVersion = useStore((st) => st.presence.tvVersion);
  const tvOnline = useStore((st) => st.presence.tvConnected);
  const owner = useStore(isOwner);
  const [updating, setUpdating] = useState(false);
  if (!outdated && tvOnline && tvVersion && newerVersion(APP_VERSION, tvVersion)) {
    return (
      <div className="mb-4 flex items-center gap-3 rounded-2xl border border-warn/30 bg-warn/10 px-4 py-3 text-[13px] leading-snug text-fg-muted">
        <span className="flex-1">
          <b className="text-warn">На телевизоре старый TVBox ({tvVersion}).</b> Новые функции пульта ({APP_VERSION}) там не заработают, пока его не обновить.
        </span>
        {owner && (
          <button
            className="btn-primary shrink-0 px-3 py-2 text-xs"
            disabled={updating}
            onClick={async () => {
              setUpdating(true);
              const r = await act(Events.TV_UPDATE, {}, 'ТВ скачивает обновление и перезапустится');
              if (!r.ok) setUpdating(false);
            }}
          >
            {updating ? 'Обновляем…' : 'Обновить ТВ'}
          </button>
        )}
      </div>
    );
  }
  if (!outdated) return null;
  return (
    <div className="mb-4 rounded-2xl border border-warn/30 bg-warn/10 px-4 py-3 text-[13px] leading-snug text-fg-muted">
      <b className="text-warn">Сервер TVBox устарел.</b> Каталог, игры, тачпад и открытие YouTube не заработают, пока его не обновить: на ПК запустите{' '}
      <code className="rounded bg-black/30 px-1.5 py-0.5 text-fg">deploy.ps1</code>.
    </div>
  );
}

export function Shell({
  tab,
  onTab,
  content,
  remote,
  title,
}: {
  tab: Tab;
  onTab: (t: Tab) => void;
  content: ReactNode;
  remote: ReactNode;
  /** Header on phones (the page's own heading is hidden there) */
  title?: string;
}) {
  const desktop = useIsDesktop();
  // every tab keeps its own scroll position: coming back lands where you left
  const mainRef = useRef<HTMLElement>(null);
  const scrolls = useRef(new Map<string, number>());
  const pageKey = `${tab}:${title || ''}`;
  const lastKey = useRef(pageKey);
  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el || lastKey.current === pageKey) return;
    lastKey.current = pageKey;
    el.scrollTop = scrolls.current.get(pageKey) ?? 0;
  }, [pageKey]);
  const onScroll = () => mainRef.current && scrolls.current.set(lastKey.current, mainRef.current.scrollTop);
  const activeDownloads = useStore((s) => s.torrents.filter((t) => t.status === 'downloading' || t.status === 'metadata').length);
  const casting = useCast((s) => !!s.session);
  const party = useStore((s) => !!s.party);
  const user = useStore((s) => s.user);
  /** a dot on a tab: something is going on there */
  const badge = (t: Tab): string | number | null => (t === 'watch' && activeDownloads ? activeDownloads : t === 'more' && (casting || party) ? '●' : null);

  if (desktop) {
    return (
      <div className="flex h-full">
        <nav className="flex w-60 shrink-0 flex-col border-r border-white/5 bg-ink-950/60 px-3 py-5">
          <div className="mb-8 flex items-center gap-3 px-3">
            <Logo size={34} />
            <span className="text-lg font-extrabold tracking-tight">TVBox</span>
          </div>
          {NAV.filter((n) => n.tab !== 'remote').map(({ tab: t, label, icon: Icon }) => (
            <button
              key={t}
              onClick={() => onTab(t)}
              className={cx(
                'mb-1 flex items-center gap-3 rounded-2xl px-4 py-3 text-sm font-bold transition',
                tab === t ? 'bg-white/[0.06] text-fg' : 'text-fg-dim hover:bg-white/[0.03] hover:text-fg-muted',
              )}
            >
              <Icon size={19} className={tab === t ? 'text-ember' : ''} />
              <span className="flex-1 text-left">{label}</span>
              {badge(t) && <span className="chip bg-ember/15 px-2 py-0.5 text-[11px] text-ember">{badge(t)}</span>}
            </button>
          ))}
          <div className="mt-auto px-3">
            <ScreenPicker />
            {user && <div className="mt-3 truncate text-xs text-fg-dim">{user.username ? `@${user.username}` : user.email || user.name}</div>}
          </div>
        </nav>
        <main ref={mainRef} onScroll={onScroll} className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-5xl px-8 py-8">
            <OutdatedBanner />
            <div key={pageKey} className="animate-page-in">
              {content}
            </div>
          </div>
        </main>
        <aside className="w-[400px] shrink-0 overflow-y-auto border-l border-white/5 bg-ink-950/40 px-5 py-6 xl:w-[430px]">{remote}</aside>
      </div>
    );
  }

  const current = NAV.find((n) => n.tab === tab);
  return (
    <div className="flex h-full flex-col">
      <header
        className="sticky top-0 z-30 flex items-center gap-3 border-b border-white/5 bg-ink-900/85 px-4 pb-3 backdrop-blur-xl"
        style={{ paddingTop: 'calc(var(--safe-top) + 12px)' }}
      >
        <Logo size={28} />
        <span className="min-w-0 flex-1 truncate text-base font-extrabold">{tab === 'remote' ? 'TVBox' : title || current?.label}</span>
        <ScreenPicker />
      </header>
      <main ref={mainRef} onScroll={onScroll} className="flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-2xl px-4 pb-28 pt-4">
          <OutdatedBanner />
          <div key={pageKey} className="animate-page-in">
            {tab === 'remote' ? remote : content}
          </div>
        </div>
      </main>
      <nav
        className="fixed inset-x-0 bottom-0 z-40 border-t border-white/5 bg-ink-900/90 backdrop-blur-xl"
        style={{ paddingBottom: 'var(--safe-bottom)' }}
      >
        <div className="relative mx-auto grid max-w-2xl grid-cols-5">
          {/* one pill glides to the chosen tab instead of jumping */}
          <span
            aria-hidden
            className="pointer-events-none absolute top-3 h-8 w-14 rounded-full bg-ember/15 transition-transform duration-[380ms] ease-[cubic-bezier(.3,1.25,.5,1)]"
            style={{ left: 'calc(10% - 28px)', transform: `translateX(calc(${Math.max(0, NAV.findIndex((n) => n.tab === tab))} * (min(100vw, 42rem) / 5)))` }}
          />
          {NAV.map(({ tab: t, label, icon: Icon }) => (
            <button
              key={t}
              onClick={() => onTab(t)}
              aria-current={tab === t ? 'page' : undefined}
              className={cx('relative flex min-w-0 flex-col items-center gap-1 pb-2.5 pt-3 text-[11px] font-bold transition', tab === t ? 'text-fg' : 'text-fg-dim')}
            >
              <span className={cx('relative flex h-8 w-14 items-center justify-center rounded-full transition-colors duration-300', tab === t && 'text-ember')}>
                <Icon size={21} strokeWidth={tab === t ? 2.4 : 2} />
              </span>
              {label}
              {badge(t) && <span className="absolute right-[24%] top-2.5 h-2 w-2 rounded-full bg-ember" />}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}
