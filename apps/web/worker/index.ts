import { version } from '../../../package.json';
import { themeFaviconSrc } from '../src/brand/themes';
import {
  PUBLIC_FEED_DELIVERY_CACHE_CONTROL,
  PUBLIC_HTML_DELIVERY_CACHE_CONTROL,
  PUBLIC_THUMBNAIL_RENDER_REVISION,
  withPublicCacheRevision,
  withThumbnailRenderRevision,
} from '../src/shared/public-runtime';
import { discoveryLinks, routeAgent, routeDiscovery } from './agent-api';
import { getAppearance } from './appearance';
import { accessLogin, authenticate, enrichSession, isLocal, localLogin, logout } from './auth';
import { routeEpisodeCard } from './card';
import { listCategories } from './categories';
import { buildLlmsFull, buildRobotsTxt, buildSitemap } from './discovery';
import { episodeArtRoute, routeEpisodeArt } from './episode-art';
import { routeEpisodeThumbnail } from './episode-thumbnails';
import { getEpisode, listPublishedEpisodeSummaries } from './episodes';
import { conditionalFeedResponse, feedResponse, feedRoute } from './feed-response';
import { HttpError, json, requireSameOrigin } from './http';
import { routeManagement } from './management';
import { streamMedia } from './media';
import {
  cacheablePublicRequest,
  episodeThumbnailTag,
  freshPublicHtml,
  maybeRedirectCatalogueCategoryRequest,
  maybeRedirectCategoryFeedRequest,
  publicCacheInvalidationPlan,
  purgePublicCache,
  thumbnailRoute,
} from './public-cache';
import { maybeServePublicHtml } from './public-html';
import { getSiteSeo } from './seo-store';
import { runStorageGc } from './storage';

const isGetOrHead = (request: Request) => request.method === 'GET' || request.method === 'HEAD';
const headAware = (request: Request, response: Response) =>
  request.method === 'HEAD' ? new Response(null, response) : response;

async function media(request: Request, env: Env, path: string) {
  if (!isGetOrHead(request)) throw new HttpError(405, '不支持这个请求方式');
  const key = path.slice('/media/'.length);
  if (!key || key.includes('..') || !/^[a-zA-Z0-9/_.-]+$/.test(key)) throw new HttpError(404, '媒体不存在');
  const object = await env.MEDIA.head(key);
  if (!object) throw new HttpError(404, '媒体不存在');
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('ETag', object.httpEtag);
  headers.set(
    'Cache-Control',
    /^brand\/frames\/[^/]+\.svg$/.test(key) ||
      /^images\/(?:hero-retina-20260926-|identity\/.*-[a-f0-9]{16}\.webp$)/.test(key)
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=3600',
  );
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  return streamMedia(request, env.MEDIA, object, headers);
}

