import { useEffect, useRef, useState } from 'react';
import { Camera, Check, ChevronDown, Plus, Monitor } from 'lucide-react';
import { Events, normalizeLinkCode } from '@tvbox/shared';
import { act, useStore } from '../store/store';
import { useBack } from '../lib/back';
import { getServerUrl } from '../lib/config';
import { navigate } from './LinkPage';
import { Sheet, cx } from './ui';

function CameraReader({ cancel }: { cancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    const close = () => stream?.getTracks().forEach(track => track.stop());
    async function start() {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (stopped || !video.current) return close();
      const el = video.current;
      el.srcObject = stream;
      await el.play();
      const { default: read } = await import('jsqr');
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      const scan = () => {
        if (stopped) return;
        if (el.videoWidth && el.videoHeight) {
          const size = Math.min(el.videoWidth, el.videoHeight);
          canvas.width = canvas.height = Math.min(size, 560);
          ctx.drawImage(el, (el.videoWidth-size)/2, (el.videoHeight-size)/2, size, size, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const qr = read(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (qr) {
            try {
              const url = new URL(qr.data);
              const match = /^\/link\/([A-Z0-9]{6})$/i.exec(url.pathname);
              if (match && url.origin === new URL(getServerUrl()).origin) {
                close();
                navigate('/link/' + match[1]);
                return;
              }
            } catch { /* Ignore arbitrary QR text. */ }
            setError('Нужен QR с экрана TVBox на вашем сервере.');
          }
        }
        timer = window.setTimeout(scan, 170);
      };
      scan();
    }
    void start().catch(() => {
      close();
      if (!stopped) setError('Камера недоступна. Разрешите доступ или введите код вручную.');
    });
    return () => { stopped = true; window.clearTimeout(timer); close(); };
  }, []);
  return <>
    <video ref={video} muted playsInline className="mx-auto aspect-square w-full max-w-64 rounded-2xl bg-black object-cover" />
    {error && <p className="mt-2 text-sm text-warn">{error}</p>}
    <button className="btn-soft mt-3 w-full" onClick={cancel}>Ввести код вручную</button>
  </>;
}

export function AddTv() {
  const [camera, setCamera] = useState(false);
  useBack(camera, () => setCamera(false), 2);
  const [code, setCode] = useState('');
  return <div className="flex flex-col gap-3">
    <p className="text-sm leading-relaxed text-fg-muted">Откройте TVBox на телевизоре. Отсканируйте QR или введите 6 символов рядом с ним.</p>
    {camera ? <CameraReader cancel={() => setCamera(false)} /> : <>
      <button className="btn-primary w-full" onClick={() => setCamera(true)}><Camera size={18} /> Сканировать QR-код</button>
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (code.length === 6) navigate('/link/' + code); }}>
        <input aria-label="Код с экрана" className="field min-w-0 flex-1 font-mono text-lg font-bold tracking-[0.2em]" autoCapitalize="characters" autoComplete="off"
          value={code} onChange={e => setCode(normalizeLinkCode(e.target.value).slice(0, 6))} placeholder="ABC123" />
        <button className="btn-soft" disabled={code.length !== 6}>Далее</button>
      </form>
    </>}
  </div>;
}

export function ScreenPicker() {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const p = useStore(s => s.presence);
  const conn = useStore(s => s.conn);
  const local = useStore(s => s.link === 'loopback');
  const home = useStore(s => s.user?.homeName);
  const devices = p.televisions || [];
  return <>
    <button className="flex max-w-[56%] items-center gap-2 rounded-full bg-white/5 px-3 py-2 text-sm font-bold hover:bg-white/10 md:max-w-full"
      aria-label={'Выбрать телевизор · ' + (p.tvName || 'Добавить')} onClick={() => { setAdding(false); setOpen(true); }}>
      <span className={cx('h-2 w-2 shrink-0 rounded-full', conn !== 'online' ? 'bg-warn' : p.tvConnected ? 'bg-ok' : 'bg-bad')} />
      <span className="truncate">{p.tvName || 'Добавить ТВ'}</span><ChevronDown size={15} className="shrink-0 text-fg-dim" />
    </button>
    <Sheet open={open} onClose={() => setOpen(false)} title={adding || !devices.length ? 'Добавить телевизор' : home || 'Телевизоры'}>
      {open && <div className="flex flex-col gap-3">
        {!adding && devices.map(d => <button key={d.id} className={cx('flex items-center gap-3 rounded-2xl p-3 text-left', d.id === p.tvId ? 'bg-ember/10' : 'bg-white/5')}
          onClick={async () => { if (d.id === p.tvId || (await act(Events.TV_SWITCH, { tvId: d.id })).ok) setOpen(false); }}>
          <Monitor size={24} strokeWidth={1.8} className={d.id === p.tvId ? 'text-ember' : 'text-fg-muted'} />
          <span className="min-w-0 flex-1"><span className="block truncate font-bold">{d.name}</span>
            <span className={cx('text-xs', d.online ? 'text-ok' : 'text-fg-dim')}>{local && d.id === p.tvId ? 'На этом компьютере · напрямую' : d.online ? 'В сети' : 'Офлайн'}</span>
          </span>
          {d.id === p.tvId && <Check className="text-ember" size={18} />}
        </button>)}
        {adding || !devices.length ? <AddTv /> : <button className="btn-soft" onClick={() => setAdding(true)}><Plus size={18} /> Добавить телевизор</button>}
      </div>}
    </Sheet>
  </>;
}
