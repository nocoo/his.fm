import { appearanceService } from '../admin/appearance/service';
import type { ThemeId } from './appearance';

export type AdminAppearanceThemeStatus = 'idle' | 'loading' | 'ready' | 'error';
export type ResolvedThemeState = {
  themeId: ThemeId;
  loading: boolean;
  resolved: boolean;
  error: string | null;
};
type Snapshot = { status: AdminAppearanceThemeStatus; theme: ThemeId | null; error: unknown | null };

let snapshot: Snapshot = { status: 'idle', theme: null, error: null };
let generation = 0;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

export const getAdminAppearanceThemeSnapshot = (): Snapshot => snapshot;
export function subscribeAdminAppearanceTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function loadAdminAppearanceTheme(): void {
  if (snapshot.status === 'loading' || snapshot.status === 'ready') return;
  const gen = ++generation;
  snapshot = { status: 'loading', theme: snapshot.theme, error: null };
  notify();
  appearanceService.read().then(
    ({ appearance }) => {
      if (gen !== generation) return;
      snapshot = { status: 'ready', theme: appearance.theme, error: null };
      notify();
    },
    (error) => {
      if (gen !== generation) return;
      snapshot = { status: 'error', theme: null, error };
      notify();
    },
  );
}

export function publishAdminAppearanceTheme(theme: ThemeId): void {
  generation++;
  snapshot = { status: 'ready', theme, error: null };
  notify();
}

export function retryAdminAppearanceTheme(): void {
  generation++;
  snapshot = { status: 'idle', theme: null, error: null };
  loadAdminAppearanceTheme();
}

export function resetAdminAppearanceThemeForTests(): void {
  generation++;
  snapshot = { status: 'idle', theme: null, error: null };
  listeners.clear();
}

export function buildResolvedThemeState(input: {
  override?: ThemeId;
  appearanceId?: ThemeId;
  adminStatus: AdminAppearanceThemeStatus;
  adminTheme: ThemeId | null;
  adminErrorMessage: string | null;
}): ResolvedThemeState {
  const direct =
    input.override ?? input.appearanceId ?? (input.adminStatus === 'ready' ? input.adminTheme : null);
  if (direct) return { themeId: direct, loading: false, resolved: true, error: null };
  return {
    themeId: 'interval',
    loading: input.adminStatus === 'loading' || input.adminStatus === 'idle',
    resolved: false,
    error:
      input.adminStatus === 'error' ? (input.adminErrorMessage ?? '外观主题未能加载，请稍后重试。') : null,
  };
}