async function route(request: Request, env: Env, url: URL, ctx?: ExecutionContext): Promise<Response> {
  const { pathname: path, origin } = url;
  if (import.meta.env.DEV && /^\/(?:@|src\/|node_modules\/)/.test(path)) return env.ASSETS.fetch(request);
  if (url.hostname === 'www.his.fm' || (url.hostname === 'his.fm' && url.protocol === 'http:')) {
    const canonical = new URL(url);
    canonical.protocol = 'https:';
    canonical.hostname = 'his.fm';
    return Response.redirect(canonical.href, 308);
  }
  if (path === '/favicon.svg') {
    if (!isGetOrHead(request)) throw new HttpError(405, '不支持这个请求方式');
    const { theme } = await getAppearance(env.DB);
    return new Response(null, {
      status: 302,
      headers: { Location: new URL(themeFaviconSrc(theme), origin).href, 'Cache-Control': 'no-store' },
    });
  }
  if (isGetOrHead(request) && /^\/(?:about|login|episodes(?:\/[^/]+){0,2})\/+$/i.test(path)) {
    const trimmed = new URL(url);
    trimmed.pathname = path.replace(/\/+$/, '');
    return Response.redirect(trimmed.href, 308);
  }
  const episodeArt = episodeArtRoute.exec(path);
  if (episodeArt) return routeEpisodeArt(request, env, episodeArt[1], episodeArt[2] as 'art' | 'share', ctx);
  if (env.ENVIRONMENT !== 'local') {
    const redirected =
      (await maybeRedirectCatalogueCategoryRequest(request, env.DB)) ??
      (await maybeRedirectCategoryFeedRequest(request, env.DB));
    if (redirected) return redirected;
  }
  if (ctx && env.ENVIRONMENT !== 'local' && cacheablePublicRequest(request)) {
    const cacheTargetUrl = thumbnailRoute.test(path)
      ? withThumbnailRenderRevision(url, PUBLIC_THUMBNAIL_RENDER_REVISION)
      : withPublicCacheRevision(url, __BUILD_REVISION__);
    const cached = await ctx.exports.PublicContent.fetch(
      new Request(cacheTargetUrl, { method: 'GET', redirect: 'manual' }),
    );
    const response = new Response(cached.body, cached);
    response.headers.delete('Cache-Tag');
    response.headers.set('X-Public-Cache', cached.headers.get('CF-Cache-Status') ?? 'UNKNOWN');
    if (feedRoute.test(path)) {
      if (response.status === 200 || response.status === 304)
        response.headers.set('Cache-Control', PUBLIC_FEED_DELIVERY_CACHE_CONTROL);
      return conditionalFeedResponse(request, response);
    }
    if (request.method === 'HEAD') {
      void response.body?.cancel();
      return new Response(null, response);
    }
    return response;
  }
  const shell = () => env.ASSETS.fetch(new Request(new URL('/', request.url), request));
  const discovery = await routeDiscovery(request, env);
  if (discovery) return discovery;
  if (path.startsWith('/api/agent/')) return routeAgent(request, env, ctx);
  if (path === '/api/live') {
    if (request.method !== 'GET') throw new HttpError(405, '不支持这个请求方式');
    await env.DB.prepare('SELECT 1').first();
    return json({ status: 'ok', service: 'his.fm', version, revision: __BUILD_REVISION__ });
  }
  if (path === '/robots.txt' || path === '/sitemap.xml' || path === '/llms-full.txt') {
    if (!isGetOrHead(request)) throw new HttpError(405, '不支持这个请求方式');
    const [body, contentType, maxAge] =
      path === '/robots.txt'
        ? [buildRobotsTxt(origin), 'text/plain; charset=utf-8', 3600]
        : path === '/sitemap.xml'
          ? [await buildSitemap(env.DB, origin), 'application/xml; charset=utf-8', 600]
          : [await buildLlmsFull(env.DB, origin), 'text/markdown; charset=utf-8', 600];
    return headAware(
      request,
      new Response(body, {
        headers: { 'Content-Type': contentType, 'Cache-Control': `public, max-age=${maxAge}` },
      }),
    );
  }
  if (feedRoute.test(path)) {
    const res = await feedResponse(request, env);
    if (res.status === 200 || res.status === 304)
      res.headers.set('Cache-Control', PUBLIC_FEED_DELIVERY_CACHE_CONTROL);
    return res;
  }
  if (path === '/api/episodes') {
    if (request.method !== 'GET') throw new HttpError(405, '不支持这个请求方式');
    return json({ episodes: await listPublishedEpisodeSummaries(env.DB) });
  }
  if (path === '/api/categories') {
    if (request.method !== 'GET') throw new HttpError(405, '不支持这个请求方式');
    return json({ categories: await listCategories(env.DB) });
  }
  if (path === '/api/appearance') {
    if (request.method !== 'GET') throw new HttpError(405, '不支持这个请求方式');
    return json({ appearance: { theme: (await getAppearance(env.DB)).theme } });
  }
  if (path === '/api/site-seo') {
    if (!isGetOrHead(request)) throw new HttpError(405, '不支持这个请求方式');
    const { version: _v, updatedAt: _a, updatedBy: _b, ...seo } = await getSiteSeo(env.DB);
    return headAware(request, json({ seo }));
  }
  if (path === '/api/card') return routeEpisodeCard(request, env);
  const apiEpisode = /^\/api\/episodes\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if (apiEpisode) {
    if (request.method !== 'GET') throw new HttpError(405, '不支持这个请求方式');
    const [, first, second] = apiEpisode;
    return json({
      episode: await getEpisode(env.DB, second ?? first, true, undefined, {
        ...(second ? { category: first } : {}),
        origin,
      }),
    });
  }
  const thumbnail = thumbnailRoute.exec(path);
  if (thumbnail)
    return routeEpisodeThumbnail(request, env, thumbnail[1], thumbnail[2], thumbnail[3], thumbnail[4]);
  if (path.startsWith('/media/')) return media(request, env, path);
  if (path === '/admin' || path.startsWith('/admin/')) {
    if (path === '/admin/api/dev-login' && request.method === 'POST') return localLogin(request, env);
    const session = await authenticate(request, env);
    const api = path === '/admin/api' || path.startsWith('/admin/api/');
    if (!session) {
      if (api) throw new HttpError(401, '请先登录管理后台');
      return isLocal(request, env) ? shell() : accessLogin();
    }
    if (path.startsWith('/admin/api/')) {
      if (!isGetOrHead(request)) requireSameOrigin(request);
      const response = await routeManagement(
        request,
        env,
        path.slice('/admin/api'.length),
        { kind: 'human', name: session.user.email },
        ctx,
      );
      if (response) return response;
    }
    if (path === '/admin/api/session' && request.method === 'GET') return json(await enrichSession(session));
    if (path === '/admin/api/logout' && request.method === 'POST') return logout(request, env);
    if (api) throw new HttpError(404, '接口不存在');
    const asset = await (path.includes('.') ? env.ASSETS.fetch(request) : shell());
    const response = new Response(asset.body, asset);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }
  if (path === '/api' || path.startsWith('/api/'))
    return json(
      {
        error: '接口不存在，请读取服务发现',
        code: 'not_found',
        documentation: `${origin}/api/agent/instructions`,
      },
      404,
      { Link: discoveryLinks(origin) },
    );
  if (path === '/login') return shell();
  return (await maybeServePublicHtml(request, env)) ?? env.ASSETS.fetch(request);
}

