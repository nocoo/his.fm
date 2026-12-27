import { themeCoverFrameSrc, themes } from '../src/brand/themes';
import { categoryIdSchema } from '../src/shared/category';
import { episodeCanonicalUrl, formatEpisodeLabel, type PublicEpisode } from '../src/shared/episode';
import { episodeThumbnailKey, episodeThumbnailWidths } from '../src/shared/episode-art';
import { getAppearance } from './appearance';
import { getCategory } from './categories';
import { getPublishedEpisodeWithAudioMeta, resolveCategoryAlias } from './episodes';
import { absoluteMedia, enclosureForEpisode, type PersistedAudioMeta } from './feed';
import { HttpError } from './http';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  Allow: 'GET, HEAD, OPTIONS',
};

function squareCoverDimensions(coverUrl: string, origin: string, mediaBase: string) {
  if (episodeThumbnailKey(coverUrl, origin, mediaBase)) return { width: 1400, height: 1400 };
  try {
    return /^\/images\/episode-\d+\.webp$/i.test(new URL(coverUrl, origin).pathname)
      ? { width: 1400, height: 1400 }
      : null;
  } catch {
    return null;
  }
}

function thumbnailSizes(
  episode: Pick<PublicEpisode, 'id' | 'version' | 'coverUrl'>,
  theme: string,
  origin: string,
) {
  if (
    !episodeThumbnailKey(episode.coverUrl, origin) ||
    /^https:\/\/f\.no\.mt\/images\/episode-0[1-3]\.webp$/.test(episode.coverUrl)
  )
    return undefined;
  const path = `/media/episode-thumbnails/${encodeURIComponent(episode.id)}/${episode.version}/${theme}`;
  return episodeThumbnailWidths.map((width) => ({
    url: new URL(`${path}/${width}.webp`, origin).href,
    width,
  }));
}

export function parseEpisodePageUrl(raw: string | null, origin: string) {
  if (!raw?.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.origin !== new URL(origin).origin) return null;
  const match = /^\/episodes\/([^/]+)\/([^/]+)$/i.exec(parsed.pathname.replace(/\/+$/, '') || '/');
  if (!match) return null;
  const category = decodeURIComponent(match[1]);
  const slug = decodeURIComponent(match[2]);
  if (!categoryIdSchema.safeParse(category).success || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  return { category, slug };
}

function cardResponse(body: unknown, status: number, request: Request, cacheControl: string) {
  const headers = new Headers({
    ...corsHeaders,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(body), { status, headers });
}

export async function buildEpisodeCard(
  env: Env,
  origin: string,
  category: string,
  slug: string,
): Promise<Record<string, unknown> | null> {
  const mediaBase = env.MEDIA_BASE_URL ?? 'https://f.no.mt';
  const resolvedCategory = await resolveCategoryAlias(env.DB, category);
  let episode: PublicEpisode;
  let audioMeta: PersistedAudioMeta;
  try {
    ({ episode, audioMeta } = await getPublishedEpisodeWithAudioMeta(env.DB, slug, {
      category: resolvedCategory,
      origin,
    }));
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return null;
    throw error;
  }
  const [{ theme }, categoryRecord, enclosure] = await Promise.all([
    getAppearance(env.DB),
    getCategory(env.DB, resolvedCategory),
    enclosureForEpisode(
      env.MEDIA,
      origin,
      mediaBase,
      { audioUrl: episode.audioUrl, ...audioMeta },
      new Map(),
    ),
  ]);
  const [paper, ink, accent] = themes[theme].palette;
  const dimensions = squareCoverDimensions(episode.coverUrl, origin, mediaBase);
  const sizes = thumbnailSizes(episode, theme, origin);
  const duration = Math.round(episode.durationSeconds);
  return {
    v: 1,
    status: 'published',
    page_url: episodeCanonicalUrl(origin, episode),
    title: episode.title,
    description: episode.summary,
    show: 'his.fm',
    column: categoryRecord.name,
    episode_label: formatEpisodeLabel(categoryRecord.name, episode.episodeNumber),
    published_at: episode.publishedAt,
    cover: {
      url: absoluteMedia(origin, mediaBase, episode.coverUrl),
      ...(dimensions ?? {}),
      ...(sizes ? { sizes } : {}),
      frame_svg: new URL(themeCoverFrameSrc(theme), origin).href,
    },
    theme: { name: themes[theme].name, accent, ink, paper },
    ...(Number.isSafeInteger(duration) && duration > 0 ? { duration } : {}),
    ...(enclosure ? { audio: { url: enclosure.url, mime: enclosure.type, bytes: enclosure.length } } : {}),
  };
}

export async function routeEpisodeCard(request: Request, env: Env): Promise<Response> {
  if (request.method === 'OPTIONS')
    return new Response(null, { status: 204, headers: new Headers(corsHeaders) });
  if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, '不支持这个请求方式');
  const url = new URL(request.url);
  const lookup = parseEpisodePageUrl(url.searchParams.get('url'), url.origin);
  if (!lookup) return cardResponse({ error: '节目页面链接无效' }, 400, request, 'no-store');
  const card = await buildEpisodeCard(env, url.origin, lookup.category, lookup.slug);
  return card
    ? cardResponse(card, 200, request, 'public, max-age=300, stale-while-revalidate=3600')
    : cardResponse({ v: 1, status: 'not_found' }, 404, request, 'public, max-age=60');
}
