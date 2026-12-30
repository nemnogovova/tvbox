import { useEffect, useState } from 'react';
import {
  FolderPlus,
  Link2,
  Moon,
  Power,
  RefreshCw,
  RotateCw,
  Server,
  Smartphone,
  Tv,
  Unplug,
  X,
} from 'lucide-react';
import { Events, type IndexerKind, type IndexerStatus, type PowerAction, type SponsorSkipMode, type TvSettings } from '@tvbox/shared';
import { FastForward, FolderOpen, Minus, MonitorCog, Plus } from 'lucide-react';
import { useTvSettings } from '../store/tvSettings';
import { Clapperboard, House, Globe, PlugZap } from 'lucide-react';
import { act, changeServer, dropDirect, isOwner, request, setupDirect, useStore, errorText, toast } from '../store/store';
import { Section, Spinner, Toggle, cx } from '../components/ui';
import { AddTv } from '../components/ScreenPicker';
import { hostOf } from '../components/AuthScreen';
import { getPref, setPref } from '../lib/config';
import { isNative, openExternal, setVolumeKeysEnabled, startBackgroundControl, stopBackgroundControl } from '../lib/native';
import { hapticsAvailable, hapticsEnabled, setHapticsEnabled } from '../lib/haptics';
import { getToken } from '../lib/config';

