import { useEffect, useState } from 'react';
import { AlertTriangle, Cpu, Download, HardDrive, MemoryStick, Play, Power, Search, ShieldCheck, Store, Trash2 } from 'lucide-react';
import { Events, type AndroidApp, type AndroidState } from '@tvbox/shared';
import { act, errorText, isOwner, request, useStore } from '../store/store';
import { Empty, Section, Spinner, cx } from '../components/ui';

/**
 * Android with Google Play on the TV PC (Google TV in Google's emulator): Spotify, Twitch,
 * Кинопоиск and the rest of the Play Store, driven from this remote. Heavy: the page says
 * honestly what the PC can do before anything is downloaded.
 */
export const ANDROID_WINDOW = 'TVBox Android';

export const ANDROID_ERRORS: Record<string, string> = {
  android_no_virtualization: 'Компьютер не даёт Android аппаратную виртуализацию — включите её ниже',
  android_boot_timeout: 'Android слишком долго запускается — попробуйте ещё раз, первый запуск самый долгий',
  android_not_installed: 'Android ещё не установлен',
  android_hardware: 'Этот компьютер не потянет Android',
  android_catalog: 'Не удалось получить список пакетов у Google — проверьте интернет на ТВ',
  android_download_failed: 'Загрузка прервалась — нажмите «Установить» ещё раз, она продолжится с того же места',
  android_download_corrupt: 'Файл скачался с ошибкой — попробуйте ещё раз',
  android_unpack_failed: 'Не удалось распаковать — проверьте свободное место на диске C:',
  hypervisor_declined: 'Windows не разрешила включить виртуализацию (нужно нажать «Да» на экране ТВ)',
};
const androidError = (e?: string) => (e ? ANDROID_ERRORS[e.split(':')[0]] || (e.startsWith('android_crashed') ? 'Android закрылся при запуске — подробности в журнале TVBox' : errorText(e)) : '');

/** Apps people come for: opened in Google Play (search) when not installed yet */
const SUGGESTED = [
  { name: 'Spotify', q: 'Spotify', color: '#1db954' },
  { name: 'Twitch', q: 'Twitch', color: '#9146ff' },
  { name: 'Кинопоиск', q: 'Кинопоиск', color: '#ff6600' },
  { name: 'YouTube Music', q: 'YouTube Music', color: '#ff0033' },
];

