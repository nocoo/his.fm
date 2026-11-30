import { publicAppearanceSchema, type ThemeId } from '../shared/appearance';
import type { PublicCategory } from '../shared/category';
import { compareColumnEpisodes, type PublicEpisode, type PublicEpisodeSummary } from '../shared/episode';
import { formatEpisodeLabel } from '../shared/episode-display';
import { categoriesWithIndexableEpisodes } from '../shared/public-index';

export function relatedEpisodes(episodes: PublicEpisodeSummary[], current: PublicEpisodeSummary, limit = 3) {
  const sameColumn = episodes
    .filter((episode) => episode.id !== current.id && episode.category === current.category)
    .sort(compareColumnEpisodes);
  const fallback = episodes.filter(
    (episode) => episode.id !== current.id && episode.category !== current.category,
  );
  return [...sameColumn, ...fallback].slice(0, limit);
}

export function adjacentEpisodesInColumn(episodes: PublicEpisodeSummary[], current: PublicEpisodeSummary) {
  const column = episodes
    .filter((episode) => episode.category === current.category)
    .sort(compareColumnEpisodes);
  const index = column.findIndex((episode) => episode.id === current.id);
  if (index < 0) return { previous: null, next: null };
  return {
    previous: index < column.length - 1 ? column[index + 1] : null,
    next: index > 0 ? column[index - 1] : null,
  };
}

export function catalogueCategoryFromSearch(category: string | null) {
  return category ?? 'all';
}

export function catalogueSearchParamsForCategory(searchParams: URLSearchParams, next: string) {
  const params = new URLSearchParams(searchParams);
  params.delete('page');
  if (next === 'all') params.delete('category');
  else params.set('category', next);
  return params;
}

export function catalogueHref(searchParams: URLSearchParams, category: string) {
  const params = catalogueSearchParamsForCategory(searchParams, category).toString();
  return `/episodes${params ? `?${params}` : ''}`;
}

export function categoriesWithEpisodes(categories: PublicCategory[], episodes: PublicEpisodeSummary[]) {
  return categoriesWithIndexableEpisodes(categories, episodes);
}

export function filterEpisodes(episodes: PublicEpisodeSummary[], category: string, query: string) {
  const search = query.trim().toLocaleLowerCase();
  const filtered = episodes.filter(
    (episode) =>
      (category === 'all' || episode.category === category) &&
      [episode.title, episode.summary, ...episode.tags].join(' ').toLocaleLowerCase().includes(search),
  );
  return category === 'all' ? filtered : filtered.sort(compareColumnEpisodes);
}

export function categoryLabel(category: PublicEpisodeSummary['category'], categories: PublicCategory[]) {
  return categories.find((item) => item.id === category)?.name;
}

export function episodeDisplayLabel(
  episode: Pick<PublicEpisodeSummary, 'category' | 'episodeNumber'>,
  categories: PublicCategory[],
): string {
  const name = categoryLabel(episode.category, categories);
  return name
    ? formatEpisodeLabel(name, episode.episodeNumber)
    : formatEpisodeLabel('栏目', episode.episodeNumber);
}
export async function getCategories(signal?: AbortSignal): Promise<PublicCategory[]> {
  const response = await fetch('/api/categories', { signal });
  if (!response.ok) throw new Error('栏目暂时没有加载出来，请再试一次。');
  return ((await response.json()) as { categories: PublicCategory[] }).categories;
}

export function durationLabel(seconds: number) {
  return seconds > 0 ? `${Math.ceil(seconds / 60)} 分钟` : '时长待定';
}

export function dateLabel(date: string | null) {
  return date
    ? new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        timeZone: 'Asia/Shanghai',
      })
        .format(new Date(date))
        .replaceAll('/', '.')
    : '即将发布';
}

export async function getEpisodes(signal?: AbortSignal): Promise<PublicEpisodeSummary[]> {
  const response = await fetch('/api/episodes', { signal });
  if (!response.ok) throw new Error('节目暂时没有加载出来，请再试一次。');
  const result = (await response.json()) as { episodes: PublicEpisodeSummary[] };
  return result.episodes;
}

export function episodeRequestPath(category?: string, slug?: string) {
  if (!slug) return null;
  return category
    ? `/api/episodes/${encodeURIComponent(category)}/${encodeURIComponent(slug)}`
    : `/api/episodes/${encodeURIComponent(slug)}`;
}

export async function getEpisodeDetail(
  category: string | undefined,
  slug: string | undefined,
  signal?: AbortSignal,
): Promise<PublicEpisode | null> {
  const path = episodeRequestPath(category, slug);
  if (!path) return null;
  const response = await fetch(path, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('这期节目暂时没有加载出来，请再试一次。');
  const result = (await response.json()) as { episode: PublicEpisode };
  return result.episode;
}

export async function getAppearance(signal?: AbortSignal) {
  const response = await fetch('/api/appearance', { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('网站外观暂时没有加载出来，请再试一次。');
  const result = (await response.json()) as { appearance?: unknown };
  const parsed = publicAppearanceSchema.safeParse(result.appearance);
  if (!parsed.success) throw new Error('网站外观设置无法识别，请稍后重试。');
  return parsed.data;
}

export function appearanceHref(path: string, preview: ThemeId | null) {
  if (!preview || path.startsWith('/login') || path.startsWith('/admin')) return path;
  const url = new URL(path, 'https://his.fm');
  url.searchParams.set('theme', preview);
  return `${url.pathname}${url.search}${url.hash}`;
}
