import { useEffect, useSyncExternalStore } from 'react';
import { errorMessage } from '../admin/model';
import { useOptionalAppearance } from '../public/Appearance';
import type { ThemeId } from './appearance';
import {
  buildResolvedThemeState,
  getAdminAppearanceThemeSnapshot,
  loadAdminAppearanceTheme,
  type ResolvedThemeState,
  retryAdminAppearanceTheme,
  subscribeAdminAppearanceTheme,
} from './theme-state';

export type UseResolvedThemeIdResult = ResolvedThemeState & { retry: () => void };

export function useResolvedThemeId(override?: ThemeId): UseResolvedThemeIdResult {
  const appearance = useOptionalAppearance();
  const snap = useSyncExternalStore(
    subscribeAdminAppearanceTheme,
    getAdminAppearanceThemeSnapshot,
    getAdminAppearanceThemeSnapshot,
  );
  useEffect(() => {
    if (!appearance && !override) loadAdminAppearanceTheme();
  }, [appearance, override]);

  const state = buildResolvedThemeState({
    override,
    appearanceId: appearance?.id,
    adminStatus: snap.status,
    adminTheme: snap.theme,
    adminErrorMessage: snap.error ? errorMessage(snap.error) : null,
  });
  return {
    ...state,
    retry: () => {
      if (!override && !appearance) retryAdminAppearanceTheme();
    },
  };
}
