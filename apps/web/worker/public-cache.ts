import { createHash } from 'node:crypto';
import { z } from 'zod';
import { themeIdSchema } from '../src/shared/appearance';
import type { Actor } from '../src/shared/production';
import {
  PUBLIC_CACHE_REVISION_PARAM,
  PUBLIC_HTML_CACHE_CONTROL,
  PUBLIC_HTML_DELIVERY_CACHE_CONTROL,
  PUBLIC_THUMBNAIL_RENDER_PARAM,
  publicContentRequestUrl,
} from '../src/shared/public-runtime';
import { episodeArtRoute } from './episode-art';
import { routeEpisodeThumbnail } from './episode-thumbnails';
import { resolveCategoryAlias } from './episodes';
import { feedResponse, feedRoute } from './feed-response';
import { HttpError, json, readJson, redirect, requireScope } from './http';
import { maybeServePublicHtml } from './public-html';

export const thumbnailRoute = /^\/media\/episode-thumbnails\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)\.webp$/;
const publicPage = /^\/(?:about|episodes(?:\/[^/]+){0,2})?$/;
const legacyEpisodePath = /^\/episodes\/[^/]+$/;

export const PUBLIC_CACHE_TAG_HTML = 'public-html';
export const PUBLIC_CACHE_TAG_FEED = 'public-feed';
export const PUBLIC_CACHE_TAG_THUMB = 'public-thumb';
export const PUBLIC_CACHE_PURGE_BATCH_SIZE = 20;

const cachePurgeBodySchema = z
  .strictObject({
    scope: z.enum(['pending', 'public']).default('pending'),
    episodeIds: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  })
  .refine((value) => value.scope === 'public' || !value.episodeIds?.length, {
    message: '仅在 scope 为 public 时允许指定 episodeIds',
    path: ['episodeIds'],
  });

export const cachePurgeRequestSchema = cachePurgeBodySchema;

export function episodeThumbnailTag(episodeId: string): string {
  if (/^[A-Za-z0-9_-]{1,64}$/.test(episodeId)) return `ep-a-${episodeId}`;
  return `ep-h-${createHash('sha256').update(episodeId).digest('hex').slice(0, 32)}`;
}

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
    if (key === PUBLIC_CACHE_REVISION_PARAM || key === PUBLIC_THUMBNAIL_RENDER_PARAM) continue;
    return false;
  }
  return true;
}

export type PublicCacheInvalidationPlan = {
  tags: string[];
  productionId?: string;
};

function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function publicCacheInvalidationPlan(
  request: Request,
  response: Response,
): PublicCacheInvalidationPlan | null {
  if (!response.ok || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return null;
  const pathname = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
  const baseMatch = /^\/(?:admin\/api|api\/agent)(\/.*)$/.exec(pathname);
  if (!baseMatch) return null;
  const sub = baseMatch[1];
  const episodeMatch = /^\/episodes(?:\/([^/]+))?$/.exec(sub);
  if (episodeMatch) {
    const tags = [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED];
    if (episodeMatch[1] && (request.method === 'PUT' || request.method === 'DELETE'))
      tags.push(episodeThumbnailTag(safeDecodeSegment(episodeMatch[1])));
    return { tags };
  }
  const pubMatch = /^\/productions\/([^/]+)\/publications(?:\/(?:site|wechat|xiaoyuzhou))?$/.exec(sub);
  if (pubMatch) {
    return {
      tags: [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED],
      productionId: safeDecodeSegment(pubMatch[1]),
    };
  }
  if (/^\/categories(?:\/[^/]+)?$/.test(sub) || sub === '/seo' || sub === '/appearance') {
    return { tags: [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED] };
  }
  return null;
}

export function invalidatesPublicContent(request: Request, response: Response): boolean {
  return publicCacheInvalidationPlan(request, response) !== null;
}

type PendingPurgeRow = { tag: string; generation: string };

export type PurgePublicCacheResult = {
  ok: boolean;
  purgedCount: number;
  remainingCount: number;
};

async function upsertPendingPurges(db: D1Database, tags: string[]): Promise<void> {
  if (!tags.length) return;
  const now = new Date().toISOString();
  const statements = tags.map((tag) =>
    db
      .prepare(
        'INSERT INTO public_cache_pending_purges (tag, generation, failed_at) VALUES (?, ?, ?) ON CONFLICT(tag) DO UPDATE SET generation = excluded.generation, failed_at = excluded.failed_at',
      )
      .bind(tag, crypto.randomUUID(), now),
  );
  for (let start = 0; start < statements.length; start += 50)
    await db.batch(statements.slice(start, start + 50));
}

async function ackPendingPurges(db: D1Database, rows: PendingPurgeRow[]): Promise<void> {
  if (!rows.length) return;
  const statements = rows.map((row) =>
    db
      .prepare('DELETE FROM public_cache_pending_purges WHERE tag = ? AND generation = ?')
      .bind(row.tag, row.generation),
  );
  for (let start = 0; start < statements.length; start += 50)
    await db.batch(statements.slice(start, start + 50));
}

async function countPendingPurges(db: D1Database): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM public_cache_pending_purges')
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}

