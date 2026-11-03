import { useCallback, useEffect, useRef, useState } from 'react';
import { ClipboardPaste, Disc3, ListMusic, Music2, Plus, Search, Tv, Youtube } from 'lucide-react';
import { extractYouTubeId, formatDuration, type MusicTrack, type PartyInfo } from '@tvbox/shared';
import { errorText, toast } from '../store/store';
import { getServerUrl } from '../lib/config';
import { Logo } from '../components/AuthScreen';
import { Spinner, cx } from '../components/ui';

/**
 * Guest jukebox: the page a guest opens by scanning the QR on the TV.
 * No account, no app: they add songs / videos to the common queue — nothing else.
 */
const NAME_KEY = 'tvbox.party.name';
const GUEST_KEY = 'tvbox.party.guest';

function ls(key: string, value?: string): string {
  try {
    if (value !== undefined) localStorage.setItem(key, value);
    return localStorage.getItem(key) || '';
  } catch {
    return value || '';
  }
}

function guestId(): string {
  let id = ls(GUEST_KEY);
  if (!id) id = ls(GUEST_KEY, Math.random().toString(36).slice(2, 12) + Date.now().toString(36));
  return id;
}

type Load = { state: 'loading' } | { state: 'closed' } | { state: 'error' } | { state: 'ok'; info: PartyInfo };