export function TvPowerCard() {
  const presence = useStore((s) => s.presence);
  const owner = useStore(isOwner);
  const [confirm, setConfirm] = useState<PowerAction | 'unpair' | null>(null);

  const power = async (action: PowerAction) => {
    setConfirm(null);
    await act(Events.POWER, { action }, 'Команда отправлена');
  };

  const buttons: { action: PowerAction; label: string; icon: typeof Power; danger?: boolean }[] = [
    { action: 'sleep', label: 'Сон', icon: Moon },
    { action: 'reboot', label: 'Перезагрузка', icon: RotateCw },
    { action: 'shutdown', label: 'Выключить', icon: Power, danger: true },
  ];

  return (
    <Section
      title="Телевизор"
      icon={<Tv size={18} />}
      right={
        <span className={cx('chip', presence.tvConnected ? 'bg-ok/10 text-ok' : 'bg-bad/10 text-bad')}>
          <span className={cx('h-2 w-2 rounded-full', presence.tvConnected ? 'bg-ok' : 'bg-bad')} />
          {presence.tvConnected ? 'В сети' : 'Офлайн'}
        </span>
      }
    >
      <div className="text-sm text-fg-muted">
        {presence.tvName ? <>«{presence.tvName}»</> : 'Телевизор ещё не подключён'}
        {presence.remotes.length > 0 && <> · сейчас на пульте: {presence.remotes.map((r) => r.name.split(' ')[0]).join(', ')}</>}
      </div>
      {!presence.tvName && owner && (
        <p className="mt-3 text-sm leading-relaxed text-fg-dim">
          Нажмите «Добавить ТВ» вверху и отсканируйте QR-код с экрана телевизора.
        </p>
      )}
      {owner && (
        <>
          <div className="mt-4 grid grid-cols-3 gap-2">
            {buttons.map((b) => (
              <button
                key={b.action}
                disabled={!presence.tvConnected}
                onClick={() => (confirm === b.action ? void power(b.action) : setConfirm(b.action))}
                className={cx(
                  'flex flex-col items-center gap-2 rounded-2xl border px-2 py-3.5 text-xs font-bold transition disabled:opacity-40',
                  confirm === b.action
                    ? 'border-bad bg-bad/15 text-bad'
                    : b.danger
                      ? 'border-white/5 bg-ink-800 text-bad hover:border-bad/40'
                      : 'border-white/5 bg-ink-800 text-fg-muted hover:border-ember/40 hover:text-fg',
                )}
              >
                <b.icon size={20} />
                {confirm === b.action ? 'Точно?' : b.label}
              </button>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="btn-ghost px-3 py-2 text-xs" disabled={!presence.tvConnected} onClick={() => power('restart-app')}>
              <RefreshCw size={14} /> Перезапустить TVBox
            </button>
            {presence.tvName && (
              <button
                className={cx('btn-ghost px-3 py-2 text-xs', confirm === 'unpair' && 'text-bad')}
                onClick={async () => {
                  if (confirm !== 'unpair') return setConfirm('unpair');
                  setConfirm(null);
                  await act(Events.TV_UNPAIR, {}, 'Телевизор отвязан — подключите его заново по QR-коду');
                }}
              >
                <Unplug size={14} /> {confirm === 'unpair' ? 'Подтвердите отвязку' : 'Отвязать телевизор'}
              </button>
            )}
          </div>
        </>
      )}
    </Section>
  );
}

export function LinkDeviceCard() {
  return <Section title="Добавить телевизор" icon={<Link2 size={18} />}><AddTv /></Section>;
}

/** Loads the TV's settings once the TV is online; null while loading / offline. */
export function useTvSettingsLoaded(): TvSettings | null {
  const tvOnline = useStore((st) => st.presence.tvConnected);
  const s = useTvSettings((st) => st.s);
  const load = useTvSettings((st) => st.load);
  useEffect(() => {
    if (tvOnline) void load();
  }, [tvOnline, load]);
  return tvOnline ? s : null;
}

function Loading({ title, icon }: { title: string; icon: React.ReactNode }) {
  const tvOnline = useStore((st) => st.presence.tvConnected);
  return (
    <Section title={title} icon={icon}>
      {tvOnline ? (
        <div className="flex justify-center py-4">
          <Spinner />
        </div>
      ) : (
        <p className="text-sm text-fg-dim">Телевизор не в сети — настройки появятся, когда он подключится.</p>
      )}
    </Section>
  );
}

/** One switch with a title and an explanation. */
export function SettingRow({ title, text, children }: { title: string; text?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold">{title}</div>
        {text && <div className="text-xs leading-snug text-fg-dim">{text}</div>}
      </div>
      {children}
    </div>
  );
}

const SCALES = [
  { v: 0.8, label: 'S' },
  { v: 1, label: 'M' },
  { v: 1.2, label: 'L' },
  { v: 1.45, label: 'XL' },
];

/** How TVBox sits on the TV: interface size, whole PC or a second screen, autostart. */
/** Internet server or "home network only" (#17): the TV re-pairs with a new QR code. */
export function TvServerCard() {
  const s = useTvSettingsLoaded();
  const save = useTvSettings((st) => st.save);
  const direct = useStore((st) => st.link === 'direct');
  const loopback = useStore((st) => st.link === 'loopback');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!s?.server) return null; // TV older than 3.3
  const local = s.server.mode === 'local';
  const sw = async () => {
    setBusy(true);
    await act(Events.TV_SERVER_SET, { url: local ? 'cloud' : 'local' }, 'Телевизор переключается — на экране появится новый QR-код');
    setBusy(false);
    setConfirm(false);
  };
  return (
    <Section title="Связь телевизора" icon={local ? <House size={18} /> : <Globe size={18} />}>
      <p className="text-sm font-semibold">{local ? 'Без интернета — только домашняя сеть' : loopback ? 'Напрямую на этом компьютере' : direct ? 'Напрямую по Wi-Fi' : 'Через интернет-сервер'}</p>
      <p className="mt-1 text-xs leading-snug text-fg-dim">
        {local
          ? `Пульт открывается с самого телевизора: ${hostOf(s.server.url) || 'адрес в домашней сети'}. Работает, пока телефон в той же Wi-Fi сети.`
          : loopback ? 'Кнопки и тачпад работают локально. Сервер нужен для входа и выбора телевизора.' : 'Пульт работает откуда угодно. Если интернет-сервер недоступен, телевизор может работать без него — только в домашней сети.'}
      </p>
      {!local && s.lanDirect !== undefined && (
        <div className="mt-4 flex items-start gap-3 rounded-2xl bg-ink-800 p-3">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold">Напрямую по Wi-Fi</div>
            <p className="mt-0.5 text-xs leading-snug text-fg-dim">
              {s.lanDirect
                ? direct
                  ? 'Этот телефон сейчас управляет телевизором напрямую — быстрее и без интернета.'
                  : s.lanDirectInfo
                    ? `Включено${s.lanDirectInfo.clients ? ` · телефонов рядом: ${s.lanDirectInfo.clients}` : ''}. Работает в приложении TVBox для Android, когда телефон в той же Wi-Fi сети.`
                    : 'Не получилось открыть порт на телевизоре.'
                : 'Приложение на телефоне в той же Wi-Fi сети управляет телевизором без интернет-сервера: быстрее отклик, пульт работает, даже если интернет пропал. При включении Windows один раз спросит разрешение для сети — нажмите «Разрешить» (тачпадом пульта).'}
            </p>
          </div>
          <Toggle checked={!!s.lanDirect} onChange={(v) => void save({ lanDirect: v }).then(() => (v ? setTimeout(() => void setupDirect(), 800) : dropDirect()))} />
        </div>
      )}
      {confirm ? (
        <div className="mt-3 rounded-2xl bg-ink-800 p-3">
          <p className="text-xs leading-snug text-fg-muted">
            Телевизор отключится от этого пульта и покажет новый QR-код. Отсканируйте его телефоном{local ? '' : ' в той же Wi-Fi сети'} и войдите{local ? ' в свой аккаунт' : ' — первый аккаунт станет хозяином'}.
          </p>
          <div className="mt-3 flex gap-2">
            <button className="btn-soft flex-1 py-2 text-sm" onClick={() => setConfirm(false)}>
              Отмена
            </button>
            <button className="btn-primary flex-1 py-2 text-sm" disabled={busy} onClick={() => void sw()}>
              {busy ? <Spinner size={14} /> : 'Переключить'}
            </button>
          </div>
        </div>
      ) : (
        <button className="btn-soft mt-3 w-full py-2.5 text-sm" onClick={() => setConfirm(true)}>
          {local ? 'Подключить к интернет-серверу' : 'Работать без интернета'}
        </button>
      )}
    </Section>
  );
}

function shortAudioLabel(name: string) {
  return name.replace(/\s*\((NVIDIA|AMD|Intel[^)]*?) High Definition Audio[^)]*\)$/i, ' · $1')
    .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '');
}

