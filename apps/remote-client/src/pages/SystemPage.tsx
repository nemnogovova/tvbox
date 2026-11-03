import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Cpu, Gauge, HardDrive, MemoryStick, Network, Thermometer, X } from 'lucide-react';
import { Events, formatBytes, type SystemProcess, type SystemStats, type SystemWarning } from '@tvbox/shared';
import { act, errorText, request, useStore } from '../store/store';
import { newerVersion } from '../lib/releases';
import { Section, Spinner, cx } from '../components/ui';

/**
 * The TV PC's health (Ещё → Телевизор → Состояние компьютера): load, temperatures, memory,
 * disks, network and the heaviest programs — with a fix next to every problem.
 * Polled only while this page is open and the phone screen is on.
 */
export function SystemPage() {
  const tvOnline = useStore((s) => s.presence.tvConnected);
  const tvVersion = useStore((s) => s.presence.tvVersion);
  const [st, setSt] = useState<SystemStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const oldTv = !!tvVersion && newerVersion('3.3.0', tvVersion);

  useEffect(() => {
    if (!tvOnline || oldTv) return;
    let alive = true;
    const tick = async () => {
      if (busy.current || document.visibilityState !== 'visible') return;
      busy.current = true;
      const r = await request<SystemStats>(Events.SYSTEM_STATS);
      busy.current = false;
      if (!alive) return;
      if (r.ok && r.data) {
        setSt(r.data);
        setError(null);
      } else setError(r.error || 'error');
    };
    void tick();
    const t = setInterval(() => void tick(), 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [tvOnline, oldTv]);

  if (!tvOnline) return <Note text="Телевизор не в сети — состояние компьютера появится, когда он подключится." />;
  if (oldTv) return <Note text={`На телевизоре TVBox ${tvVersion}: состояние компьютера показывает версия 3.3 и новее. Обновите ТВ в разделе «Телевизор».`} />;
  if (!st)
    return error ? (
      <Note text={errorText(error)} />
    ) : (
      <div className="flex justify-center py-16 text-fg-muted">
        <Spinner size={24} />
      </div>
    );

  const ramShare = st.ram.total ? st.ram.used / st.ram.total : 0;
  const gpu = st.gpu;
  return (
    <div className="flex flex-col gap-4">
      {st.warnings.length > 0 ? (
        <div className="flex flex-col gap-2">
          {st.warnings.map((w) => (
            <WarningRow key={w.key} w={w} st={st} />
          ))}
        </div>
      ) : (
        <div className="flex items-center gap-3 rounded-2xl border border-ok/20 bg-ok/10 px-4 py-3 text-sm text-ok">
          <span className="h-2 w-2 rounded-full bg-ok" /> Всё в порядке
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Meter icon={<Cpu size={16} />} title="Процессор" value={`${st.cpu.load}%`} share={st.cpu.load / 100} sub={tempText(st.cpu.temp) || `${st.cpu.cores} потоков`} />
        <Meter icon={<MemoryStick size={16} />} title="Память" value={`${Math.round(ramShare * 100)}%`} share={ramShare} sub={`${formatBytes(st.ram.used)} из ${formatBytes(st.ram.total)}`} />
        <Meter
          icon={<Gauge size={16} />}
          title="Видеокарта"
          value={typeof gpu?.load === 'number' ? `${Math.round(gpu.load)}%` : '—'}
          share={typeof gpu?.load === 'number' ? gpu.load / 100 : 0}
          sub={
            [gpu?.vramUsed && gpu?.vramTotal ? `${formatBytes(gpu.vramUsed)} из ${formatBytes(gpu.vramTotal)}` : '', tempText(gpu?.temp)].filter(Boolean).join(' · ') ||
            (gpu?.name ? 'нет данных о загрузке' : 'нет данных')
          }
        />
        <Meter
          icon={<Network size={16} />}
          title="Сеть"
          value={st.net ? `↓ ${speed(st.net.down)}` : '—'}
          share={null}
          sub={st.net ? `↑ ${speed(st.net.up)}` : 'измеряем…'}
        />
      </div>

      {st.disks.length > 0 && (
        <Section title="Диски" icon={<HardDrive size={18} />}>
          <div className="flex flex-col gap-3">
            {st.disks.map((d) => {
              const used = d.total ? 1 - d.free / d.total : 0;
              const bad = d.health && !/healthy|ok/i.test(d.health);
              return (
                <div key={d.mount}>
                  <div className="flex items-baseline gap-2 text-sm">
                    <span className="font-bold">{d.mount}</span>
                    {bad && <span className="chip bg-bad/15 px-2 py-0.5 text-[11px] text-bad">{d.health}</span>}
                    <span className="ml-auto text-xs text-fg-muted">свободно {formatBytes(d.free)} из {formatBytes(d.total)}</span>
                  </div>
                  <Bar share={used} />
                </div>
              );
            })}
          </div>
        </Section>
      )}

      <Section title="Программы" icon={<Cpu size={18} />} right={<span className="text-xs text-fg-dim">процессор · память</span>}>
        <Processes list={st.processes} />
      </Section>

      <p className="px-1 text-xs leading-relaxed text-fg-dim">
        {st.host} · {st.os} · {st.cpu.model}
        <br />
        Работает без перезагрузки {uptime(st.uptime)}
      </p>
    </div>
  );
}

function Note({ text }: { text: string }) {
  return <p className="panel px-5 py-6 text-sm leading-relaxed text-fg-muted">{text}</p>;
}

function Meter({ icon, title, value, sub, share }: { icon: React.ReactNode; title: string; value: string; sub: string; share: number | null }) {
  return (
    <div className="panel p-4">
      <div className="label flex items-center gap-1.5">
        {icon} {title}
      </div>
      <div className="tabular mt-2 text-2xl font-extrabold">{value}</div>
      {share !== null && <Bar share={share} />}
      <div className="mt-1.5 truncate text-xs text-fg-dim">{sub}</div>
    </div>
  );
}

function Bar({ share }: { share: number }) {
  const s = Math.max(0, Math.min(1, share));
  return (
    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-700">
      <div className={cx('h-full rounded-full transition-all duration-700', s > 0.92 ? 'bg-bad' : s > 0.8 ? 'bg-warn' : 'bg-ember')} style={{ width: `${s * 100}%` }} />
    </div>
  );
}

function WarningRow({ w, st }: { w: SystemWarning; st: SystemStats }) {
  const [busy, setBusy] = useState(false);
  const top = st.processes.find((p) => !p.protected);
  const fix =
    w.action === 'clear-music-cache'
      ? { label: 'Очистить кеш музыки', run: () => act(Events.MUSIC_CACHE, { clear: true }, 'Кеш музыки очищен') }
      : w.action === 'kill-top' && top
        ? { label: `Закрыть ${top.name}`, run: () => act(Events.SYSTEM_KILL, { pid: top.pid, name: top.name }, `«${top.name}» закрыт`) }
        : w.action === 'restart-app'
          ? { label: 'Перезапустить TVBox', run: () => act(Events.POWER, { action: 'restart-app' }) }
          : null;
  return (
    <div className={cx('flex items-start gap-3 rounded-2xl border px-4 py-3', w.level === 'critical' ? 'border-bad/30 bg-bad/10' : 'border-warn/30 bg-warn/10')}>
      {w.level === 'critical' ? <AlertTriangle size={18} className="mt-0.5 shrink-0 text-bad" /> : <Thermometer size={18} className="mt-0.5 shrink-0 text-warn" />}
      <div className="min-w-0 flex-1 text-sm leading-snug">
        <div>{w.text}</div>
        {fix && (
          <button
            className="btn-soft mt-2 px-3 py-1.5 text-xs"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await fix.run();
              setBusy(false);
            }}
          >
            {busy ? <Spinner size={14} /> : fix.label}
          </button>
        )}
      </div>
    </div>
  );
}

function Processes({ list }: { list: SystemProcess[] }) {
  const [confirm, setConfirm] = useState<number | null>(null);
  const [gone, setGone] = useState<Set<number>>(new Set());
  const rows = list.filter((p) => !gone.has(p.pid));
  if (!rows.length) return <p className="text-sm text-fg-dim">Нет данных</p>;
  return (
    <ul className="-my-1 flex flex-col">
      {rows.map((p) => (
        <li key={p.pid} className="flex items-center gap-3 border-b border-white/[0.04] py-2 last:border-0">
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{p.name}</div>
            <div className="tabular text-xs text-fg-dim">
              {p.cpu.toFixed(p.cpu < 10 ? 1 : 0)}% · {formatBytes(p.memory)}
            </div>
          </div>
          {!p.protected && (
            <button
              className={cx('btn-ghost shrink-0 px-3 py-1.5 text-xs', confirm === p.pid && 'text-bad')}
              aria-label={`Закрыть ${p.name}`}
              onClick={async () => {
                if (confirm !== p.pid) return setConfirm(p.pid);
                setConfirm(null);
                const r = await act(Events.SYSTEM_KILL, { pid: p.pid, name: p.name }, `«${p.name}» закрыт`);
                if (r.ok) setGone((s) => new Set(s).add(p.pid));
              }}
            >
              {confirm === p.pid ? 'Точно закрыть?' : <X size={16} />}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

const tempText = (t?: number | null) => (typeof t === 'number' ? `${Math.round(t)} °C` : '');

function speed(bps: number): string {
  const bits = bps * 8;
  if (bits >= 1e6) return `${(bits / 1e6).toFixed(bits >= 1e8 ? 0 : 1).replace('.', ',')} Мбит/с`;
  return `${Math.round(bits / 1e3)} кбит/с`;
}

function uptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d} д ${h} ч` : h ? `${h} ч ${m} мин` : `${m} мин`;
}