export function AndroidPage() {
  const st = useStore((s) => s.android);
  const tvOnline = useStore((s) => s.presence.tvConnected);
  const owner = useStore(isOwner);
  const [loading, setLoading] = useState(true);
  const [unsupportedTv, setUnsupportedTv] = useState(false);
  const [apps, setApps] = useState<AndroidApp[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!tvOnline) return;
    void request<AndroidState>(Events.ANDROID_GET, undefined, 40000).then((r) => {
      setLoading(false);
      if (r.ok && r.data) useStore.setState({ android: r.data });
      else if (r.error === 'tv_outdated' || r.error === 'server_outdated') setUnsupportedTv(true);
    });
  }, [tvOnline]);

  const running = st?.phase === 'running';
  useEffect(() => {
    if (!running) return setApps(null);
    void request<AndroidApp[]>(Events.ANDROID_APPS).then((r) => r.ok && setApps(r.data || []));
  }, [running]);

  const run = async (key: string, event: string, data?: unknown, ok?: string) => {
    setBusy(key);
    await act(event, data, ok);
    setBusy(null);
  };

  if (!tvOnline) return <Empty icon={<Store size={28} />} title="Телевизор не в сети" text="Android живёт на компьютере у телевизора — включите его." />;
  if (unsupportedTv) return <Empty icon={<Store size={28} />} title="Нужен TVBox новее" text="Обновите TVBox на телевизоре и сервер (deploy.ps1) — тогда появится Android." />;
  if (loading && !st) return <div className="flex justify-center py-16 text-fg-muted"><Spinner size={22} /></div>;
  if (!st) return null;
  if (st.phase === 'unsupported') return <Empty icon={<Store size={28} />} title="Не для этой системы" text="Android в TVBox работает на Windows и Linux." />;

  const hw = st.hw;
  const installed = st.phase === 'installed' || st.phase === 'starting' || st.phase === 'running';
  return (
    <div className="flex flex-col gap-4">
      {/* what is it */}
      <div className="panel overflow-hidden p-5">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#3ddc84]/15 text-[#3ddc84]">
            <Store size={24} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[17px] font-extrabold">Android и Google Play</div>
            <div className="text-xs text-fg-dim">{st.image || 'Google TV'} · {installed ? (running ? 'работает' : st.phase === 'starting' ? 'запускается…' : 'установлен') : 'не установлен'}</div>
          </div>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-fg-muted">
          Настоящий Google TV на этом компьютере: приложения из Google Play — Spotify, Twitch, Кинопоиск и другие — открываются на весь экран, управление стрелками с пульта, текст — с телефона.
        </p>
      </div>

      {hw && <HardwareCard hw={hw} installed={installed} owner={owner} busy={busy} onEnable={() => void run('hv', Events.ANDROID_HYPERVISOR, undefined, 'На экране ТВ нажмите «Да», затем перезагрузите компьютер')} />}

      {st.error && <p className="rounded-2xl bg-bad/10 px-4 py-3 text-sm text-bad">{androidError(st.error)}</p>}

      {st.phase === 'installing' && (
        <Section title="Установка" icon={<Download size={18} />}>
          <p className="text-sm font-semibold">{st.step}</p>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-ink-750">
            <div className="h-full rounded-full bg-[#3ddc84] transition-[width] duration-500" style={{ width: `${Math.round((st.progress || 0) * 100)}%` }} />
          </div>
          <p className="mt-2 text-xs text-fg-dim">{Math.round((st.progress || 0) * 100)}% · около 1,3 ГБ, телевизор можно смотреть дальше. Если интернет оборвётся — загрузка продолжится с того же места.</p>
        </Section>
      )}

      {!installed && st.phase !== 'installing' && owner && hw && !hw.blocked && (
        <div className="panel p-5">
          <p className="text-sm leading-relaxed text-fg-muted">
            TVBox скачает с серверов Google эмулятор Android и образ Google TV (около 1,3 ГБ, на диске займёт 6–10 ГБ) в папку <b className="font-mono text-fg">C:\TVBoxAndroid</b>. Нажимая «Установить», вы принимаете{' '}
            <a className="text-ember underline" href="https://developer.android.com/studio/terms" target="_blank" rel="noreferrer">
              лицензию Android SDK
            </a>
            . Войти в Google на телевизоре нужно будет один раз.
          </p>
          <button className="btn-primary mt-4 w-full" disabled={busy === 'install'} onClick={() => void run('install', Events.ANDROID_INSTALL, { force: hw.weak }, 'Установка началась — прогресс здесь')}>
            {busy === 'install' ? <Spinner size={16} /> : <><Download size={16} /> {hw.weak ? 'Всё равно установить' : 'Установить Android'}</>}
          </button>
        </div>
      )}

      {installed && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <button className="btn-primary h-14" disabled={busy === 'open' || st.phase === 'starting'} onClick={() => void run('open', Events.ANDROID_OPEN, {}, running ? undefined : 'Запускаем Android — первый раз это несколько минут')}>
              {busy === 'open' || st.phase === 'starting' ? <Spinner size={16} /> : <><Play size={16} fill="currentColor" /> Открыть на ТВ</>}
            </button>
            <button className="btn-soft h-14" disabled={!running || busy === 'stop'} onClick={() => void run('stop', Events.ANDROID_STOP, undefined, 'Android выключен')}>
              {busy === 'stop' ? <Spinner size={16} /> : <><Power size={16} /> Выключить</>}
            </button>
          </div>
          {st.phase === 'starting' && <p className="text-center text-xs text-fg-dim">{st.step || 'Запускаем Android'}… Первый запуск — до нескольких минут, дальше — секунды.</p>}

          <Section title="Приложения" icon={<Store size={18} />}>
            {running && apps ? (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {apps.map((a) => (
                  <button key={a.pkg} className="flex h-20 flex-col items-center justify-center gap-1.5 rounded-2xl bg-ink-800 px-2 text-center transition hover:bg-ink-750" onClick={() => void act(Events.ANDROID_OPEN, { pkg: a.pkg })}>
                    <span className={cx('flex h-8 w-8 items-center justify-center rounded-xl text-sm font-extrabold', a.pkg === 'com.android.vending' ? 'bg-[#3ddc84]/20 text-[#3ddc84]' : 'bg-ink-700 text-fg')}>{a.name.charAt(0)}</span>
                    <span className="w-full truncate text-[12px] font-semibold">{a.name}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-sm text-fg-dim">{running ? 'Загружаем список…' : 'Список появится, когда Android запущен.'}</p>
            )}
            <div className="mt-4 text-[11px] font-bold uppercase tracking-wider text-fg-dim">Установить из Google Play</div>
            <div className="mt-2 flex flex-wrap gap-2">
              {SUGGESTED.map((s) => (
                <button key={s.q} className="flex items-center gap-2 rounded-full bg-ink-800 py-1.5 pl-1.5 pr-3.5 text-sm font-semibold transition hover:bg-ink-750" onClick={() => void act(Events.ANDROID_OPEN, { search: s.q }, 'Открываем Google Play на ТВ')}>
                  <span className="h-5 w-5 rounded-full" style={{ background: s.color }} />
                  {s.name}
                </button>
              ))}
              <PlaySearch />
            </div>
          </Section>

          {owner && (
            <button
              className="btn-ghost mx-auto text-sm text-fg-dim"
              disabled={busy === 'rm'}
              onClick={() => {
                if (window.confirm('Удалить Android с компьютера вместе со всеми его приложениями и входом в Google?')) void run('rm', Events.ANDROID_UNINSTALL, undefined, 'Android удалён');
              }}
            >
              <Trash2 size={15} /> Удалить Android{st.diskGb ? ` · освободит ${st.diskGb.toLocaleString('ru')} ГБ` : ''}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function PlaySearch() {
  const [q, setQ] = useState('');
  return (
    <form
      className="flex min-w-[12rem] flex-1 items-center gap-1 rounded-full bg-ink-800 pl-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (q.trim()) void act(Events.ANDROID_OPEN, { search: q.trim() }, 'Ищем в Google Play на ТВ');
        setQ('');
      }}
    >
      <Search size={14} className="text-fg-dim" />
      <input className="min-w-0 flex-1 bg-transparent py-1.5 text-sm outline-none placeholder:text-fg-dim" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Другое приложение" />
    </form>
  );
}

function HardwareCard({ hw, installed, owner, busy, onEnable }: { hw: NonNullable<AndroidState['hw']>; installed: boolean; owner: boolean; busy: string | null; onEnable: () => void }) {
  const row = (icon: React.ReactNode, label: string, value: string, ok: boolean | null) => (
    <div className="flex items-center gap-3 py-2">
      <span className="text-fg-dim">{icon}</span>
      <span className="flex-1 text-sm">{label}</span>
      <span className={cx('text-sm font-bold', ok === false ? 'text-warn' : ok ? 'text-ok' : 'text-fg-muted')}>{value}</span>
    </div>
  );
  return (
    <Section title="Этот компьютер" icon={<Cpu size={18} />}>
      <div className="divide-y divide-white/[0.05]">
        {row(<MemoryStick size={16} />, 'Память', `${hw.ramGb.toLocaleString('ru')} ГБ`, !hw.weak)}
        {row(<HardDrive size={16} />, 'Свободно на диске C:', `${hw.freeDiskGb.toLocaleString('ru')} ГБ`, hw.freeDiskGb >= 12)}
        {row(<ShieldCheck size={16} />, 'Аппаратная виртуализация', hw.virtualization === 'ok' ? 'есть' : hw.virtualization === 'off' ? 'выключена' : 'проверим при установке', hw.virtualization === 'ok' ? true : hw.virtualization === 'off' ? false : null)}
      </div>
      {hw.blocked && (
        <p className="mt-3 flex gap-2 rounded-2xl bg-bad/10 p-3 text-sm leading-snug text-bad">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {hw.blocked}. Spotify и Twitch работают и без Android: Twitch — в «Смотреть → Каналы», музыка — в «Музыке».
        </p>
      )}
      {!hw.blocked && hw.weak && (
        <p className="mt-3 flex gap-2 rounded-2xl bg-warn/10 p-3 text-sm leading-snug text-warn">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span>
            Android на {hw.ramGb.toLocaleString('ru')} ГБ памяти будет тесным: рядом с ним тормозят и TVBox, и Windows, видео может подёргиваться. Комфортно — от 16 ГБ.
            {!installed && ' Мы советуем обойтись без него: Twitch уже есть в «Смотреть → Каналы», музыка — в «Музыке».'}
          </span>
        </p>
      )}
      {hw.virtualization === 'off' && hw.canEnableHypervisor && owner && (
        <div className="mt-3 rounded-2xl bg-ink-800 p-3">
          <p className="text-sm leading-snug text-fg-muted">
            {hw.rebootNeeded
              ? 'Виртуализация включена — перезагрузите компьютер у телевизора, и Android заработает.'
              : 'Android нужна «Платформа низкоуровневой оболочки Windows». TVBox включит её сам: на экране ТВ Windows спросит разрешение, потом компьютер нужно перезагрузить. Если не поможет — виртуализацию (Intel VT-x / AMD-V) включают в BIOS.'}
          </p>
          {!hw.rebootNeeded && (
            <button className="btn-soft mt-2 w-full text-sm" disabled={busy === 'hv'} onClick={onEnable}>
              {busy === 'hv' ? <Spinner size={14} /> : 'Включить виртуализацию'}
            </button>
          )}
        </div>
      )}
    </Section>
  );
}
