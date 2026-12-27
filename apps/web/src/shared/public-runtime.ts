import { z } from 'zod';
import type { PublicCategory } from './category';
import type { Episode } from './episode';
import type { SeoOverride, SiteSeo } from './seo';

export const PUBLIC_HTML_CACHE_CONTROL = 'public, max-age=0, s-maxage=86400, stale-while-revalidate=86400';
export const PUBLIC_HTML_DELIVERY_CACHE_CONTROL = 'private, no-cache';
export const PUBLIC_FEED_CACHE_CONTROL = 'public, max-age=300, s-maxage=86400, stale-while-revalidate=86400';
export const PUBLIC_FEED_DELIVERY_CACHE_CONTROL =
  'public, max-age=300, s-maxage=300, stale-while-revalidate=600';
export const PUBLIC_LLMS_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=3600';
export const PUBLIC_RSS_ROBOTS = 'noindex';
export const APPLE_PODCASTS_URL = 'https://podcasts.apple.com/us/podcast/his-fm/id6826007787';

/** Internal query param that scopes HTML/RSS Workers Cache entries to a deployment revision. */
export const PUBLIC_CACHE_REVISION_PARAM = '_hisfm_r';
/** Independent render-version query param so immutable thumbnails survive Worker deployments. */
export const PUBLIC_THUMBNAIL_RENDER_PARAM = '_hisfm_t';
export const PUBLIC_THUMBNAIL_RENDER_REVISION = '1';

export const cachePurgeRequestSchema = z
  .strictObject({
    scope: z.enum(['pending', 'public']).default('pending'),
    episodeIds: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  })
  .refine((value) => value.scope === 'public' || !value.episodeIds?.length, {
    message: '仅在 scope 为 public 时允许指定 episodeIds',
    path: ['episodeIds'],
  });

export function withPublicCacheRevision(url: URL, revision: string): URL {
  const next = new URL(url);
  next.searchParams.set(PUBLIC_CACHE_REVISION_PARAM, revision);
  return next;
}

export function withThumbnailRenderRevision(url: URL, revision = PUBLIC_THUMBNAIL_RENDER_REVISION): URL {
  const next = new URL(url);
  next.searchParams.set(PUBLIC_THUMBNAIL_RENDER_PARAM, revision);
  return next;
}

export function stripPublicCacheRevision(url: URL): URL {
  const next = new URL(url);
  next.searchParams.delete(PUBLIC_CACHE_REVISION_PARAM);
  next.searchParams.delete(PUBLIC_THUMBNAIL_RENDER_PARAM);
  return next;
}

export function publicContentRequestUrl(request: Request): URL {
  return stripPublicCacheRevision(new URL(request.url));
}

export const isEpisodeSeoIndexable = (seo: SeoOverride | undefined): boolean => !(seo?.noindex ?? false);

export type IndexableEpisodeCandidate = Pick<Episode, 'status' | 'publishedAt' | 'seo'>;

export function isPublicEpisodeIndexable(
  episode: IndexableEpisodeCandidate,
  _origin: string,
  _site: SiteSeo,
): boolean {
  return (
    episode.status === 'published' &&
    Boolean(episode.publishedAt) &&
    new Date(episode.publishedAt as string).getTime() <= Date.now() &&
    isEpisodeSeoIndexable(episode.seo)
  );
}

export function filterIndexableEpisodes<T extends IndexableEpisodeCandidate>(
  episodes: T[],
  origin: string,
  site: SiteSeo,
): T[] {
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

export function cataloguePageRedirectTarget(
  categoryId: string | null,
  rawPage: string | null,
  totalItems: number,
  theme?: string | null,
  pageSize = CATALOGUE_PAGE_SIZE,
): string | null {
  if (rawPage === null) return null;
  const valid = /^[1-9]\d*$/.test(rawPage) && Number.isSafeInteger(Number(rawPage));
  const pages = cataloguePageCount(totalItems, pageSize);
  if (valid) {
    const parsed = Number(rawPage);
    if (parsed > 1 && parsed <= pages) return null;
  }
  const base = cataloguePageHref(categoryId, 1);
  if (!theme) return base;
  const url = new URL(base, 'https://his.fm');
  url.searchParams.set('theme', theme);
  return `${url.pathname}${url.search}`;
}

export function cataloguePageNumbers(currentPage: number, totalPages: number): Array<number | 'ellipsis'> {
  if (totalPages <= 1) return [];
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const candidates = new Set<number>([
    1,
    totalPages,
    currentPage - 1,
    currentPage,
    currentPage + 1,
    ...(currentPage <= 3 ? [2] : []),
    ...(currentPage >= totalPages - 2 ? [totalPages - 1] : []),
  ]);
  const sorted = [...candidates].filter((n) => n >= 1 && n <= totalPages).sort((a, b) => a - b);
  const items: Array<number | 'ellipsis'> = [];
  for (let i = 0; i < sorted.length; i += 1) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) items.push('ellipsis');
    items.push(sorted[i]);
  }
  return items;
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
