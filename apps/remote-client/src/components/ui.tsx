import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, AlertTriangle, Info, X, XCircle, Loader2 } from 'lucide-react';
import { useStore } from '../store/store';
import { useBack } from '../lib/back';
import { haptic } from '../lib/haptics';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export function Spinner({ size = 18, className }: { size?: number; className?: string }) {
  return <Loader2 size={size} className={cx('animate-spin', className)} />;
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div
      className="pointer-events-none fixed inset-x-0 z-[300] flex flex-col items-center gap-2 px-4"
      style={{ top: 'calc(var(--safe-top) + 12px)' }}
    >
      {toasts.map((t) => {
        const Icon = t.kind === 'success' ? CheckCircle2 : t.kind === 'error' ? XCircle : t.kind === 'warning' ? AlertTriangle : Info;
        const color = t.kind === 'success' ? 'text-ok' : t.kind === 'error' ? 'text-bad' : t.kind === 'warning' ? 'text-warn' : 'text-ember';
        return (
          <div
            key={t.id}
            className={cx(
              'pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-2xl border border-white/10 bg-ink-750/95 px-4 py-3 text-sm shadow-2xl backdrop-blur-xl',
              t.leaving ? 'animate-toast-out' : 'animate-toast-in',
            )}
          >
            <Icon size={18} className={cx('mt-0.5 shrink-0', color)} />
            <span className="leading-snug">{t.message}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Bottom sheet on phones, centered dialog on desktop. */
export function Sheet({
  open,
  onClose,
  title,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  // Esc / Android back / browser back close the topmost sheet only
  useBack(open, onClose);
  // closing slides the sheet down instead of cutting it away: what it showed stays for the ride
  const [shown, setShown] = useState(open);
  const last = useRef<ReactNode>(children);
  if (open) last.current = children;
  useEffect(() => {
    if (open) return setShown(true);
    const t = setTimeout(() => setShown(false), 240);
    return () => clearTimeout(t);
  }, [open]);
  if (!open && !shown) return null;
  const closing = !open;
  return createPortal(
    <div role="dialog" aria-modal="true" className={cx('fixed inset-0 z-[200] flex items-end justify-center sm:items-center sm:p-6', closing && 'pointer-events-none')} onMouseDown={onClose}>
      <div className={cx('absolute inset-0 bg-black/70 backdrop-blur-sm', closing ? 'animate-fade-out' : 'animate-fade-in')} />
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className={cx(
          'relative flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-[28px] border border-white/10 bg-ink-850 shadow-2xl sm:rounded-[28px]',
          closing ? 'animate-sheet-out sm:animate-pop-out' : 'animate-sheet sm:animate-pop',
          wide ? 'sm:max-w-3xl' : 'sm:max-w-lg',
        )}
        style={{ paddingBottom: 'var(--safe-bottom)' }}
      >
        <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-white/15 sm:hidden" />
        {title !== undefined && (
          <div className="flex items-center gap-3 px-5 pb-2 pt-3 sm:pt-5">
            <div className="min-w-0 flex-1 text-lg font-bold">{title}</div>
            <button className="icon-btn -mr-2" onClick={onClose} aria-label="Закрыть">
              <X size={20} />
            </button>
          </div>
        )}
        <div className="overflow-y-auto overscroll-contain px-5 pb-5">{open ? children : last.current}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Where content is about to appear: its shape, gently shimmering (instead of a lone spinner). */
export function Skeleton({ kind, count = 6 }: { kind: 'rows' | 'tiles' | 'posters' | 'squares'; count?: number }) {
  const items = Array.from({ length: count }, (_, i) => i);
  const fade = (i: number) => ({ opacity: Math.max(0.25, 1 - i * (0.75 / count)) });
  if (kind === 'rows')
    return (
      <div className="flex flex-col gap-2" aria-busy="true" aria-label="Загрузка">
        {items.map((i) => (
          <div key={i} className="flex items-center gap-3 rounded-2xl px-1 py-2" style={fade(i)}>
            <div className="skeleton h-12 w-16 shrink-0 rounded-xl" />
            <div className="flex-1 space-y-2">
              <div className="skeleton h-3.5 w-2/3 rounded-full" />
              <div className="skeleton h-2.5 w-1/3 rounded-full" />
            </div>
          </div>
        ))}
      </div>
    );
  const shape = kind === 'tiles' ? 'aspect-video rounded-xl' : kind === 'posters' ? 'aspect-[2/3] rounded-xl' : 'aspect-square rounded-2xl';
  const cols = kind === 'tiles' ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-3 sm:grid-cols-4 lg:grid-cols-5';
  return (
    <div className={cx('grid gap-3', cols)} aria-busy="true" aria-label="Загрузка">
      {items.map((i) => (
        <div key={i} style={fade(i)}>
          <div className={cx('skeleton w-full', shape)} />
          <div className="skeleton mt-2 h-3 w-3/4 rounded-full" />
        </div>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-40',
        checked ? 'bg-ember' : 'bg-ink-600',
      )}
    >
      <span
        className={cx(
          'absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all duration-300 ease-[cubic-bezier(.3,1.4,.5,1)]',
          checked ? 'left-6' : 'left-1',
        )}
      />
    </button>
  );
}

export function Range({
  value,
  min = 0,
  max = 1,
  step = 0.01,
  onInput,
  onCommit,
  disabled,
  ariaLabel,
}: {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onInput?: (v: number) => void;
  onCommit?: (v: number) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const pct = max > min ? ((Math.min(max, Math.max(min, value)) - min) / (max - min)) * 100 : 0;
  // dragging is felt: a light detent every 10 %, a firm one at both ends
  const lastStep = useRef<number | null>(null);
  const feel = (v: number) => {
    const f = max > min ? (v - min) / (max - min) : 0;
    const stepNo = Math.round(f * 10);
    if (lastStep.current !== null && stepNo !== lastStep.current) haptic(stepNo === 0 || stepNo === 10 ? 'heavy' : 'detent');
    lastStep.current = stepNo;
  };
  return (
    <input
      type="range"
      data-haptic="off"
      className="range"
      aria-label={ariaLabel}
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      style={{ ['--pct' as string]: `${pct}%` }}
      onChange={(e) => {
        feel(Number(e.target.value));
        onInput?.(Number(e.target.value));
      }}
      onPointerDown={() => (lastStep.current = null)}
      onPointerUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
      onKeyUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
    />
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
}) {
  return (
    // wraps instead of hiding the last options behind the screen edge on narrow phones
    <div className="inline-flex max-w-full flex-wrap gap-y-1 rounded-2xl bg-ink-800 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={cx(
            'whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-semibold transition',
            value === o.value ? 'bg-ink-600 text-fg shadow' : 'text-fg-dim hover:text-fg-muted',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Empty({ icon, title, text, action }: { icon: ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-3xl bg-ink-800 text-fg-dim">{icon}</div>
      <p className="text-base font-bold">{title}</p>
      {text && <p className="mt-1 max-w-xs text-sm text-fg-muted">{text}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Section({ title, icon, children, right }: { title: string; icon?: ReactNode; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="panel p-5">
      <div className="mb-4 flex items-center gap-2.5">
        {icon && <span className="text-ember">{icon}</span>}
        <h2 className="flex-1 text-base font-bold">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

export function TvStatusPill() {
  const tv = useStore((s) => s.presence.tvConnected);
  const conn = useStore((s) => s.conn);
  const direct = useStore((s) => s.link === 'direct');
  const label = direct ? 'ТВ рядом' : conn !== 'online' ? 'Нет связи' : tv ? 'ТВ в сети' : 'ТВ офлайн';
  const color = direct || (conn === 'online' && tv) ? 'bg-ok' : conn !== 'online' ? 'bg-warn' : 'bg-bad';
  return (
    <span className="chip bg-white/5 text-fg-muted" title={direct ? 'Телефон и телевизор связаны напрямую по Wi-Fi' : undefined}>
      <span className={cx('h-2 w-2 rounded-full', color, conn !== 'online' && 'animate-pulse-dot')} />
      {label}
    </span>
  );
}
