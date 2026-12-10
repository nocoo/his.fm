import type { PublicCategory } from './category';
import type { Episode } from './episode';
import type { SeoOverride, SiteSeo } from './seo';

export const PUBLIC_HTML_CACHE_CONTROL = 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400';
export const PUBLIC_FEED_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=86400';
export const PUBLIC_RSS_ROBOTS = 'noindex';
export const APPLE_PODCASTS_URL = 'https://podcasts.apple.com/us/podcast/his-fm/id6826007787';

/** Internal query param that scopes Workers Cache entries to a deployment revision. */
export const PUBLIC_CACHE_REVISION_PARAM = '_hisfm_r';

export function withPublicCacheRevision(url: URL, revision: string): URL {
  const next = new URL(url);
  next.searchParams.set(PUBLIC_CACHE_REVISION_PARAM, revision);
  return next;
}

export function stripPublicCacheRevision(url: URL): URL {
  const next = new URL(url);
  next.searchParams.delete(PUBLIC_CACHE_REVISION_PARAM);
  return next;
}

export function publicContentRequestUrl(request: Request): URL {
  return stripPublicCacheRevision(new URL(request.url));
}

export const isEpisodeSeoIndexable = (seo: SeoOverride | undefined): boolean => !(seo?.noindex ?? false);

export function isPublicEpisodeIndexable(episode: Episode, _origin: string, _site: SiteSeo): boolean {
  return (
    episode.status === 'published' &&
    Boolean(episode.publishedAt) &&
    new Date(episode.publishedAt as string).getTime() <= Date.now() &&
    isEpisodeSeoIndexable(episode.seo)
  );
}

export function filterIndexableEpisodes(episodes: Episode[], origin: string, site: SiteSeo): Episode[] {
  return episodes.filter((ep) => isPublicEpisodeIndexable(ep, origin, site));
}

export function categoriesWithIndexableEpisodes(
  categories: PublicCategory[],
  episodes: Array<{ category: string }>,
): PublicCategory[] {
  return categories.filter((c) => episodes.some((ep) => ep.category === c.id));
}

export function programmeColumnDescription(categories: PublicCategory[]): string {
  const names = categories.map((c) => c.name.trim()).filter(Boolean);
  return names.length
    ? `his.fm 是一档给开发者的中文播客，设有 ${names.map((n) => `「${n}」`).join('、')} 等栏目。`
    : 'his.fm 是一档给开发者的中文播客。';
}

export function programmeColumnDescriptionForEpisodes(
  categories: PublicCategory[],
  episodes: Array<{ category: string }>,
): string {
  return programmeColumnDescription(categoriesWithIndexableEpisodes(categories, episodes));
}

export const CATALOGUE_PAGE_SIZE = 20;

export function parseCataloguePage(value: string | null): number {
  if (!value || !/^[1-9]\d*$/.test(value)) return 1;
  const page = Number(value);
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

export function paginateList<T>(items: T[], page: number, pageSize = CATALOGUE_PAGE_SIZE): T[] {
  const start = (Math.max(1, page) - 1) * pageSize;
  return items.slice(start, start + pageSize);
}

export const cataloguePageCount = (length: number, pageSize = CATALOGUE_PAGE_SIZE): number =>
  Math.max(1, Math.ceil(length / pageSize));

export function cataloguePageHref(categoryId: string | null, page: number): string {
  const params = new URLSearchParams();
  if (categoryId && categoryId !== 'all') params.set('category', categoryId);
  if (page > 1) params.set('page', String(page));
  const q = params.toString();
  return `/episodes${q ? `?${q}` : ''}`;
}

export function catalogueCanonical(
  origin: string,
  categoryId: string | null,
  page: number,
  pageSize = CATALOGUE_PAGE_SIZE,
  totalItems: number,
): string {
  return `${origin}${cataloguePageHref(categoryId, page > 1 && totalItems > pageSize ? page : 1)}`;
}

export function cataloguePaginationLinks(
  origin: string,
  categoryId: string | null,
  page: number,
  totalItems: number,
  pageSize = CATALOGUE_PAGE_SIZE,
): string[] {
  const pages = cataloguePageCount(totalItems, pageSize);
  if (pages <= 1) return [];
  return [
    ...(page > 1
      ? [
          `<link rel="prev" href="${catalogueCanonical(origin, categoryId, page - 1, pageSize, totalItems)}" />`,
        ]
      : []),
    ...(page < pages
      ? [
          `<link rel="next" href="${catalogueCanonical(origin, categoryId, page + 1, pageSize, totalItems)}" />`,
        ]
      : []),
  ];
}
