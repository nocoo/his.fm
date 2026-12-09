import { useCallback, useEffect, useState } from 'react';
import type { PublicCategory } from '../shared/category';
import type { PublicEpisode, PublicEpisodeSummary } from '../shared/episode';
import { getCategories, getEpisodeDetail, getEpisodes } from './model';
import { usePublicData } from './PublicData';

export function useEpisodes() {
  const initial = usePublicData();
  const [state, setState] = useState<{
    episodes: PublicEpisodeSummary[];
    categories: PublicCategory[];
    hasData: boolean;
    loading: boolean;
    error: string;
  }>({
    episodes: initial?.episodes ?? [],
    categories: initial?.categories ?? [],
    hasData: Boolean(initial),
    loading: !initial,
    error: '',
  });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((v) => v + 1), []);
  useEffect(() => {
    if (initial && attempt === 0) {
      setState({
        episodes: initial.episodes,
        categories: initial.categories,
        hasData: true,
        loading: false,
        error: '',
      });
      return;
    }
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true, error: '' }));
    Promise.all([getEpisodes(controller.signal), getCategories(controller.signal)])
      .then(([episodes, categories]) =>
        setState({ episodes, categories, hasData: true, loading: false, error: '' }),
      )
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setState((s) => ({
            ...s,
            loading: false,
            error: cause instanceof Error ? cause.message : '暂时无法加载节目。',
          }));
      });
    return () => controller.abort();
  }, [attempt, initial]);
  return { ...state, retry };
}

const matchesRoute = (ep: PublicEpisode | undefined, category?: string, slug?: string) =>
  Boolean(ep && slug && ep.slug === slug && (!category || ep.category === category));

export function useEpisodeDetail(category: string | undefined, slug: string | undefined) {
  const initial = usePublicData()?.episode;
  const fromServer = matchesRoute(initial, category, slug) ? initial : undefined;
  const [state, setState] = useState<{ episode: PublicEpisode | null; loading: boolean; error: string }>({
    episode: fromServer ?? null,
    loading: !fromServer,
    error: '',
  });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((v) => v + 1), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Route parameters and retry counter restart the request.
  useEffect(() => {
    if (matchesRoute(initial, category, slug)) {
      setState({ episode: initial ?? null, loading: false, error: '' });
      return;
    }
    const controller = new AbortController();
    setState({ episode: null, loading: true, error: '' });
    getEpisodeDetail(category, slug, controller.signal)
      .then((episode) => !controller.signal.aborted && setState({ episode, loading: false, error: '' }))
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setState({
            episode: null,
            loading: false,
            error: cause instanceof Error ? cause.message : '这期节目暂时无法加载。',
          });
      });
    return () => controller.abort();
  }, [initial, category, slug, attempt]);
  return { ...state, retry };
}
