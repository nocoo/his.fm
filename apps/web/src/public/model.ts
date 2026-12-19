import { publicAppearanceSchema, type ThemeId } from '../shared/appearance';
import type { PublicCategory } from '../shared/category';
import {
  compareColumnEpisodes,
  formatEpisodeLabel,
  type PublicEpisode,
  type PublicEpisodeSummary,
} from '../shared/episode';
import { categoriesWithIndexableEpisodes } from '../shared/public-runtime';

export function relatedEpisodes(episodes: PublicEpisodeSummary[], current: PublicEpisodeSummary, limit = 3) {
  const col = episodes.filter((e) => e.category === current.category).sort(compareColumnEpisodes);
  const idx = col.findIndex((e) => e.id === current.id);
  const currentTags = new Set(current.tags.map((t) => t.trim().toLocaleLowerCase()).filter(Boolean));
  const tagOverlap = (ep: PublicEpisodeSummary) =>
    ep.tags.reduce((n, t) => n + (currentTags.has(t.trim().toLocaleLowerCase()) ? 1 : 0), 0);

  let same: PublicEpisodeSummary[];
  if (idx >= 0) {
    const neighborIds = new Set([col[idx - 1]?.id, col[idx + 1]?.id].filter(Boolean));
    const nonAdjacent = col
      .map((ep, i) => ({ ep, dist: Math.abs(i - idx), overlap: tagOverlap(ep) }))
      .filter(({ ep }) => ep.id !== current.id && !neighborIds.has(ep.id))
      .sort((a, b) => b.overlap - a.overlap || a.dist - b.dist || compareColumnEpisodes(a.ep, b.ep))
      .map(({ ep }) => ep);
    const adjacent = col.filter((ep) => neighborIds.has(ep.id));
    same = [...nonAdjacent, ...adjacent];
  } else {
    same = col.filter((ep) => ep.id !== current.id);
  }

  return [...same, ...episodes.filter((e) => e.id !== current.id && e.category !== current.category)].slice(
    0,
    limit,
  );
}

export function adjacentEpisodesInColumn(
  episodes: PublicEpisodeSummary[],
  current: PublicEpisodeSummary,
): { previous: PublicEpisodeSummary | null; next: PublicEpisodeSummary | null } {
  const col = episodes.filter((e) => e.category === current.category).sort(compareColumnEpisodes);
  const idx = col.findIndex((e) => e.id === current.id);
  if (idx < 0) return { previous: null, next: null };
  return { previous: col[idx + 1] ?? null, next: col[idx - 1] ?? null };
}

export const catalogueCategoryFromSearch = (category: string | null) => category ?? 'all';

export function catalogueSearchParamsForCategory(searchParams: URLSearchParams, next: string) {
  const params = new URLSearchParams(searchParams);
  params.delete('page');
  if (next === 'all') params.delete('category');
  else params.set('category', next);
  return params;
}

export function catalogueHref(searchParams: URLSearchParams, category: string) {
  const qs = catalogueSearchParamsForCategory(searchParams, category).toString();
  return `/episodes${qs ? `?${qs}` : ''}`;
}

export const categoriesWithEpisodes = categoriesWithIndexableEpisodes;

export function filterEpisodes(episodes: PublicEpisodeSummary[], category: string, query: string) {
  const q = query.trim().toLocaleLowerCase();
  const filtered = episodes.filter(
    (e) =>
      (category === 'all' || e.category === category) &&
      [e.title, e.summary, ...e.tags].join(' ').toLocaleLowerCase().includes(q),
  );
  return category === 'all' ? filtered : filtered.sort(compareColumnEpisodes);
}

export const categoryLabel = (category: PublicEpisodeSummary['category'], categories: PublicCategory[]) =>
  categories.find((c) => c.id === category)?.name;

export const episodeDisplayLabel = (
  episode: Pick<PublicEpisodeSummary, 'category' | 'episodeNumber'>,
  categories: PublicCategory[],
) => formatEpisodeLabel(categoryLabel(episode.category, categories) ?? '栏目', episode.episodeNumber);

export const durationLabel = (seconds: number) =>
  seconds > 0 ? `${Math.ceil(seconds / 60)} 分钟` : '时长待定';

const dateFmt = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: 'Asia/Shanghai',
});
export const dateLabel = (date: string | null) =>
  date ? dateFmt.format(new Date(date)).replaceAll('/', '.') : '即将发布';

async function fetchJson<T>(url: string, errorMessage: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(errorMessage);
  return (await res.json()) as T;
}

export const getCategories = (signal?: AbortSignal) =>
  fetchJson<{ categories: PublicCategory[] }>('/api/categories', '栏目暂时没有加载出来，请再试一次。', {
    signal,
  }).then((r) => r.categories);

export const getEpisodes = (signal?: AbortSignal) =>
  fetchJson<{ episodes: PublicEpisodeSummary[] }>('/api/episodes', '节目暂时没有加载出来，请再试一次。', {
    signal,
  }).then((r) => r.episodes);

export const episodeRequestPath = (category?: string, slug?: string) =>
  !slug
    ? null
    : category
      ? `/api/episodes/${encodeURIComponent(category)}/${encodeURIComponent(slug)}`
      : `/api/episodes/${encodeURIComponent(slug)}`;

export async function getEpisodeDetail(
  category: string | undefined,
  slug: string | undefined,
  signal?: AbortSignal,
): Promise<PublicEpisode | null> {
  const path = episodeRequestPath(category, slug);
  if (!path) return null;
  const res = await fetch(path, { signal });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('这期节目暂时没有加载出来，请再试一次。');
  return ((await res.json()) as { episode: PublicEpisode }).episode;
}

export async function getAppearance(signal?: AbortSignal) {
  const { appearance } = await fetchJson<{ appearance?: unknown }>(
    '/api/appearance',
    '网站外观暂时没有加载出来，请再试一次。',
    { signal, cache: 'no-store' },
  );
  const parsed = publicAppearanceSchema.safeParse(appearance);
  if (!parsed.success) throw new Error('网站外观设置无法识别，请稍后重试。');
  return parsed.data;
}

export function appearanceHref(path: string, preview: ThemeId | null) {
  if (!preview || path.startsWith('/login') || path.startsWith('/admin')) return path;
  const url = new URL(path, 'https://his.fm');
  url.searchParams.set('theme', preview);
  return `${url.pathname}${url.search}${url.hash}`;
}