export function PartyPage({ code }: { code: string }) {
  const base = `${getServerUrl()}/api/party/${encodeURIComponent(code)}`;
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [name, setName] = useState(() => ls(NAME_KEY));
  const [named, setNamed] = useState(() => !!ls(NAME_KEY));

  const refresh = useCallback(async () => {
    try {
      const r = await fetch(base, { cache: 'no-store' });
      if (r.status === 404) return setLoad({ state: 'closed' });
      const body = (await r.json()) as { ok: boolean; data?: PartyInfo };
      setLoad(body.ok && body.data ? { state: 'ok', info: body.data } : { state: 'error' });
    } catch {
      setLoad((l) => (l.state === 'ok' ? l : { state: 'error' }));
    }
  }, [base]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => document.visibilityState === 'visible' && void refresh(), 4000);
    return () => clearInterval(t);
  }, [refresh]);

  const add = async (body: { url?: string; track?: MusicTrack }): Promise<boolean> => {
    try {
      const r = await fetch(`${base}/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, name: name.trim() || 'Гость', guest: guestId() }),
      });
      const res = (await r.json().catch(() => ({ ok: false, error: 'offline' }))) as { ok: boolean; error?: string; retryIn?: number };
      if (!res.ok) {
        toast(res.error === 'too_fast' && res.retryIn ? `Не так быстро — ещё ${res.retryIn} с` : errorText(res.error), 'error');
        if (res.error === 'party_closed') setLoad({ state: 'closed' });
        return false;
      }
      toast('Добавлено в очередь', 'success');
      void refresh();
      return true;
    } catch {
      toast(errorText('offline'), 'error');
      return false;
    }
  };

  return (
    <div className="relative min-h-full overflow-y-auto">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-[radial-gradient(60%_100%_at_50%_0%,rgba(255,122,69,0.16),transparent)]" />
      <div className="relative mx-auto flex max-w-md flex-col gap-4 px-4 pb-10" style={{ paddingTop: 'calc(var(--safe-top) + 20px)' }}>
        <header className="flex items-center gap-3">
          <Logo size={36} />
          <div className="min-w-0 flex-1">
            <div className="label text-ember">Джукбокс</div>
            <div className="truncate text-lg font-extrabold">{load.state === 'ok' ? load.info.homeName : 'TVBox'}</div>
          </div>
        </header>

        {load.state === 'loading' && (
          <div className="flex justify-center py-16 text-fg-muted">
            <Spinner size={24} />
          </div>
        )}
        {load.state === 'error' && (
          <Notice title="Нет связи" text="Не получается достучаться до TVBox. Проверьте интернет — страница обновится сама." />
        )}
        {load.state === 'closed' && (
          <Notice title="Джукбокс выключен" text="Хозяин выключил гостевой режим. Когда он включит его снова, на телевизоре появится новый QR-код." />
        )}

        {load.state === 'ok' && !named && (
          <form
            className="panel animate-rise p-5"
            onSubmit={(e) => {
              e.preventDefault();
              ls(NAME_KEY, name.trim());
              setNamed(true);
            }}
          >
            <h1 className="text-xl font-extrabold">Как вас подписать?</h1>
            <p className="mt-1 text-sm text-fg-muted">Имя будет видно рядом с вашими песнями в очереди.</p>
            <input className="field mt-4" autoFocus maxLength={24} value={name} onChange={(e) => setName(e.target.value)} placeholder="Например, Аня" />
            <button className="btn-primary mt-3 w-full">{name.trim() ? 'Дальше' : 'Остаться гостем'}</button>
          </form>
        )}

        {load.state === 'ok' && named && (
          <>
            {!load.info.tvOnline && <div className="rounded-2xl border border-warn/30 bg-warn/10 px-4 py-3 text-sm text-warn">Телевизор сейчас не в сети — добавить песню не получится.</div>}
            <NowPlaying info={load.info} />
            <AddLink onAdd={(url) => add({ url })} disabled={!load.info.tvOnline} />
            {load.info.music && <MusicSearch base={base} onAdd={(track) => add({ track })} disabled={!load.info.tvOnline} />}
            <Queue info={load.info} me={name.trim() || 'Гость'} />
            <p className="px-2 text-center text-xs leading-relaxed text-fg-dim">
              Вы — {name.trim() || 'Гость'} ·{' '}
              <button className="underline decoration-dotted underline-offset-2" onClick={() => setNamed(false)}>
                сменить имя
              </button>
              <br />
              Можно добавлять до 5 песен сразу. Переключать и ставить на паузу может только хозяин.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Notice({ title, text }: { title: string; text: string }) {
  return (
    <div className="panel mt-6 flex flex-col items-center px-6 py-10 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-ink-750 text-fg-dim">
        <Tv size={26} />
      </span>
      <h1 className="mt-4 text-xl font-extrabold">{title}</h1>
      <p className="mt-2 text-sm leading-relaxed text-fg-muted">{text}</p>
    </div>
  );
}

function NowPlaying({ info }: { info: PartyInfo }) {
  const p = info.nowPlaying;
  return (
    <div className="panel flex items-center gap-4 p-4">
      <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-ink-750 text-fg-dim">
        {p?.poster ? <img src={p.poster} alt="" className="h-full w-full object-cover" /> : p?.source === 'music' ? <Disc3 size={26} /> : <Music2 size={26} />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="label flex items-center gap-1.5">
          {p?.status === 'playing' && <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-ember" />}
          {p ? 'Сейчас играет' : 'Тишина'}
        </div>
        <div className="mt-1 line-clamp-2 font-bold leading-snug">{p ? p.title || 'Без названия' : 'Добавьте первую песню — она заиграет сразу'}</div>
        {p?.subtitle && <div className="truncate text-sm text-fg-muted">{p.subtitle}</div>}
      </div>
    </div>
  );
}

function AddLink({ onAdd, disabled }: { onAdd: (url: string) => Promise<boolean>; disabled: boolean }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = !!extractYouTubeId(url);
  const submit = async (u = url) => {
    if (!extractYouTubeId(u)) return toast(errorText('youtube_only'), 'error');
    setBusy(true);
    if (await onAdd(u)) setUrl('');
    setBusy(false);
  };
  return (
    <section className="panel p-4">
      <div className="label mb-3 flex items-center gap-2">
        <Youtube size={14} className="text-ember" /> Видео или клип с YouTube
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input className="field min-w-0" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Вставьте ссылку" />
        {url ? (
          <button className="btn-primary shrink-0 px-4" disabled={busy || disabled || !valid} aria-label="Добавить">
            {busy ? <Spinner size={18} /> : <Plus size={20} />}
          </button>
        ) : (
          <button
            type="button"
            className="btn-soft shrink-0 px-4"
            disabled={disabled}
            aria-label="Вставить из буфера"
            onClick={async () => {
              try {
                const t = (await navigator.clipboard.readText()).trim();
                setUrl(t);
                if (extractYouTubeId(t)) void submit(t);
              } catch {
                toast('Вставьте ссылку в поле вручную', 'info');
              }
            }}
          >
            <ClipboardPaste size={18} />
          </button>
        )}
      </form>
      <p className="mt-2 text-xs text-fg-dim">В приложении YouTube: «Поделиться» → «Копировать ссылку».</p>
    </section>
  );
}

function MusicSearch({ base, onAdd, disabled }: { base: string; onAdd: (t: MusicTrack) => Promise<boolean>; disabled: boolean }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<MusicTrack[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const seq = useRef(0);

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setRes(null);
      return;
    }
    const my = ++seq.current;
    const t = setTimeout(async () => {
      setBusy(true);
      try {
        const r = await fetch(`${base}/search?q=${encodeURIComponent(query)}&guest=${guestId()}`);
        const body = (await r.json()) as { ok: boolean; data?: MusicTrack[]; error?: string };
        if (my !== seq.current) return;
        if (body.ok) setRes(body.data || []);
        else if (body.error !== 'too_fast') toast(errorText(body.error), 'error');
      } catch {
        // offline: keep the old results
      } finally {
        if (my === seq.current) setBusy(false);
      }
    }, 450);
    return () => clearTimeout(t);
  }, [q, base]);

  return (
    <section className="panel p-4">
      <div className="label mb-3 flex items-center gap-2">
        <Music2 size={14} className="text-ember" /> Музыка хозяина
      </div>
      <div className="relative">
        <Search size={18} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-dim" />
        <input className="field pl-11" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Песня или исполнитель" />
        {busy && <Spinner size={16} className="absolute right-4 top-1/2 -translate-y-1/2 text-fg-dim" />}
      </div>
      {res && res.length === 0 && !busy && <p className="mt-3 text-center text-sm text-fg-dim">Ничего не нашлось</p>}
      {res && res.length > 0 && (
        <ul className="mt-2 flex flex-col">
          {res.map((t) => (
            <li key={t.id} className="flex items-center gap-3 border-b border-white/[0.04] py-2.5 last:border-0">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-semibold">{t.title}</div>
                <div className="truncate text-xs text-fg-muted">{[t.artist, t.duration ? formatDuration(t.duration) : ''].filter(Boolean).join(' · ')}</div>
              </div>
              <button
                className={cx('icon-btn h-10 w-10 shrink-0', added.has(t.id) ? 'text-ok' : 'bg-ink-750 text-fg')}
                disabled={disabled || added.has(t.id)}
                aria-label={`Добавить «${t.title}»`}
                onClick={async () => {
                  if (await onAdd(t)) setAdded((s) => new Set(s).add(t.id));
                }}
              >
                {added.has(t.id) ? '✓' : <Plus size={18} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Queue({ info, me }: { info: PartyInfo; me: string }) {
  return (
    <section className="panel p-4">
      <div className="label mb-2 flex items-center gap-2">
        <ListMusic size={14} /> Дальше в очереди
        <span className="ml-auto normal-case tracking-normal">{info.queue.length || ''}</span>
      </div>
      {info.queue.length === 0 ? (
        <p className="py-3 text-center text-sm text-fg-dim">Пока пусто</p>
      ) : (
        <ol className="flex flex-col">
          {info.queue.map((q, i) => (
            <li key={q.id} className="flex items-center gap-3 border-b border-white/[0.04] py-2.5 last:border-0">
              <span className="tabular w-5 shrink-0 text-right text-xs font-bold text-fg-dim">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-[15px]">{q.title}</span>
              {q.by && <span className={cx('chip shrink-0 px-2 py-0.5 text-[11px]', q.by === me ? 'bg-ember/15 text-ember' : 'bg-white/5 text-fg-muted')}>{q.by === me ? 'вы' : q.by}</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
