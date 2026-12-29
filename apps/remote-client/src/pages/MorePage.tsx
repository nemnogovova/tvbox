import type { ReactNode } from 'react';
import {
  Activity,
  Cast,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Home as HomeIcon,
  LayoutDashboard,
  PartyPopper,
  Shield,
  Smartphone,
  Tv,
  User as UserIcon,
  Youtube,
  Store,
} from 'lucide-react';
import { isOwner, useStore } from '../store/store';
import { useCast } from '../store/cast';
import { useNav, type MorePage as Page } from '../store/nav';
import { useTvSettings } from '../store/tvSettings';
import { useBack } from '../lib/back';
import { cx } from '../components/ui';
import { CastPage } from './CastPage';
import { ConnectionCard, IndexerCard, LinkDeviceCard, MediaSettingsCard, TvPowerCard, TvScreenCard, TvServerCard, YoutubeAdsCard } from './SettingsPage';
import { AccountCard, AppsCard, TvVersionRow, YoutubeAccountCard } from '../components/AccountSettings';
import { HomeCard, ServerCard } from '../components/Homes';
import { IdleEditor } from '../components/IdleEditor';
import { PartyCard } from '../components/PartyCard';
import { SystemPage } from './SystemPage';
import { AndroidPage } from './AndroidPage';
import { setPref } from '../lib/config';
import { Youtube as YtIcon, ChevronRight as Chev } from 'lucide-react';

/** Your YouTube library lives under Смотреть → Каналы → YouTube; this is the way there from the settings. */
function YoutubePhoneCard() {
  const go = useNav((s) => s.go);
  return (
    <button
      className="panel flex items-center gap-3 p-4 text-left"
      onClick={() => {
        setPref('live.kind', 'youtube');
        go('watch', 'channels');
      }}
    >
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#ff0033]/15 text-[#ff0033]">
        <YtIcon size={22} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-bold">YouTube на телефоне</span>
        <span className="block text-xs text-fg-dim">Подписки, плейлисты, лайки и комментарии — без телевизора перед глазами</span>
      </span>
      <Chev size={18} className="text-fg-dim" />
    </button>
  );
}

/**
 * "Ещё": things you do now and then (cast, guest jukebox) and every setting, grouped by what it
 * is about. Each group opens as its own page — no endless scroll through unrelated cards.
 */
interface Entry {
  id: Page;
  title: string;
  icon: typeof Tv;
  /** a short line under the title: the current state, not a description */
  sub?: string;
  ownerOnly?: boolean;
  adminOnly?: boolean;
}

export const MORE_TITLES: Record<Page, string> = {
  cast: 'Трансляция',
  party: 'Гостевой джукбокс',
  tv: 'Телевизор',
  youtube: 'YouTube',
  media: 'Медиатека и каталог',
  idle: 'Экран ожидания',
  home: 'Дом и люди',
  account: 'Аккаунт',
  device: 'Это устройство',
  server: 'Сервер',
  system: 'Состояние компьютера',
  android: 'Android и Google Play',
};

export function MorePage() {
  const page = useNav((s) => s.more);
  const open = useNav((s) => s.openMore);
  const go = useNav((s) => s.go);
  // Android back / Esc: from a settings page back to the list
  // pages that live inside another page go back there, the rest back to the list
  const parent: Page | null = page === 'system' ? 'tv' : null;
  useBack(page !== null, () => open(parent));
  if (page) return <SubPage page={page} parent={parent} onBack={() => open(parent)} onOpenMusic={() => go('music')} />;
  return <MoreList onOpen={open} />;
}