export async function purgePublicCache(
  env: Pick<Env, 'DB'>,
  ctx: Pick<ExecutionContext, 'exports'>,
  newTags: string[],
  options: { backlogLimit?: number; failOnBacklogError?: boolean } = {},
): Promise<PurgePublicCacheResult> {
  const uniqueNew = [...new Set(newTags.filter(Boolean))];
  const backlogLimit = options.backlogLimit ?? PUBLIC_CACHE_PURGE_BATCH_SIZE;
  let purgedCount = 0;
  let currentOk = true;

  if (uniqueNew.length) {
    const placeholders = uniqueNew.map(() => '?').join(', ');
    const preRows = await env.DB.prepare(
      `SELECT tag, generation FROM public_cache_pending_purges WHERE tag IN (${placeholders})`,
    )
      .bind(...uniqueNew)
      .all<PendingPurgeRow>();
    const preByTag = new Map((preRows.results ?? []).map((row) => [row.tag, row]));
    for (let start = 0; start < uniqueNew.length; start += PUBLIC_CACHE_PURGE_BATCH_SIZE) {
      const batch = uniqueNew.slice(start, start + PUBLIC_CACHE_PURGE_BATCH_SIZE);
      try {
        await ctx.exports.PublicContent.invalidate(batch);
        purgedCount += batch.length;
        const acked = batch.map((tag) => preByTag.get(tag)).filter((r): r is PendingPurgeRow => Boolean(r));
        await ackPendingPurges(env.DB, acked);
      } catch (error) {
        currentOk = false;
        console.error(
          JSON.stringify({ event: 'public_cache_purge_failed', tags: batch, message: String(error) }),
        );
        await upsertPendingPurges(env.DB, batch);
      }
    }
  }

  let backlogOk = true;
  if ((currentOk || !uniqueNew.length) && backlogLimit > 0) {
    const pendingRes = await env.DB.prepare(
      'SELECT tag, generation FROM public_cache_pending_purges ORDER BY failed_at ASC LIMIT ?',
    )
      .bind(backlogLimit)
      .all<PendingPurgeRow>();
    const attempted = new Set(uniqueNew);
    const backlog = (pendingRes.results ?? []).filter((row) => !attempted.has(row.tag));
    for (let start = 0; start < backlog.length; start += PUBLIC_CACHE_PURGE_BATCH_SIZE) {
      const batch = backlog.slice(start, start + PUBLIC_CACHE_PURGE_BATCH_SIZE);
      const batchTags = batch.map((row) => row.tag);
      try {
        await ctx.exports.PublicContent.invalidate(batchTags);
        purgedCount += batchTags.length;
        await ackPendingPurges(env.DB, batch);
      } catch (error) {
        backlogOk = false;
        console.error(
          JSON.stringify({
            event: 'public_cache_purge_failed',
            backlog: true,
            tags: batchTags,
            message: String(error),
          }),
        );
        await upsertPendingPurges(env.DB, batchTags);
      }
    }
  }

  const remainingCount = await countPendingPurges(env.DB);
  return {
    ok: currentOk && (options.failOnBacklogError ? backlogOk : true),
    purgedCount,
    remainingCount,
  };
}