export function TvScreenCard() {
  const s = useTvSettingsLoaded();
  const save = useTvSettings((st) => st.save);
  const saving = useTvSettings((st) => st.saving > 0);
  const load = useTvSettings(st => st.load);
  useEffect(() => { if (s && !saving) void load(true); }, [s?.displayMode, load]);
  if (!s) return <Loading title="Экран и звук" icon={<MonitorCog size={18} />} />;
  const scale = s.uiScale ?? 1;
  const mode = s.displayMode ?? 'appliance';
  const windowsOutput = s.audioDefault?.replace(/^.*? - /, '');
  const sameOutput = windowsOutput && windowsOutput === (s.audioCurrent || s.audioOutput?.label);
  const others = (s.displays || []).filter((d) => !d.primary);
  return (
    <Section title="Экран и звук" icon={<MonitorCog size={18} />} right={saving ? <Spinner size={16} /> : null}>
      <div className="flex flex-col gap-5">
        <div>
          <div className="flex items-baseline justify-between">
            <span className="text-sm font-semibold">Размер интерфейса</span>
            <span className="tabular text-xs font-bold text-fg-muted">{Math.round(scale * 100)}%</span>
          </div>
          <p className="text-xs leading-snug text-fg-dim">Меньше — для большого телевизора рядом, больше — если сидите далеко или экран маленький.</p>
          <div className="mt-3 grid grid-cols-4 gap-2" role="radiogroup" aria-label="Размер интерфейса">
            {SCALES.map((o) => (
              <button
                key={o.v}
                role="radio"
                aria-checked={Math.abs(scale - o.v) < 0.01}
                onClick={() => void save({ uiScale: o.v })}
                className={cx(
                  'rounded-2xl border py-2.5 font-extrabold transition',
                  Math.abs(scale - o.v) < 0.01 ? 'border-ember bg-ember/15 text-ember' : 'border-white/5 bg-ink-800 text-fg-muted hover:text-fg',
                )}
                style={{ fontSize: `${12 + o.v * 4}px` }}
              >
                {o.label}
              </button>
            ))}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <button className="icon-btn h-9 w-9 bg-ink-800" aria-label="Мельче" disabled={scale <= 0.6} onClick={() => void save({ uiScale: Math.round((scale - 0.05) * 100) / 100 })}>
              <Minus size={16} />
            </button>
            <span className="flex-1 text-center text-xs text-fg-dim">точнее — по 5%</span>
            <button className="icon-btn h-9 w-9 bg-ink-800" aria-label="Крупнее" disabled={scale >= 2} onClick={() => void save({ uiScale: Math.round((scale + 0.05) * 100) / 100 })}>
              <Plus size={16} />
            </button>
          </div>
        </div>

        <div>
          <span className="text-sm font-semibold">Как работает компьютер</span>
          <div className="mt-2 grid gap-2">
            <ModeOption
              active={mode === 'appliance'}
              title="Весь компьютер — TVBox"
              text="TVBox на весь главный экран и запускается вместе с компьютером. Компьютер становится приставкой."
              onClick={() => void save({ displayMode: 'appliance' })}
            />
            <ModeOption
              active={mode === 'screen'}
              title={s.audioOutputs ? 'Второй экран с общим звуком' : 'Только на телевизоре'}
              text={
                others.length
                  ? 'TVBox открывается на телевизоре, а монитор, мышь и клавиатура остаются для работы.'
                  : 'Подключите телевизор по HDMI вторым экраном — TVBox переедет на него сам. Пока второго экрана нет, TVBox будет обычным окном.'
              }
              onClick={() => void save({ displayMode: 'screen' })}
            />
            {s.audioOutputs && <ModeOption
              active={mode === 'independent'}
              title="Независимый телевизор"
              text="Вы работаете на основном мониторе. TVBox остаётся на втором экране со своей громкостью."
              onClick={() => !saving && void save({ displayMode: 'independent', displayId: others.find(d => d.id === s.displayId)?.id ?? others[0]?.id })}
            />}
          </div>
          {mode === 'independent' && <div className="mt-3 space-y-3 rounded-2xl bg-ink-800 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-bold">Устройства TVBox</span>
              <button className="flex items-center gap-1 py-1 text-xs font-semibold text-ember" disabled={saving} onClick={() => void load(true)}>
                <RefreshCw size={13} /> Обновить
              </button>
            </div>
            <label className="block text-xs font-semibold text-fg-muted">
              Экран
              <select className="field mt-1.5 w-full text-sm" disabled={saving || !others.length} value={s.displayId ?? ''} onChange={e => void save({ displayId: Number(e.target.value) })}>
                {s.displayId == null && <option value="" disabled>{others.length ? 'Автоматически' : 'Подключите второй экран'}</option>}
                {s.displayId != null && !others.some(d => d.id === s.displayId) && <option value={s.displayId} disabled>Экран отключён</option>}
                {others.map(d => <option key={d.id} value={d.id}>{d.label} · {d.width}×{d.height}</option>)}
              </select>
            </label>
            <label className="block text-xs font-semibold text-fg-muted">
              Вывод звука
              <select className="field mt-1.5 w-full text-sm" value={s.audioOutput?.id ?? ''} disabled={saving}
                onChange={e => void save({ audioOutput: s.audioOutputs?.find(d => d.id === e.target.value) ?? null })}>
                <option value="">{!s.audioOutput && s.audioCurrent ? 'Авто · ' + shortAudioLabel(s.audioCurrent) : 'По названию экрана'}</option>
                {s.audioOutput && !s.audioOutputs?.some(d => d.id === s.audioOutput?.id) && <option value={s.audioOutput.id} disabled>{s.audioOutput.label} · сохранён</option>}
                {s.audioOutputs?.map(d => <option key={d.id} value={d.id} title={d.label}>{shortAudioLabel(d.label)}</option>)}
              </select>
            </label>
            {s.audioStatus === 'no_screen' ? <p className="text-xs text-warn">Ждём второй экран. Окно скрыто, звук отключён. В Windows выберите Win + P → «Расширить».</p>
              : s.audioStatus === 'no_output' ? <p className="text-xs text-warn">Нет подходящего выхода. Выберите устройство выше. Пока звук выключен.</p>
              : s.audioStatus === 'failed' ? <p className="text-xs text-warn">Плеер не смог выбрать выход. Обновите список и выберите устройство.</p>
              : <p className="text-xs leading-relaxed text-fg-muted">Если ТВ отключится, окно скроется и звук не перейдёт на компьютер. Громкость пульта меняет громкость этого выхода в Windows.</p>}
            {sameOutput ? <p className="text-xs leading-relaxed text-warn">Windows тоже использует этот выход, поэтому громкость пульта меняет и звук компьютера. Для звука компьютера выберите колонки или наушники в Windows → Система → Звук.</p>
              : windowsOutput && <p className="break-words text-xs text-fg-muted">Звук Windows · {shortAudioLabel(windowsOutput)}</p>}
          </div>}
          {mode === 'screen' && others.length > 1 && (
            <select className="field mt-2" value={s.displayId ?? ''} onChange={(e) => void save({ displayId: Number(e.target.value) })}>
              <option value="" disabled>
                Выберите экран
              </option>
              {others.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label} · {d.width}×{d.height}
                </option>
              ))}
            </select>
          )}
        </div>

        <SettingRow title="Запуск вместе с Windows" text={mode === 'independent' ? 'TVBox дождётся подключения телевизора' : 'Открывать TVBox при входе в Windows'}>
          <Toggle checked={s.autostart} onChange={(v) => void save({ autostart: v })} />
        </SettingRow>
      </div>
    </Section>
  );
}

