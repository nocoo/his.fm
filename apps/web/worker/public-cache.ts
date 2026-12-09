import { themeIdSchema } from '../src/shared/appearance';
import { PUBLIC_HTML_CACHE_CONTROL } from '../src/shared/public-cache-policy';
import { PUBLIC_CACHE_REVISION_PARAM, publicContentRequestUrl } from '../src/shared/public-cache-revision';
import { episodeArtRoute } from './episode-art';
import { routeEpisodeThumbnail } from './episode-thumbnails';
import { resolveCategoryAlias } from './episodes';
import { feedResponse, feedRoute } from './feed-response';
import { HttpError, json, redirect } from './http';
import { maybeServePublicHtml } from './public-html';

export const thumbnailRoute = /^\/media\/episode-thumbnails\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)\.webp$/;
const publicPage = /^\/(?:about|episodes(?:\/[^/]+){0,2})?$/;
const legacyEpisodePath = /^\/episodes\/[^/]+$/;

export async function maybeRedirectCatalogueCategoryRequest(
  request: Request,
  db: D1Database,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== '/episodes' || !['GET', 'HEAD'].includes(request.method)) return null;
  const raw = url.searchParams.get('category');
  if (!raw || raw === 'all') return null;
  const canonical = await resolveCategoryAlias(db, raw);
  if (canonical === raw) return null;
  const next = new URL(url);
  next.searchParams.set('category', canonical);
  return redirect(`${next.pathname}${next.search}`);
}

export async function maybeRedirectCategoryFeedRequest(
  request: Request,
  db: D1Database,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!feedRoute.test(url.pathname) || !['GET', 'HEAD'].includes(request.method)) return null;
  const categoryId = /^\/feeds\/([a-z0-9-]+)\.xml$/.exec(url.pathname)?.[1];
  if (!categoryId) return null;
  const canonical = await resolveCategoryAlias(db, categoryId);
  return canonical === categoryId ? null : redirect(`/feeds/${canonical}.xml${url.search}`);
}

export function cacheablePublicRequest(request: Request): boolean {
  const url = new URL(request.url);
  if (!['GET', 'HEAD'].includes(request.method) || url.origin !== 'https://his.fm') return false;
  if (episodeArtRoute.test(url.pathname)) return false;
  if (thumbnailRoute.test(url.pathname) || feedRoute.test(url.pathname)) return !url.search;
  if (!publicPage.test(url.pathname) || legacyEpisodePath.test(url.pathname)) return false;
  const seen = new Set<string>();
  for (const [key, value] of url.searchParams) {
    if (seen.has(key)) return false;
    seen.add(key);
    if (key === 'theme' && themeIdSchema.safeParse(value).success) continue;
    if (key === 'category' && url.pathname === '/episodes' && /^[a-z0-9-]{1,120}$/.test(value)) continue;
    if (key === 'page' && url.pathname === '/episodes' && /^[1-9]\d*$/.test(value)) continue;
    if (key === PUBLIC_CACHE_REVISION_PARAM) continue;
    return false;
  }
  return true;
}

export function invalidatesPublicContent(request: Request, response: Response): boolean {
  return (
    response.ok &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) &&
    /^\/(?:admin\/api|api\/agent)\/(?:episodes|productions|categories|seo|appearance)(?:\/|$)/.test(
      new URL(request.url).pathname,
    )
  );
}

export async function publicContentResponse(request: Request, env: Env): Promise<Response> {
  const url = publicContentRequestUrl(request);
  const pathname = url.pathname;
  const canonicalRequest = new Request(url, request);
  // The legacy slug answers with a 301, so it never enters the cache but must still resolve here.
  if (!cacheablePublicRequest(canonicalRequest) && !legacyEpisodePath.test(pathname))
    return json({ error: '页面不存在' }, 404);
  try {
    const thumbnail = thumbnailRoute.exec(pathname);
    const response = feedRoute.test(pathname)
      ? await feedResponse(canonicalRequest, env)
      : thumbnail
        ? await routeEpisodeThumbnail(
            canonicalRequest,
            env,
            thumbnail[1],
            thumbnail[2],
            thumbnail[3],
            thumbnail[4],
          )
        : await maybeServePublicHtml(canonicalRequest, env);
    if (!response) return json({ error: '页面不存在' }, 404);
    if (response.status !== 200) response.headers.set('Cache-Control', 'no-store');
    else if (response.headers.get('Content-Type')?.startsWith('text/html'))
      response.headers.set('Cache-Control', PUBLIC_HTML_CACHE_CONTROL);
    return response;
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.status >= 500)
        return new Response(error.message, {
          status: error.status,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      return json({ error: error.message }, error.status);
    }
    throw error;
  }
}

export const CSP_NONCE_PLACEHOLDER = '__HISFM_CSP_NONCE__';

export async function freshPublicHtml(response: Response): Promise<Response> {
  const nonce = crypto.randomUUID();
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', PUBLIC_HTML_CACHE_CONTROL);
  for (const name of ['Content-Length', 'Content-Encoding', 'ETag', 'Age']) headers.delete(name);
  const htmlBody = await response.text();
  const traks = htmlBody.includes('track-collect.nocoo.cloud');
  headers.set(
    'Content-Security-Policy',
    `base-uri 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'nonce-${nonce}'${traks ? ' https://track-collect.nocoo.cloud' : ''}`,
  );
  return new Response(htmlBody.replaceAll(`nonce="${CSP_NONCE_PLACEHOLDER}"`, `nonce="${nonce}"`), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