function MoreList({ onOpen }: { onOpen: (p: Page) => void }) {
  const owner = useStore(isOwner);
  const user = useStore((s) => s.user);
  const presence = useStore((s) => s.presence);
  const party = useStore((s) => s.party);
  const casting = useCast((s) => !!s.session);
  const yt = useStore((s) => s.youtube);
  const tv = useTvSettings((s) => s.s);
  const android = useStore((s) => s.android);

  const groups: { title: string; items: Entry[] }[] = [
    {
      title: 'Телевизор',
      items: [
        { id: 'tv', title: 'Телевизор', icon: Tv, sub: presence.tvConnected ? `В сети${presence.tvName ? ` · ${presence.tvName}` : ''}` : 'Не в сети' },
        {
          id: 'youtube',
          title: 'YouTube',
          icon: Youtube,
          ownerOnly: true,
          sub: [yt?.signedIn ? 'аккаунт подключён' : 'без аккаунта', tv?.sponsorSkip === 'auto' ? 'вставки пропускаются' : tv?.sponsorSkip === 'off' ? '' : 'кнопка «Пропустить»']
            .filter(Boolean)
            .join(' · '),
        },
        {
          id: 'android',
          title: 'Android и Google Play',
          icon: Store,
          sub: android?.phase === 'running' ? 'работает' : android?.phase === 'installing' ? `устанавливается · ${Math.round((android.progress || 0) * 100)}%` : android && ['installed', 'starting'].includes(android.phase) ? 'установлен' : 'Spotify, Кинопоиск и другие приложения',
        },
        { id: 'media', title: 'Медиатека и каталог', icon: FolderOpen, ownerOnly: true, sub: 'Папки, обложки, поиск раздач' },
        { id: 'idle', title: 'Экран ожидания', icon: LayoutDashboard, ownerOnly: true, sub: 'Часы, виджеты, заставка' },
      ],
    },
    {
      title: 'Люди и устройства',
      items: [
        { id: 'home', title: 'Дом и люди', icon: HomeIcon, sub: user?.homeName ? `«${user.homeName}» · ${presence.remotes.length} на пульте` : undefined },
        { id: 'account', title: 'Аккаунт', icon: UserIcon, sub: user ? user.name : undefined },
        { id: 'device', title: 'Это устройство', icon: Smartphone, sub: 'Вибрация, кнопки громкости, приложения' },
        { id: 'server', title: 'Сервер', icon: Shield, adminOnly: true, sub: 'Регистрация и аккаунты' },
      ],
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <h1 className="h-page">Ещё</h1>
      <div className="grid grid-cols-2 gap-3">
        <Tile icon={<Cast size={22} />} title="Трансляция" sub={casting ? 'идёт трансляция' : 'Файл, фото, экран, камера'} active={casting} onClick={() => onOpen('cast')} />
        <Tile icon={<PartyPopper size={22} />} title="Джукбокс" sub={party ? 'включён · QR на ТВ' : 'Гости ставят свои песни'} active={!!party} onClick={() => onOpen('party')} />
      </div>
      {groups.map((g) => {
        const items = g.items.filter((i) => (!i.ownerOnly || owner) && (!i.adminOnly || user?.admin));
        if (!items.length) return null;
        return (
          <section key={g.title}>
            <div className="label mb-2 px-1">{g.title}</div>
            <div className="panel divide-y divide-white/[0.05] overflow-hidden">
              {items.map((i) => (
                <button key={i.id} onClick={() => onOpen(i.id)} className="flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition hover:bg-white/[0.03] active:bg-white/[0.05]">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-ink-750 text-fg-muted">
                    <i.icon size={19} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-bold">{i.title}</span>
                    {i.sub && <span className="block truncate text-xs text-fg-dim">{i.sub}</span>}
                  </span>
                  <ChevronRight size={18} className="shrink-0 text-fg-dim" />
                </button>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Tile({ icon, title, sub, active, onClick }: { icon: ReactNode; title: string; sub: string; active?: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={cx('panel flex flex-col items-start gap-3 p-4 text-left transition active:scale-[0.98]', active ? 'border-ember/40 bg-ember/[0.07]' : 'hover:border-white/10')}
    >
      <span className={cx('flex h-11 w-11 items-center justify-center rounded-2xl', active ? 'bg-ember/20 text-ember' : 'bg-ink-750 text-fg-muted')}>{icon}</span>
      <span>
        <span className="flex items-center gap-1.5 text-[15px] font-extrabold">
          {title}
          {active && <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-ember" />}
        </span>
        <span className="mt-0.5 block text-xs leading-snug text-fg-dim">{sub}</span>
      </span>
    </button>
  );
}

function SubPage({ page, parent, onBack, onOpenMusic }: { page: Page; parent: Page | null; onBack: () => void; onOpenMusic: () => void }) {
  const owner = useStore(isOwner);
  const open = useNav((s) => s.openMore);
  let body: ReactNode;
  switch (page) {
    case 'cast':
      body = <CastPage />;
      break;
    case 'party':
      body = <PartyCard />;
      break;
    case 'tv':
      body = (
        <>
          <TvPowerCard />
          {owner && <TvScreenCard />}
          {owner && <TvServerCard />}
          {owner && <TvVersionRow />}
          {owner && (
            <button onClick={() => open('system')} className="panel flex items-center gap-3.5 px-4 py-3.5 text-left transition hover:border-white/10">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-ink-750 text-fg-muted">
                <Activity size={19} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-bold">Состояние компьютера</span>
                <span className="block truncate text-xs text-fg-dim">Загрузка, температуры, диски, программы</span>
              </span>
              <ChevronRight size={18} className="text-fg-dim" />
            </button>
          )}
        </>
      );
      break;
    case 'youtube':
      body = (
        <>
          <YoutubePhoneCard />
          <YoutubeAdsCard />
          <YoutubeAccountCard />
        </>
      );
      break;
    case 'media':
      body = (
        <>
          <MediaSettingsCard />
          <IndexerCard />
        </>
      );
      break;
    case 'idle':
      body = <IdleEditor />;
      break;
    case 'home':
      body = (
        <>
          <LinkDeviceCard />
          <HomeCard />
        </>
      );
      break;
    case 'account':
      body = <AccountCard onOpenMusic={onOpenMusic} />;
      break;
    case 'device':
      body = (
        <>
          <ConnectionCard />
          <AppsCard />
        </>
      );
      break;
    case 'server':
      body = <ServerCard />;
      break;
    case 'system':
      body = owner ? <SystemPage /> : null;
      break;
    case 'android':
      body = <AndroidPage />;
      break;
    default:
      body = null;
  }
  return (
    <div className="flex animate-rise flex-col gap-4">
      <div className="-mt-1 flex items-center gap-1">
        <button className="btn-ghost -ml-3 px-3 py-2" onClick={onBack}>
          <ChevronLeft size={18} /> {parent ? MORE_TITLES[parent] : 'Ещё'}
        </button>
        <h1 className="ml-1 text-lg font-extrabold max-lg:hidden">{MORE_TITLES[page]}</h1>
      </div>
      {body}
    </div>
  );
}