function ModeOption({ active, title, text, onClick }: { active: boolean; title: string; text: string; onClick: () => void }) {
  return (
    <button
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={cx('flex items-start gap-3 rounded-2xl border p-3.5 text-left transition', active ? 'border-ember/60 bg-ember/10' : 'border-white/5 bg-ink-800 hover:border-white/15')}
    >
      <span className={cx('mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2', active ? 'border-ember' : 'border-fg-dim')}>
        {active && <span className="h-2.5 w-2.5 rounded-full bg-ember" />}
      </span>
      <span>
        <span className="block text-sm font-bold">{title}</span>
        <span className="mt-0.5 block text-xs leading-snug text-fg-muted">{text}</span>
      </span>
    </button>
  );
}

const SPONSOR_OPTIONS: { value: SponsorSkipMode; title: string; text: string }[] = [
  { value: 'button', title: 'Кнопка «Пропустить»', text: 'На пульте и в уведомлении появляется большая кнопка, пока идёт вставка' },
  { value: 'auto', title: 'Пропускать сами', text: 'TVBox перематывает вставку и коротко сообщает об этом' },
  { value: 'off', title: 'Не трогать', text: 'Смотреть как есть' },
];

/** Ads the authors cut into their videos (SponsorBlock). */
export function YoutubeAdsCard() {
  const s = useTvSettingsLoaded();
  const save = useTvSettings((st) => st.save);
  const owner = useStore(isOwner);
  if (!s) return <Loading title="Реклама внутри роликов" icon={<FastForward size={18} />} />;
  const mode = s.sponsorSkip ?? 'button';
  return (
    <Section title="Реклама внутри роликов" icon={<FastForward size={18} />}>
      <p className="mb-3 text-sm leading-relaxed text-fg-muted">
        Рекламу YouTube TVBox убирает всегда. А эта — вшита автором прямо в видео: спонсоры, «подпишитесь», реклама своего мерча. Где она — знает открытая база SponsorBlock.
      </p>
      <div className="grid gap-2" role="radiogroup" aria-label="Реклама внутри роликов">
        {SPONSOR_OPTIONS.map((o) => (
          <ModeOption key={o.value} active={mode === o.value} title={o.title} text={o.text} onClick={() => owner && void save({ sponsorSkip: o.value })} />
        ))}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-fg-dim">TVBox не сообщает базе, что вы смотрите: запрос идёт по первым символам хеша ролика.</p>
    </Section>
  );
}

