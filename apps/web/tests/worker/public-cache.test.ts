import { beforeEach, describe, expect, it, vi } from 'bun:test';
import {
  PUBLIC_FEED_CACHE_CONTROL,
  PUBLIC_HTML_CACHE_CONTROL,
  PUBLIC_HTML_DELIVERY_CACHE_CONTROL,
} from '../../src/shared/public-runtime';
import { HttpError } from '../../worker/http';
import {
  CSP_NONCE_PLACEHOLDER,
  cacheablePublicRequest,
  episodeThumbnailTag,
  freshPublicHtml,
  invalidatesPublicContent,
  maybeRedirectCatalogueCategoryRequest,
  maybeRedirectCategoryFeedRequest,
  PUBLIC_CACHE_TAG_FEED,
  PUBLIC_CACHE_TAG_HTML,
  PUBLIC_CACHE_TAG_THUMB,
  publicCacheInvalidationPlan,
  publicContentResponse,
  purgePublicCache,
  routeCachePurge,
} from '../../worker/public-cache';
import { preparePublicShellHead, publicCriticalCssForTests } from '../../worker/public-html';

const mocks = vi.hoisted(() => ({
  html: vi.fn(),
  thumbnail: vi.fn(),
  feed: vi.fn(),
  resolveAlias: vi.fn(async (_db: D1Database, id: string) => id),
}));
vi.mock('../../worker/feed-response', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../worker/feed-response')>()),
  feedResponse: mocks.feed,
}));
vi.mock('../../worker/public-html', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../worker/public-html')>()),
  maybeServePublicHtml: mocks.html,
}));
vi.mock('../../worker/episode-thumbnails', () => ({ routeEpisodeThumbnail: mocks.thumbnail }));
vi.mock('../../worker/episodes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../worker/episodes')>()),
  resolveCategoryAlias: (...a: Parameters<typeof mocks.resolveAlias>) => mocks.resolveAlias(...a),
}));

const env = {} as Env;
const req = (path: string, method = 'GET', headers?: HeadersInit) =>
  new Request(`https://his.fm${path}`, { method, headers });