export async function routeCachePurge(
  request: Request,
  env: Env,
  actor: Actor,
  ctx?: ExecutionContext,
): Promise<Response> {
  if (request.method !== 'POST') throw new HttpError(405, '缓存清理只支持 POST');
  requireScope(actor, 'publications:write');
  const rawBody = await request.text();
  const input = rawBody.trim()
    ? await readJson(
        new Request(request.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: rawBody,
        }),
        cachePurgeBodySchema,
      )
    : cachePurgeBodySchema.parse({});
  const tags =
    input.scope === 'public'
      ? [
          PUBLIC_CACHE_TAG_HTML,
          PUBLIC_CACHE_TAG_FEED,
          ...(input.episodeIds ?? []).map((id) => episodeThumbnailTag(id)),
        ]
      : [];
  if (!ctx || env.ENVIRONMENT === 'local') {
    const remainingCount = await countPendingPurges(env.DB);
    return json({ ok: true, purgedCount: 0, remainingCount });
  }
  const result = await purgePublicCache(env, ctx, tags, {
    backlogLimit: 100,
    failOnBacklogError: input.scope === 'pending',
  });
  if (!result.ok) {
    return json(
      {
        error: '公开缓存清理暂时失败，待清理记录已保留，请稍后重试',
        purgedCount: result.purgedCount,
        remainingCount: result.remainingCount,
      },
      503,
    );
  }
  return json({ ok: true, purgedCount: result.purgedCount, remainingCount: result.remainingCount });
}

export async function publicContentResponse(request: Request, env: Env): Promise<Response> {
  if (!['GET', 'HEAD'].includes(request.method)) return json({ error: '页面不存在' }, 404);
  const url = publicContentRequestUrl(request);
  const pathname = url.pathname;
  // Construct canonical inner request without conditional headers so Workers Cache revalidation always stores a fresh 200.
  const canonicalRequest = new Request(url, { method: request.method });
  // The legacy slug answers with a 301, so it never enters the cache but must still resolve here.
  if (!cacheablePublicRequest(canonicalRequest) && !legacyEpisodePath.test(pathname))
    return json({ error: '页面不存在' }, 404);
  try {
    const thumbnail = thumbnailRoute.exec(pathname);
    let cacheTag: string;
    let response: Response | null;
    if (feedRoute.test(pathname)) {
      cacheTag = PUBLIC_CACHE_TAG_FEED;
      response = await feedResponse(canonicalRequest, env);
    } else if (thumbnail) {
      let decodedId: string;
      try {
        decodedId = decodeURIComponent(thumbnail[1]);
      } catch {
        throw new HttpError(400, '节目编号无效');
      }
      cacheTag = `${PUBLIC_CACHE_TAG_THUMB},${episodeThumbnailTag(decodedId)}`;
      response = await routeEpisodeThumbnail(
        canonicalRequest,
        env,
        thumbnail[1],
        thumbnail[2],
        thumbnail[3],
        thumbnail[4],
      );
    } else {
      cacheTag = PUBLIC_CACHE_TAG_HTML;
      response = await maybeServePublicHtml(canonicalRequest, env);
    }
    if (!response) return json({ error: '页面不存在' }, 404);
    if (response.status !== 200 && response.status !== 304) {
      response.headers.set('Cache-Control', 'no-store');
    } else if (response.status === 200) {
      if (response.headers.get('Content-Type')?.startsWith('text/html'))
        response.headers.set('Cache-Control', PUBLIC_HTML_CACHE_CONTROL);
      response.headers.set('Cache-Tag', cacheTag);
    }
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
  headers.set('Cache-Control', PUBLIC_HTML_DELIVERY_CACHE_CONTROL);
  for (const name of ['Content-Length', 'Content-Encoding', 'ETag', 'Age', 'Cache-Tag']) headers.delete(name);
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