/** Library: TMDb key, folders on the TV PC, downloads, language. */
export function MediaSettingsCard() {
  const s = useTvSettingsLoaded();
  const save = useTvSettings((st) => st.save);
  const saving = useTvSettings((st) => st.saving > 0);
  const [dir, setDir] = useState('');
  if (!s) return <Loading title="Медиатека на ТВ" icon={<FolderOpen size={18} />} />;

  return (
    <Section title="Медиатека на ТВ" icon={<FolderOpen size={18} />} right={saving ? <Spinner size={16} /> : null}>
      <div className="flex flex-col gap-4">
        <div>
          <label className="label">Папки с фильмами и музыкой на ТВ-компьютере</label>
          <div className="mt-2 flex flex-col gap-1.5">
            {s.mediaDirs.map((d) => (
              <div key={d} className="flex items-center gap-2 rounded-xl bg-ink-800 px-3 py-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{d}</span>
                <button className="icon-btn h-7 w-7" aria-label={`Убрать ${d}`} onClick={() => save({ mediaDirs: s.mediaDirs.filter((x) => x !== d) })}>
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (dir.trim()) void save({ mediaDirs: [...s.mediaDirs, dir.trim()] }).then((ok) => ok && setDir(''));
            }}
          >
            <input className="field font-mono text-sm" value={dir} onChange={(e) => setDir(e.target.value)} placeholder="Ещё папка, например E:\Сериалы" />
            <button className="btn-soft" disabled={!dir.trim()} aria-label="Добавить папку">
              <FolderPlus size={18} />
            </button>
          </form>
        </div>

        <div>
          <label className="label">Папка для загрузок</label>
          <input
            className="field mt-2 font-mono text-sm"
            defaultValue={s.downloadDir}
            onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== s.downloadDir && void save({ downloadDir: e.target.value.trim() })}
          />
        </div>

        <div>
          <label className="label">Обложки и описания</label>
          <select className="field mt-2" value={s.language} onChange={(e) => void save({ language: e.target.value })}>
            <option value="ru-RU">На русском</option>
            <option value="en-US">На английском</option>
            <option value="sr-RS">На сербском</option>
          </select>
          <input
            className="field mt-2 font-mono text-sm"
            defaultValue={s.tmdbApiKey}
            placeholder="Ключ TMDb API (v3 или токен v4)"
            onBlur={(e) => e.target.value.trim() !== s.tmdbApiKey && void save({ tmdbApiKey: e.target.value.trim() })}
          />
          <p className="mt-1.5 text-xs text-fg-dim">Ключ нужен для каталога и обложек. Бесплатно: themoviedb.org → Настройки → API.</p>
        </div>

        <button className="btn-soft" onClick={() => act(Events.LIBRARY_RESCAN, {}, 'Медиатека обновляется')}>
          <RefreshCw size={16} /> Пересканировать медиатеку
        </button>
      </div>
    </Section>
  );
}