function makePendingDb(initial: { tag: string; generation: string; failed_at: string }[] = []) {
  const rows = new Map(initial.map((r) => [r.tag, { ...r }]));
  const db = {
    rows,
    prepare(sql: string) {
      const execute = async (args: unknown[]) => {
        if (sql.startsWith('INSERT INTO public_cache_pending_purges')) {
          const [tag, generation, failed_at] = args as [string, string, string];
          rows.set(tag, { tag, generation, failed_at });
          return { success: true };
        }
        if (sql.startsWith('DELETE FROM public_cache_pending_purges')) {
          const [tag, generation] = args as [string, string];
          const cur = rows.get(tag);
          if (cur && cur.generation === generation) rows.delete(tag);
          return { success: true };
        }
        if (sql.includes('COUNT(*)')) {
          return { count: rows.size };
        }
        if (sql.startsWith('SELECT tag, generation FROM public_cache_pending_purges')) {
          const limit = Number(args[0] ?? 100);
          const list = [...rows.values()]
            .sort((a, b) => a.failed_at.localeCompare(b.failed_at))
            .slice(0, limit);
          return { success: true, results: list };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      };
      return {
        bind: (...args: unknown[]) => ({
          run: () => execute(args),
          all: () => execute(args),
          first: () => execute(args),
        }),
        all: () => execute([]),
        first: () => execute([]),
      };
    },
    async batch(stmts: { run: () => Promise<unknown> }[]) {
      return Promise.all(stmts.map((s) => s.run()));
    },
  };
  return db as unknown as D1Database & {
    rows: Map<string, { tag: string; generation: string; failed_at: string }>;
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.resolveAlias.mockImplementation(async (_db, id) => id);
});

describe('public cache, tags, redirects, CSP nonces and recovery', () => {
  it('admits only canonical public requests and builds targeted invalidation plans', async () => {
    for (const p of [
      '/',
      '/about',
      '/feed.xml',
      '/feeds/learning.xml',
      '/episodes',
      '/episodes/learning/one',
      '/?theme=stillwood',
      '/episodes?category=learning&page=2',
      '/media/episode-thumbnails/one/3/stillwood/480.webp',
      '/?_hisfm_r=r',
    ]) {
      expect(cacheablePublicRequest(req(p)), p).toBe(true);
      expect(cacheablePublicRequest(req(p, 'HEAD')), p).toBe(true);
    }
    for (const p of [
      '/episodes/legacy',
      '/admin',
      '/login',
      '/api/episodes',
      '/feed.xml?x=1',
      '/media/episode-thumbnails/one/3/stillwood/480.webp?x=1',
      '/media/episode-thumbnails/one/3/stillwood/480.webp?_hisfm_t=1',
      '/?theme=missing',
      '/?theme=a&theme=b',
      '/?utm=1',
      '/episodes?category=',
    ])
      expect(cacheablePublicRequest(req(p)), p).toBe(false);
    expect(cacheablePublicRequest(req('/', 'POST'))).toBe(false);
    expect(cacheablePublicRequest(new Request('https://www.his.fm/'))).toBe(false);

    // Narrow invalidation rules
    const ok = new Response(null, { status: 200 });
    expect(await publicCacheInvalidationPlan(req('/admin/api/seo', 'PUT'), ok)).toEqual({
      tags: [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED],
    });
    expect(await publicCacheInvalidationPlan(req('/admin/api/appearance/', 'PUT'), ok)).toEqual({
      tags: [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED],
    });
    expect(await publicCacheInvalidationPlan(req('/admin/api/episodes', 'POST'), ok)).toEqual({
      tags: [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED],
    });
    expect(await publicCacheInvalidationPlan(req('/api/agent/episodes/ep-1/', 'DELETE'), ok)).toEqual({
      tags: [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED, await episodeThumbnailTag('ep-1')],
    });
    expect(await publicCacheInvalidationPlan(req('/api/agent/episodes/ep-1', 'PUT'), ok)).toEqual({
      tags: [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED, await episodeThumbnailTag('ep-1')],
    });
    expect(await publicCacheInvalidationPlan(req('/api/agent/episodes/ep-1', 'PATCH'), ok)).toEqual({
      tags: [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED],
    });
    expect(
      await publicCacheInvalidationPlan(req('/api/agent/productions/prod-1/publications', 'POST'), ok),
    ).toEqual({
      tags: [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED],
      productionId: 'prod-1',
    });
    expect(
      await publicCacheInvalidationPlan(
        req('/api/agent/productions/prod-1/publications/site/', 'DELETE'),
        ok,
      ),
    ).toEqual({
      tags: [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED],
      productionId: 'prod-1',
    });
    expect(await publicCacheInvalidationPlan(req('/admin/api/categories/life', 'PUT'), ok)).toEqual({
      tags: [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED],
    });

    // Draft production edits, assets, actions, prompt slots, storage, bumpers, tokens must NOT purge
    for (const [path, method] of [
      ['/admin/api/productions', 'POST'],
      ['/admin/api/productions/p1', 'PUT'],
      ['/admin/api/productions/p1', 'DELETE'],
      ['/admin/api/productions/p1/actions', 'POST'],
      ['/admin/api/productions/p1/assets/cover', 'PUT'],
      ['/admin/api/productions/p1/assets/audio', 'PUT'],
      ['/admin/api/productions/p1/assets/audio/bind', 'POST'],
      ['/api/agent/categories/life/prompt-slots', 'PUT'],
      ['/api/agent/categories/life/prompt-slots/editor', 'PATCH'],
      ['/api/agent/channel/prompt-slots', 'PUT'],
      ['/admin/api/storage', 'POST'],
      ['/admin/api/bumpers', 'POST'],
      ['/admin/api/agent-tokens', 'POST'],
      ['/admin/api/cache/purge', 'POST'],
    ]) {
      expect(await publicCacheInvalidationPlan(req(path, method), ok), `${method} ${path}`).toBeNull();
    }
    expect(invalidatesPublicContent(req('/admin/api/seo', 'PUT'), ok)).toBe(true);
    expect(invalidatesPublicContent(req('/admin/api/productions/p1', 'PUT'), ok)).toBe(false);
    expect(invalidatesPublicContent(req('/admin/api/seo', 'GET'), ok)).toBe(false);
    expect(invalidatesPublicContent(req('/admin/api/seo', 'PUT'), new Response(null, { status: 409 }))).toBe(
      false,
    );

    // Collision-free thumbnail tags
    expect(await episodeThumbnailTag('one')).toBe('ep-a-one');
    expect(await episodeThumbnailTag('a/b')).toMatch(/^ep-h-[0-9a-f]{32}$/);
    expect(await episodeThumbnailTag('a/b')).not.toBe(await episodeThumbnailTag('a_b'));
    expect(await episodeThumbnailTag('x'.repeat(120))).not.toBe(
      await episodeThumbnailTag(`${'x'.repeat(119)}y`),
    );
  });

  it('strips internal revision params and conditional headers, emits Cache-Tag, and preserves 304 Cache-Control', async () => {
    expect((await publicContentResponse(req('/admin'), env)).status).toBe(404);
    expect((await publicContentResponse(req('/', 'POST'), env)).status).toBe(404);

    // HTML with _hisfm_r and conditional headers
    mocks.html.mockImplementationOnce(async (innerReq: Request) => {
      expect(innerReq.url).toBe('https://his.fm/');
      expect(innerReq.headers.get('If-None-Match')).toBeNull();
      return new Response('ok', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    });
    const htmlRes = await publicContentResponse(
      req('/?_hisfm_r=rev-123', 'GET', { 'If-None-Match': '"old"', Cookie: 'x=1' }),
      env,
    );
    expect(htmlRes.headers.get('Cache-Control')).toBe(PUBLIC_HTML_CACHE_CONTROL);
    expect(htmlRes.headers.get('Cache-Tag')).toBe(PUBLIC_CACHE_TAG_HTML);

    // RSS feed with _hisfm_r succeeds (does NOT 404) and strips If-None-Match
    mocks.feed.mockImplementationOnce(async (innerReq: Request) => {
      expect(innerReq.url).toBe('https://his.fm/feed.xml');
      expect(innerReq.headers.get('If-None-Match')).toBeNull();
      return new Response('<rss/>', {
        headers: { 'Cache-Control': PUBLIC_FEED_CACHE_CONTROL, ETag: '"e1"' },
      });
    });
    const feedRes = await publicContentResponse(
      req('/feed.xml?_hisfm_r=rev-123', 'GET', { 'If-None-Match': '"e1"' }),
      env,
    );
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get('Cache-Tag')).toBe(PUBLIC_CACHE_TAG_FEED);

    // 304 response inside PublicContent preserves Cache-Control instead of no-store
    mocks.feed.mockResolvedValueOnce(
      new Response(null, { status: 304, headers: { 'Cache-Control': PUBLIC_FEED_CACHE_CONTROL } }),
    );
    const notMod = await publicContentResponse(req('/feeds/learning.xml?_hisfm_r=rev-123'), env);
    expect(notMod.status).toBe(304);
    expect(notMod.headers.get('Cache-Control')).toBe(PUBLIC_FEED_CACHE_CONTROL);

    // Thumbnail with _hisfm_t succeeds and emits both public-thumb and decoded episode tag
    mocks.thumbnail.mockImplementationOnce(async (innerReq: Request) => {
      expect(innerReq.url).toBe('https://his.fm/media/episode-thumbnails/ep%2F1/3/stillwood/480.webp');
      return new Response('webp', { headers: { 'Content-Type': 'image/webp' } });
    });
    const thumbRes = await publicContentResponse(
      req('/media/episode-thumbnails/ep%2F1/3/stillwood/480.webp?_hisfm_t=1'),
      env,
    );
    expect(thumbRes.status).toBe(200);
    expect(thumbRes.headers.get('Cache-Tag')).toBe(
      `${PUBLIC_CACHE_TAG_THUMB},${await episodeThumbnailTag('ep/1')}`,
    );

    // Invalid percent-encoding on thumbnail episode ID returns 400
    expect(
      (await publicContentResponse(req('/media/episode-thumbnails/%E0%A4%A/3/stillwood/480.webp'), env))
        .status,
    ).toBe(400);

    // 404 keeps no-store and no Cache-Tag
    mocks.html.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const notFound = await publicContentResponse(req('/episodes/missing'), env);
    expect(notFound.headers.get('Cache-Control')).toBe('no-store');
    expect(notFound.headers.has('Cache-Tag')).toBe(false);

    mocks.html.mockResolvedValueOnce(null);
    expect((await publicContentResponse(req('/'), env)).status).toBe(404);
    mocks.html.mockRejectedValueOnce(new HttpError(503, 'down'));
    expect((await publicContentResponse(req('/'), env)).status).toBe(503);
    mocks.thumbnail.mockRejectedValueOnce(new HttpError(400, 'bad'));
    expect(
      (await publicContentResponse(req('/media/episode-thumbnails/one/3/stillwood/999.webp'), env)).status,
    ).toBe(400);
    mocks.html.mockRejectedValueOnce(new Error('boom'));
    await expect(publicContentResponse(req('/'), env)).rejects.toThrow('boom');
  });

  it('rotates fresh CSP nonces per read and sets private, no-cache on delivered HTML', async () => {
    const html = `<script nonce="${CSP_NONCE_PLACEHOLDER}">a()</script>`;
    const cached = new Response(html, { headers: { 'Content-Type': 'text/html', ETag: 'x', Age: '5' } });
    const r1 = await freshPublicHtml(cached.clone());
    const r2 = await freshPublicHtml(cached.clone());
    const n1 = /'nonce-([^']+)'/.exec(r1.headers.get('Content-Security-Policy') ?? '')?.[1];
    const n2 = /'nonce-([^']+)'/.exec(r2.headers.get('Content-Security-Policy') ?? '')?.[1];
    expect(n1).toBeTruthy();
    expect(n1).not.toBe(n2);
    expect(await r1.text()).toBe(`<script nonce="${n1}">a()</script>`);
    expect(r1.headers.get('Cache-Control')).toBe(PUBLIC_HTML_DELIVERY_CACHE_CONTROL);
    expect(r1.headers.has('ETag')).toBe(false);
    expect(r1.headers.get('Content-Security-Policy')).not.toContain('track-collect.nocoo.cloud');
    const withTraks = await freshPublicHtml(new Response('track-collect.nocoo.cloud'));
    expect(withTraks.headers.get('Content-Security-Policy')).toContain('https://track-collect.nocoo.cloud');
  });

  it('prioritizes current write tags, generation-fences concurrent failures, and enforces strict /cache/purge', async () => {
    const db = makePendingDb([
      { tag: 'ep-a-stale-1', generation: 'gen-old', failed_at: '2026-12-26T00:00:00.000Z' },
    ]);
    const invalidate = vi.fn().mockImplementation(async (tags: string[]) => {
      if (tags.includes('ep-a-stale-1')) {
        // Simulate concurrent newer failure writing a new generation while purge runs
        db.rows.set('ep-a-stale-1', {
          tag: 'ep-a-stale-1',
          generation: 'gen-newer',
          failed_at: '2026-12-27T01:00:00.000Z',
        });
      }
    });
    const ctx = { exports: { PublicContent: { invalidate } } } as unknown as ExecutionContext;
    const prodEnv = { ENVIRONMENT: 'production', DB: db } as unknown as Env;

    const r1 = await purgePublicCache(prodEnv, ctx, ['public-html', 'public-feed']);
    expect(r1).toEqual({ ok: true, purgedCount: 3, remainingCount: 1 });
    expect(invalidate).toHaveBeenNthCalledWith(1, ['public-html', 'public-feed']);
    expect(invalidate).toHaveBeenNthCalledWith(2, ['ep-a-stale-1']);
    // Generation fence kept the newer failure intact
    expect(db.rows.get('ep-a-stale-1')?.generation).toBe('gen-newer');

    // Empty pending queue via /cache/purge does zero invalidate calls
    db.rows.clear();
    invalidate.mockClear();
    const actor = { kind: 'agent' as const, name: 'Bot', scopes: ['publications:write' as const] };
    const emptyRes = await routeCachePurge(
      new Request('https://his.fm/api/agent/cache/purge', { method: 'POST' }),
      prodEnv,
      actor,
      ctx,
    );
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ ok: true, purgedCount: 0, remainingCount: 0 });
    expect(invalidate).not.toHaveBeenCalled();

    // Public scope purges HTML, RSS, and server-derived episode thumbnail tags
    const pubRes = await routeCachePurge(
      new Request('https://his.fm/api/agent/cache/purge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'public', episodeIds: ['ep-1'] }),
      }),
      prodEnv,
      actor,
      ctx,
    );
    expect(pubRes.status).toBe(200);
    expect(invalidate).toHaveBeenCalledWith(['public-html', 'public-feed', 'ep-a-ep-1']);
    expect(await pubRes.json()).toEqual({ ok: true, purgedCount: 3, remainingCount: 0 });

    // Failure returns 503 with aggregate counts only (never leaks tags/episode IDs) and persists to pending table
    invalidate.mockRejectedValueOnce(new Error('cf down'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failRes = await routeCachePurge(
        new Request('https://his.fm/api/agent/cache/purge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope: 'public', episodeIds: ['secret-ep'] }),
        }),
        prodEnv,
        actor,
        ctx,
      );
      expect(failRes.status).toBe(503);
      const bodyText = await failRes.text();
      expect(bodyText).not.toContain('secret-ep');
      expect(JSON.parse(bodyText)).toMatchObject({ purgedCount: 0, remainingCount: 3 });
    } finally {
      errSpy.mockRestore();
    }

    // Strict input & scope rejections
    await expect(
      routeCachePurge(
        new Request('https://his.fm/api/agent/cache/purge', { method: 'GET' }),
        prodEnv,
        actor,
        ctx,
      ),
    ).rejects.toMatchObject({ status: 405 });
    await expect(
      routeCachePurge(
        new Request('https://his.fm/api/agent/cache/purge', { method: 'POST' }),
        prodEnv,
        { kind: 'agent', name: 'Bot', scopes: ['episodes:write'] },
        ctx,
      ),
    ).rejects.toMatchObject({ status: 403 });
    for (const badBody of [
      { scope: 'pending', episodeIds: ['ep-1'] },
      { scope: 'everything' },
      { tags: ['public-html'] },
      { scope: 'public', episodeIds: Array.from({ length: 21 }, (_, i) => `e-${i}`) },
    ]) {
      await expect(
        routeCachePurge(
          new Request('https://his.fm/api/agent/cache/purge', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(badBody),
          }),
          prodEnv,
          actor,
          ctx,
        ),
      ).rejects.toMatchObject({ status: 400 });
    }
  });

  it('redirects aliased catalogue categories and category feeds before cache lookup', async () => {
    mocks.resolveAlias.mockResolvedValueOnce('look-outside');
    const cat = await maybeRedirectCatalogueCategoryRequest(
      req('/episodes?category=life&page=2'),
      {} as D1Database,
    );
    expect(cat?.status).toBe(301);
    expect(cat?.headers.get('Location')).toBe('/episodes?category=look-outside&page=2');
    expect(await maybeRedirectCatalogueCategoryRequest(req('/about'), {} as D1Database)).toBeNull();
    expect(
      await maybeRedirectCatalogueCategoryRequest(req('/episodes?category=all'), {} as D1Database),
    ).toBeNull();
    expect(
      await maybeRedirectCatalogueCategoryRequest(req('/episodes?category=life'), {} as D1Database),
    ).toBeNull();

    mocks.resolveAlias.mockResolvedValueOnce('look-outside');
    const feed = await maybeRedirectCategoryFeedRequest(req('/feeds/life.xml'), {} as D1Database);
    expect(feed?.status).toBe(301);
    expect(feed?.headers.get('Location')).toBe('/feeds/look-outside.xml');
    expect(await maybeRedirectCategoryFeedRequest(req('/feed.xml'), {} as D1Database)).toBeNull();
    expect(await maybeRedirectCategoryFeedRequest(req('/feeds/life.xml'), {} as D1Database)).toBeNull();
  });

  it('inlines critical CSS before the blocking stylesheet without preload promotion', () => {
    const html = preparePublicShellHead(
      '<html><head><meta charset="UTF-8" /><link rel="stylesheet" href="/assets/index.css"></head></html>',
    );
    expect(html.indexOf('<style id="public-critical">')).toBeLessThan(html.indexOf('<link rel="stylesheet"'));
    expect(html).toContain(publicCriticalCssForTests());
    expect(preparePublicShellHead('<html><head></head></html>')).toContain('<style id="public-critical">');
    expect(preparePublicShellHead('<body>plain</body>')).toContain('<style id="public-critical">');
  });
});
