import { create } from 'zustand';
import { Events, type TvSettings } from '@tvbox/shared';
import { errorText, request, toast } from './store';

/**
 * Settings of the TV client, shared by every settings page (screen, YouTube, library…):
 * loaded once, saved field by field, the TV's answer is the truth.
 */
interface TvSettingsState {
  s: TvSettings | null;
  loading: boolean;
  saving: number;
  load: (force?: boolean) => Promise<void>;
  save: (patch: Partial<TvSettings>) => Promise<boolean>;
  reset: () => void;
}

export const useTvSettings = create<TvSettingsState>((set, get) => ({
  s: null,
  loading: false,
  saving: 0,
  load: async (force) => {
    if (get().loading || (get().s && !force)) return;
    set({ loading: true });
    const r = await request<TvSettings>(Events.TV_SETTINGS_GET);
    set({ loading: false, ...(r.ok && r.data ? { s: r.data } : {}) });
  },
  save: async (patch) => {
    const before = get().s;
    if (before) set({ s: { ...before, ...patch } });
    set((st) => ({ saving: st.saving + 1 }));
    const r = await request<TvSettings>(Events.TV_SETTINGS_UPDATE, patch);
    set((st) => ({ saving: st.saving - 1 }));
    if (!r.ok) {
      toast(errorText(r.error), 'error');
      // put back what the TV really has
      if (before) set({ s: before });
      return false;
    }
    if (r.data) set({ s: r.data });
    return true;
  },
  reset: () => set({ s: null, loading: false }),
}));