const isPublicDocumentPath = (path: string) =>
  path === '/' || path === '/about' || path === '/episodes' || /^\/episodes\/[^/]+(?:\/[^/]+)?$/.test(path);

const publicErrorResponse = (status: number, message: string) =>
  new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });

async function respond(request: Request, env: Env, url: URL, ctx?: ExecutionContext): Promise<Response> {
  const { pathname, origin } = url;
  try {
    return await route(request, env, url, ctx);
  } catch (error) {
    if (error instanceof HttpError) {
      return isPublicDocumentPath(pathname) && error.status >= 500
        ? publicErrorResponse(error.status, error.message)
        : json({ error: error.message }, error.status);
    }
    console.error(
      JSON.stringify({
        event: 'request_failed',
        path: pathname,
        message: error instanceof Error ? error.message : 'Unknown error',
      }),
    );
    if (isPublicDocumentPath(pathname)) return publicErrorResponse(503, '页面暂时无法加载，请稍后重试。');
    return json(
      {
        error: '暂时无法完成操作，请稍后重试',
        ...(pathname.startsWith('/api/agent/')
          ? { code: 'internal_error', documentation: `${origin}/api/agent/instructions` }
          : {}),
      },
      500,
      { Link: discoveryLinks(origin) },
    );
  }
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    let response = await respond(request, env, url, ctx);
    if (ctx && env.ENVIRONMENT !== 'local') {
      const plan = publicCacheInvalidationPlan(request, response);
      if (plan) {
        try {
          const tags = [...plan.tags];
          if (plan.productionId) {
            const linked = await env.DB.prepare('SELECT id FROM episodes WHERE source_production_id = ?')
              .bind(plan.productionId)
              .first<{ id: string }>();
            if (linked?.id) tags.push(episodeThumbnailTag(linked.id));
          }
          const purgeResult = await purgePublicCache(env, ctx, tags);
          if (!purgeResult.ok) {
            response = new Response(response.body, response);
            response.headers.set('X-Public-Cache', 'invalidation-failed');
          }
        } catch (error) {
          console.error(JSON.stringify({ event: 'public_cache_purge_failed', message: String(error) }));
          response = new Response(response.body, response);
          response.headers.set('X-Public-Cache', 'invalidation-failed');
        }
      }
    }
    const html = response.headers.get('Content-Type')?.startsWith('text/html');
    if (html && env.ENVIRONMENT !== 'local') response = await freshPublicHtml(response);
    const headers = new Headers(response.headers);
    const publicPage =
      html &&
      response.status === 200 &&
      !url.pathname.startsWith('/admin') &&
      !url.pathname.startsWith('/login');
    if (publicPage) headers.set('Cache-Control', PUBLIC_HTML_DELIVERY_CACHE_CONTROL);
    else if (html || (response.status >= 300 && response.status < 400 && response.status !== 304))
      headers.set('Cache-Control', 'no-store');
    if (url.protocol === 'https:') headers.set('Strict-Transport-Security', 'max-age=31536000');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('X-Frame-Options', 'DENY');
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (!headers.has('Content-Security-Policy'))
      headers.set('Content-Security-Policy', "base-uri 'none'; object-src 'none'; frame-ancestors 'none'");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx?: ExecutionContext): Promise<void> {
    if (env.ENVIRONMENT === 'local') return;
    if (ctx) {
      try {
        await purgePublicCache(env, ctx, [], { backlogLimit: 100 });
      } catch (error) {
        console.error(
          JSON.stringify({ event: 'scheduled_cache_purge_replay_failed', message: String(error) }),
        );
      }
    }
    await runStorageGc(env);
  },
} satisfies ExportedHandler<Env>;
