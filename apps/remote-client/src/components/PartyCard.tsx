import { useState } from 'react';
import { Copy, PartyPopper, QrCode, Share2 } from 'lucide-react';
import { Events } from '@tvbox/shared';
import { act, isOwner, serverOutdated, toast, useStore } from '../store/store';
import { Section, Spinner, Toggle } from './ui';

/**
 * Guest jukebox for the owner: one switch. Guests scan the QR on the TV and add songs and videos
 * to the common queue from their own phones — no account, no app, no control over anything else.
 */
export function PartyCard() {
  const party = useStore((s) => s.party);
  const owner = useStore(isOwner);
  const tvOnline = useStore((s) => s.presence.tvConnected);
  const outdated = useStore(serverOutdated);
  const guests = useStore((s) => s.player.queue.filter((q) => q.by).length);
  const [busy, setBusy] = useState(false);

  const set = async (on: boolean) => {
    setBusy(true);
    await act(Events.PARTY_SET, { on });
    setBusy(false);
  };

  const share = async () => {
    if (!party) return;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Джукбокс TVBox', text: 'Добавляй свои песни на телевизор:', url: party.url });
        return;
      } catch {
        // cancelled: fall back to copying
      }
    }
    try {
      await navigator.clipboard.writeText(party.url);
      toast('Ссылка скопирована', 'success');
    } catch {
      toast(party.url, 'info', 8000);
    }
  };

  return (
    <Section
      title="Гостевой джукбокс"
      icon={<PartyPopper size={18} />}
      right={owner ? busy ? <Spinner size={16} /> : <Toggle checked={!!party} disabled={outdated || (!party && !tvOnline)} onChange={(v) => void set(v)} /> : null}
    >
      {!party ? (
        <>
          <p className="text-sm leading-relaxed text-fg-muted">
            Пришли гости? Включите — в углу телевизора появится QR-код. Гости наводят камеру и добавляют свои песни и клипы в общую очередь со своих телефонов: без
            регистрации и приложений.
          </p>
          <p className="mt-2 text-xs leading-relaxed text-fg-dim">
            Гости не могут переключать, ставить на паузу или открывать настройки. У каждого — до 5 песен в очереди.
            {!owner && ' Включает хозяин дома.'}
            {owner && outdated && ' Нужно обновить сервер (deploy.ps1).'}
            {owner && !outdated && !tvOnline && ' Включите телевизор.'}
          </p>
        </>
      ) : (
        <>
          <div className="flex items-center gap-3 rounded-2xl bg-ember/10 p-3.5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-ember/20 text-ember">
              <QrCode size={22} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold">QR-код на телевизоре</div>
              <div className="truncate text-xs text-fg-muted">
                код {party.code} · {guests ? `в очереди ${guests} от гостей` : 'гости ещё ничего не добавили'}
              </div>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button className="btn-soft" onClick={() => void share()}>
              {typeof navigator.share === 'function' ? <Share2 size={16} /> : <Copy size={16} />} Ссылка
            </button>
            {owner && (
              <button className="btn-ghost" disabled={busy} onClick={() => void set(false)}>
                Выключить
              </button>
            )}
          </div>
        </>
      )}
    </Section>
  );
}
