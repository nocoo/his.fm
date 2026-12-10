import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildResolvedThemeState,
  getAdminAppearanceThemeSnapshot,
  loadAdminAppearanceTheme,
  publishAdminAppearanceTheme,
  resetAdminAppearanceThemeForTests,
  retryAdminAppearanceTheme,
  subscribeAdminAppearanceTheme,
} from './theme-state';

const read = vi.fn();
vi.mock('../admin/appearance/service', () => ({
  appearanceService: { read: (...args: unknown[]) => read(...args) },
}));

describe('theme-state', () => {
  beforeEach(() => {
    resetAdminAppearanceThemeForTests();
    read.mockReset();
  });
  afterEach(() => resetAdminAppearanceThemeForTests());

  it('fetches once, retries failures, publishes updates, and ignores stale settlements', async () => {
    read.mockResolvedValueOnce({ appearance: { theme: 'grove' } });
    loadAdminAppearanceTheme();
    loadAdminAppearanceTheme();
    await vi.waitUntil(() => getAdminAppearanceThemeSnapshot().status === 'ready');
    expect(read).toHaveBeenCalledTimes(1);
    expect(getAdminAppearanceThemeSnapshot().theme).toBe('grove');

    const seen: string[] = [];
    const unsub = subscribeAdminAppearanceTheme(() => {
      const t = getAdminAppearanceThemeSnapshot().theme;
      if (t) seen.push(t);
    });
    publishAdminAppearanceTheme('stillwood');
    unsub();
    expect(seen).toContain('stillwood');

    resetAdminAppearanceThemeForTests();
    read
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ appearance: { theme: 'window-seat' } });
    loadAdminAppearanceTheme();
    await vi.waitUntil(() => getAdminAppearanceThemeSnapshot().status === 'error');
    retryAdminAppearanceTheme();
    await vi.waitUntil(() => getAdminAppearanceThemeSnapshot().status === 'ready');
    expect(getAdminAppearanceThemeSnapshot().theme).toBe('window-seat');

    for (const rejectStale of [false, true]) {
      resetAdminAppearanceThemeForTests();
      let settle: (v: unknown) => void = () => {};
      read.mockImplementationOnce(
        () =>
          new Promise((res, rej) => {
            settle = rejectStale ? rej : res;
          }),
      );
      loadAdminAppearanceTheme();
      publishAdminAppearanceTheme('grove');
      settle(rejectStale ? new Error('late') : { appearance: { theme: 'interval' } });
      await Promise.resolve();
      await Promise.resolve();
      expect(getAdminAppearanceThemeSnapshot()).toEqual({ status: 'ready', theme: 'grove', error: null });
    }
  });

  it('builds resolved theme states for overrides, public appearance, loading, ready and error', () => {
    const base = { adminStatus: 'idle' as const, adminTheme: null, adminErrorMessage: null };
    expect(buildResolvedThemeState({ ...base, override: 'grove' })).toEqual({
      themeId: 'grove',
      loading: false,
      resolved: true,
      error: null,
    });
    expect(buildResolvedThemeState({ ...base, appearanceId: 'stillwood' }).themeId).toBe('stillwood');
    expect(buildResolvedThemeState(base)).toEqual({
      themeId: 'interval',
      loading: true,
      resolved: false,
      error: null,
    });
    expect(buildResolvedThemeState({ ...base, adminStatus: 'loading' }).loading).toBe(true);
    expect(buildResolvedThemeState({ ...base, adminStatus: 'ready', adminTheme: 'window-seat' })).toEqual({
      themeId: 'window-seat',
      loading: false,
      resolved: true,
      error: null,
    });
    expect(buildResolvedThemeState({ ...base, adminStatus: 'ready' })).toEqual({
      themeId: 'interval',
      loading: false,
      resolved: false,
      error: null,
    });
    expect(
      buildResolvedThemeState({ ...base, adminStatus: 'error', adminErrorMessage: '网络异常' }).error,
    ).toBe('网络异常');
    expect(buildResolvedThemeState({ ...base, adminStatus: 'error' }).error).toBe(
      '外观主题未能加载，请稍后重试。',
    );
  });
});