export function ConnectionCard() {
  const serverUrl = useStore((s) => s.serverUrl);
  const [volKeys, setVolKeys] = useState(getPref('volumeKeys', true));
  const [haptics, setHaptics] = useState(hapticsEnabled());
  const [bg, setBg] = useState(getPref('bgControl', true));
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState(serverUrl);
  const native = isNative();
  return (
    <Section title="Подключение" icon={native ? <Smartphone size={18} /> : <Server size={18} />}>
      {hapticsAvailable() && (
        <div className="mb-4 flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold">Виброотклик</div>
            <div className="text-xs text-fg-dim">Каждое нажатие ощущается — пультом можно пользоваться не глядя</div>
          </div>
          <Toggle
            checked={haptics}
            onChange={(v) => {
              setHaptics(v);
              setHapticsEnabled(v);
            }}
          />
        </div>
      )}
      {native && (
        <div className="mb-4 flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold">Кнопки громкости телефона</div>
            <div className="text-xs text-fg-dim">Управляют громкостью телевизора, пока открыт пульт</div>
          </div>
          <Toggle
            checked={volKeys}
            onChange={(v) => {
              setVolKeys(v);
              setPref('volumeKeys', v);
              void setVolumeKeysEnabled(v);
            }}
          />
        </div>
      )}
      {native && (
        <div className="mb-4 flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold">Управление при выключенном экране</div>
            <div className="text-xs text-fg-dim">Уведомление с кнопками и громкость ТВ кнопками телефона — даже на экране блокировки</div>
          </div>
          <Toggle
            checked={bg}
            onChange={(v) => {
              setBg(v);
              setPref('bgControl', v);
              const t = getToken();
              if (v && t) void startBackgroundControl(serverUrl, t, useStore.getState().presence.tvId);
              else void stopBackgroundControl();
            }}
          />
        </div>
      )}
      <div className="flex items-center gap-3 text-sm">
        <span className="text-fg-muted">Сервер</span>
        <span className="min-w-0 flex-1 truncate font-semibold">{hostOf(serverUrl)}</span>
        <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setEditing((v) => !v)}>
          Изменить
        </button>
      </div>
      {editing && (
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const v = url.trim();
            changeServer(v ? (/^https?:\/\//.test(v) ? v : `https://${v}`) : null);
            setEditing(false);
          }}
        >
          <input className="field" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="btn-soft">OK</button>
        </form>
      )}

    </Section>
  );
}

