import { toast } from '@nocoo/basalt';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useBeforeUnload, useSearchParams } from 'react-router';
import { type Appearance, type ThemeId, themeIdSchema } from '../shared/appearance';
import type { PublicCategory } from '../shared/category';
import type { Production } from '../shared/production';
import type { SiteSeo, SiteSeoRecord } from '../shared/seo';
import { publishAdminAppearanceTheme } from '../shared/theme-state';
import { errorMessage, mergeDraft } from './model';
import {
  ApiError,
  appearanceService,
  type CoverPreviewSource,
  categoryService,
  productionService,
  siteSeoService,
} from './service';

let environmentNavigationConfirmed = false;
const dirtyForms = new Set<symbol>();

export const hasUnsavedChanges = () => dirtyForms.size > 0;
export function confirmEnvironmentNavigation() {
  environmentNavigationConfirmed = true;
}

export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const form = Symbol();
    dirtyForms.add(form);
    return () => {
      dirtyForms.delete(form);
    };
  }, [dirty]);
  useBeforeUnload((event) => {
    if (dirty && !environmentNavigationConfirmed) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

export function useDraft<T extends Record<string, unknown>>(incoming: T) {
  const [state, setState] = useState({ base: incoming, value: incoming, conflicts: [] as (keyof T)[] });
  let current = state;
  if (JSON.stringify(incoming) !== JSON.stringify(state.base)) {
    const merged = mergeDraft(state.base, state.value, incoming);
    current = {
      base: incoming,
      value: merged.value,
      conflicts: [...new Set([...state.conflicts, ...merged.conflicts])].filter(
        (key) => JSON.stringify(merged.value[key]) !== JSON.stringify(incoming[key]),
      ),
    };
    setState(current);
  }
  return {
    ...current,
    dirty: JSON.stringify(current.value) !== JSON.stringify(incoming),
    change: <Key extends keyof T>(key: Key, value: T[Key]) =>
      setState((s) => ({ ...s, value: { ...s.value, [key]: value } })),
    resolve: (keep: boolean) =>
      setState((s) => ({
        ...s,
        value: keep ? s.value : { ...s.value, ...Object.fromEntries(s.conflicts.map((k) => [k, s.base[k]])) },
        conflicts: [],
      })),
  };
}

export function useAsyncLoad<T>(
  fetcher: (signal?: AbortSignal) => Promise<T>,
  initial: T,
  resetOnLoad = false,
) {
  const [data, setData] = useState<T>(initial);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError('');
      if (resetOnLoad) setData(initial);
      try {
        const result = await fetcher(signal);
        if (!signal?.aborted) setData(result);
        return result;
      } catch (cause) {
        if (!signal?.aborted) setError(errorMessage(cause));
        return undefined;
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [fetcher, resetOnLoad, initial],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  return { data, setData, loading, error, load };
}

const EMPTY_CATEGORIES: PublicCategory[] = [];
const EMPTY_COVERS: CoverPreviewSource[] = [];
const fetchCategories = (signal?: AbortSignal) => categoryService.list(signal).then((r) => r.categories);
const fetchCoverSources = (signal?: AbortSignal) => appearanceService.coverSources(signal);

export function useCategories() {
  const {
    data: categories,
    loading,
    error,
    load,
  } = useAsyncLoad<PublicCategory[]>(fetchCategories, EMPTY_CATEGORIES);
  return { categories, loading, error, load };
}

export function useAppearancePreviews() {
  const {
    data: sources,
    loading,
    error,
    load,
  } = useAsyncLoad<CoverPreviewSource[]>(fetchCoverSources, EMPTY_COVERS, true);
  return { sources, loading, error, load };
}

export function useAppearanceSettings() {
  const [saved, setSaved] = useState<Appearance | null>(null);
  const [params, setParams] = useSearchParams();
  const requested = themeIdSchema.safeParse(params.get('theme'));
  const selected = requested.success ? requested.data : (saved?.theme ?? null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const dirty = Boolean(saved && saved.theme !== selected);
  useUnsavedChanges(dirty);

  const load = useCallback(async (signal?: AbortSignal) => {
    setError('');
    setPending(true);
    try {
      const { appearance } = await appearanceService.read(signal);
      if (signal?.aborted) return;
      setSaved(appearance);
      publishAdminAppearanceTheme(appearance.theme);
      setConflict(false);
      return appearance;
    } catch (cause) {
      if (!signal?.aborted) setError(errorMessage(cause));
    } finally {
      if (!signal?.aborted) setPending(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const setSelected = (theme: ThemeId, replace = false) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set('theme', theme);
        return next;
      },
      { replace },
    );

  async function reload() {
    const appearance = await load();
    if (appearance) setSelected(appearance.theme, true);
  }

  async function save() {
    if (!saved || !selected || pending || !dirty || conflict) return;
    setPending(true);
    setError('');
    try {
      const { appearance } = await appearanceService.save({ theme: selected, version: saved.version });
      setSaved(appearance);
      publishAdminAppearanceTheme(appearance.theme);
    } catch (cause) {
      setError(errorMessage(cause));
      if (cause instanceof ApiError && cause.status === 409) setConflict(true);
    } finally {
      setPending(false);
    }
  }

  return { saved, selected, setSelected, error, pending, conflict, dirty, load, reload, save };
}

const stripSeoMeta = ({ version: _v, updatedAt: _a, updatedBy: _b, ...data }: SiteSeoRecord): SiteSeo => data;

export function useSiteSeoSettings() {
  const [saved, setSaved] = useState<SiteSeoRecord | null>(null);
  const [value, setValue] = useState<SiteSeo | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const dirty = Boolean(saved && value && JSON.stringify(stripSeoMeta(saved)) !== JSON.stringify(value));
  useUnsavedChanges(dirty);

  const load = useCallback(async (signal?: AbortSignal) => {
    setError('');
    setPending(true);
    try {
      const { seo } = await siteSeoService.read(signal);
      if (signal?.aborted) return;
      setSaved(seo);
      setValue(stripSeoMeta(seo));
      setConflict(false);
    } catch (cause) {
      if (!signal?.aborted) setError(errorMessage(cause));
    } finally {
      if (!signal?.aborted) setPending(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function save() {
    if (!saved || !value || pending || !dirty || conflict) return;
    setPending(true);
    setError('');
    try {
      const { seo } = await siteSeoService.save({ ...value, version: saved.version });
      setSaved(seo);
      setValue(stripSeoMeta(seo));
    } catch (cause) {
      setError(errorMessage(cause));
      if (cause instanceof ApiError && cause.status === 409) setConflict(true);
    } finally {
      setPending(false);
    }
  }

  return { saved, value, setValue, error, pending, conflict, dirty, load, save };
}

const adoptProduction = (next: Production) => (cur: Production | null) =>
  !cur || next.version >= cur.version ? next : cur;

export function useProduction(id: string) {
  const [production, setProduction] = useState<Production | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const mutating = useRef(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const result = await productionService.get(id, signal);
        if (!signal?.aborted) setProduction(adoptProduction(result.production));
        setError('');
        setConflict(false);
        return true;
      } catch (cause) {
        if (!signal?.aborted) setError(errorMessage(cause));
        return false;
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function mutate(operation: () => Promise<{ production: Production }>, message: string) {
    if (mutating.current) return false;
    mutating.current = true;
    setPending(true);
    setError('');
    try {
      setProduction(adoptProduction((await operation()).production));
      setConflict(false);
      toast.success(message);
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      setConflict(cause instanceof ApiError && cause.status === 409);
      return false;
    } finally {
      mutating.current = false;
      setPending(false);
    }
  }

  return { production, loading, pending, error, conflict, reload: load, mutate };
}

export function useReferenceSample(url: string) {
  const [attempt, retry] = useReducer((v: number) => v + 1, 0);
  const [sample, setSample] = useState<{
    status: 'loading' | 'available' | 'missing' | 'error';
    playbackUrl: string;
  }>({ status: 'loading', playbackUrl: url });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retrying must recheck the same URL.
  useEffect(() => {
    let cancelled = false;
    setSample({ status: 'loading', playbackUrl: url });
    void fetch(url, { method: 'HEAD', mode: 'cors' })
      .then((res) => {
        if (cancelled) return;
        const token = res.headers.get('ETag')?.replace(/^"|"$/g, '').trim();
        setSample({
          status: res.ok ? 'available' : res.status === 404 ? 'missing' : 'error',
          playbackUrl:
            res.ok && token ? `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(token)}` : url,
        });
      })
      .catch(() => {
        if (!cancelled) setSample({ status: 'error', playbackUrl: url });
      });
    return () => {
      cancelled = true;
    };
  }, [url, attempt]);
  return { ...sample, retry };
}