/** Torrent search for the catalog: trackers built into TVBox, plus an optional Jackett / Prowlarr. */
export function IndexerCard() {
  const tvOnline = useStore((st) => st.presence.tvConnected);
  const [s, setS] = useState<TvSettings | null>(null);
  const [status, setStatus] = useState<IndexerStatus | null>(null);
  const [testing, setTesting] = useState(false);
  const [manual, setManual] = useState(false);
  const [kind, setKind] = useState<IndexerKind>('jackett');
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');

  const test = async () => {
    setTesting(true);
    const r = await request<IndexerStatus>(Events.INDEXER_TEST, {}, 45000);
    setTesting(false);
    if (r.ok && r.data) setStatus(r.data);
  };

  useEffect(() => {
    if (!tvOnline) return;
    void request<TvSettings>(Events.TV_SETTINGS_GET).then((r) => {
      if (!r.ok || !r.data) return;
      setS(r.data);
      setStatus(r.data.indexerStatus || null);
      if (r.data.indexer) {
        setKind(r.data.indexer.kind);
        setUrl(r.data.indexer.url);
        setKey(r.data.indexer.apiKey);
        setManual(true);
      }
      void test();
    });
  }, [tvOnline]);
  if (!tvOnline || !s) return null;

  const save = async () => {
    setTesting(true);
    const check = await request<IndexerStatus>(Events.INDEXER_TEST, { kind, url, apiKey: key }, 45000);
    if (!check.ok) {
      setTesting(false);
      toast(errorText(check.error), 'error');
      return;
    }
    const r = await request<TvSettings>(Events.TV_SETTINGS_UPDATE, { indexer: { kind, url, apiKey: key } });
    setTesting(false);
    if (r.ok && r.data) {
      setS(r.data);
      setStatus(check.data || null);
      toast(`Подключено: трекеров — ${check.data?.trackers ?? 0}`, 'success');
    } else toast(errorText(r.error), 'error');
  };
  const reset = async () => {
    const r = await request<TvSettings>(Events.TV_SETTINGS_UPDATE, { indexer: null });
    if (r.ok && r.data) {
      setS(r.data);
      setStatus(r.data.indexerStatus || null);
      setManual(false);
      setUrl('');
      setKey('');
      void test();
    }
  };
  const toggle = async (id: string, on: boolean) => {
    const off = (status?.sources || []).filter((x) => (x.id === id ? !on : !x.enabled)).map((x) => x.id);
    setStatus((st) => st && { ...st, sources: st.sources?.map((x) => (x.id === id ? { ...x, enabled: on, ok: undefined, error: undefined } : x)) });
    const r = await request<TvSettings>(Events.TV_SETTINGS_UPDATE, { trackersOff: off });
    if (!r.ok) toast(errorText(r.error), 'error');
    void test();
  };

  const own = status && (status.mode === 'auto' || status.mode === 'configured') ? status : null;
  const name = status?.kind === 'prowlarr' ? 'Prowlarr' : 'Jackett';
  return (
    <Section title="Поиск раздач для каталога" icon={<Clapperboard size={18} />} right={testing ? <Spinner size={16} /> : null}>
      {status && !status.sources && (
        <p className="mb-3 rounded-2xl bg-warn/10 p-4 text-sm text-warn">Обновите TVBox на телевизоре: в новой версии поиск по трекерам встроен.</p>
      )}
      {!!status?.sources?.length && (
        <div className="flex flex-col divide-y divide-white/5 rounded-2xl bg-ink-800 px-4">
          {status.sources.map((x) => (
            <div key={x.id} className="flex items-center gap-3 py-3">
              <span className={cx('h-2.5 w-2.5 shrink-0 rounded-full', !x.enabled || x.ok === undefined ? 'bg-fg-dim' : x.ok ? 'bg-ok' : 'bg-bad')} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold">{x.name}</div>
                <div className={cx('text-xs', x.enabled && x.error ? 'text-bad' : 'text-fg-muted')}>{(x.enabled && x.error) || x.note}</div>
              </div>
              <Toggle checked={x.enabled} disabled={testing} onChange={(v) => void toggle(x.id, v)} />
            </div>
          ))}
        </div>
      )}
      {own && (
        <div className="mt-3 flex items-start gap-3 rounded-2xl bg-ink-800 p-4">
          <span className={cx('mt-1 h-2.5 w-2.5 shrink-0 rounded-full', own.error ? 'bg-bad' : 'bg-ok')} />
          <div className="min-w-0 flex-1 text-sm">
            <div className="font-bold">
              {name} {own.mode === 'auto' ? '· найден на ПК' : '· указан вручную'}
            </div>
            <div className={cx('mt-0.5 text-xs', own.error ? 'text-bad' : 'text-fg-muted')}>
              {own.error ? own.error : own.trackers !== undefined ? `Трекеров подключено: ${own.trackers}` : 'проверяем…'}
            </div>
          </div>
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button className="btn-soft" disabled={testing} onClick={test}>
          <PlugZap size={16} /> Проверить
        </button>
        <button className="btn-ghost" onClick={() => setManual((m) => !m)}>
          {manual ? 'Скрыть' : 'Свой Jackett или Prowlarr'}
        </button>
      </div>
      {manual && (
        <div className="mt-4 flex flex-col gap-3 border-t border-white/5 pt-4">
          <Segmented2 value={kind} onChange={setKind} />
          <input className="field font-mono text-sm" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={kind === 'jackett' ? 'http://127.0.0.1:9117' : 'http://127.0.0.1:9696'} />
          <input className="field font-mono text-sm" value={key} onChange={(e) => setKey(e.target.value)} placeholder="API-ключ (вверху страницы Jackett / Настройки → Общие в Prowlarr)" />
          <div className="flex gap-2">
            <button className="btn-primary flex-1" disabled={!url.trim() || !key.trim() || testing} onClick={save}>
              Проверить и сохранить
            </button>
            {s.indexer && (
              <button className="btn-ghost" onClick={reset}>
                Сбросить
              </button>
            )}
          </div>
        </div>
      )}
      <p className="mt-3 text-xs leading-relaxed text-fg-dim">
        Трекеры встроены в TVBox и работают без аккаунтов. Jackett или Prowlarr нужны, только если хотите добавить закрытые трекеры со своим логином.
      </p>
    </Section>
  );
}

function Segmented2({ value, onChange }: { value: IndexerKind; onChange: (v: IndexerKind) => void }) {
  return (
    <div className="inline-flex self-start rounded-2xl bg-ink-800 p-1">
      {(['jackett', 'prowlarr'] as IndexerKind[]).map((k) => (
        <button
          key={k}
          type="button"
          onClick={() => onChange(k)}
          className={cx('rounded-xl px-4 py-2 text-sm font-semibold transition', value === k ? 'bg-ink-600 text-fg shadow' : 'text-fg-dim hover:text-fg-muted')}
        >
          {k === 'jackett' ? 'Jackett' : 'Prowlarr'}
        </button>
      ))}
    </div>
  );
}
