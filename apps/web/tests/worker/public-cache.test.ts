import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PUBLIC_HTML_CACHE_CONTROL } from '../../src/shared/public-cache-policy';
import { HttpError } from '../../worker/http';
import {
  CSP_NONCE_PLACEHOLDER,
  cacheablePublicRequest,
  freshPublicHtml,
  invalidatesPublicContent,
  maybeRedirectCatalogueCategoryRequest,
  maybeRedirectCategoryFeedRequest,
  publicContentResponse,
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
const req = (path: string, method = 'GET') => new Request(`https://his.fm${path}`, { method });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.resolveAlias.mockImplementation(async (_db, id) => id);
});

describe('public cache, redirects, CSP nonces and critical shell head', () => {
  it('admits only canonical public requests and invalidates on public-content mutations', () => {
    for (const p of [
      '/',
      '/about',
      '/feed.xml',
      '/feeds/learning.xml',
      '/episodes',
      '/episodes/learning/one',
      '/?theme=stillwood',
      '/episodes?category=learning&page=2',
      '/media/episode-thumbnails/one/3/stillwood/320.webp',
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
      '/?theme=missing',
      '/?theme=a&theme=b',
      '/?utm=1',
      '/episodes?category=',
    ])
      expect(cacheablePublicRequest(req(p)), p).toBe(false);
    expect(cacheablePublicRequest(req('/', 'POST'))).toBe(false);
    expect(cacheablePublicRequest(new Request('https://www.his.fm/'))).toBe(false);

    expect(invalidatesPublicContent(req('/admin/api/seo', 'PUT'), new Response())).toBe(true);
    expect(invalidatesPublicContent(req('/api/agent/episodes/1', 'DELETE'), new Response())).toBe(true);
    expect(invalidatesPublicContent(req('/admin/api/storage', 'POST'), new Response())).toBe(false);
    expect(invalidatesPublicContent(req('/admin/api/seo', 'GET'), new Response())).toBe(false);
    expect(invalidatesPublicContent(req('/admin/api/seo', 'PUT'), new Response(null, { status: 409 }))).toBe(
      false,
    );
  });

  it('routes HTML, thumbnails, feeds and error statuses safely inside publicContentResponse', async () => {
    expect((await publicContentResponse(req('/admin'), env)).status).toBe(404);
    mocks.html.mockResolvedValueOnce(
      new Response('ok', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    );
    expect((await publicContentResponse(req('/'), env)).headers.get('Cache-Control')).toBe(
      PUBLIC_HTML_CACHE_CONTROL,
    );
    mocks.html.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect((await publicContentResponse(req('/episodes/missing'), env)).headers.get('Cache-Control')).toBe(
      'no-store',
    );
    mocks.html.mockResolvedValueOnce(null);
    expect((await publicContentResponse(req('/'), env)).status).toBe(404);
    mocks.thumbnail.mockResolvedValueOnce(new Response('webp'));
    expect(
      (await publicContentResponse(req('/media/episode-thumbnails/one/3/stillwood/320.webp'), env)).status,
    ).toBe(200);
    mocks.feed.mockResolvedValueOnce(new Response('<rss/>'));
    expect(await (await publicContentResponse(req('/feed.xml'), env)).text()).toBe('<rss/>');
    mocks.html.mockRejectedValueOnce(new HttpError(503, 'down'));
    expect((await publicContentResponse(req('/'), env)).status).toBe(503);
    mocks.thumbnail.mockRejectedValueOnce(new HttpError(400, 'bad'));
    expect(
      (await publicContentResponse(req('/media/episode-thumbnails/one/3/stillwood/999.webp'), env)).status,
    ).toBe(400);
    mocks.html.mockRejectedValueOnce(new Error('boom'));
    await expect(publicContentResponse(req('/'), env)).rejects.toThrow('boom');
  });

  it('rotates fresh CSP nonces per read and allowlists Traks only when present', async () => {
    const html = `<script nonce="${CSP_NONCE_PLACEHOLDER}">a()</script>`;
    const cached = new Response(html, { headers: { 'Content-Type': 'text/html', ETag: 'x', Age: '5' } });
    const r1 = await freshPublicHtml(cached.clone());
    const r2 = await freshPublicHtml(cached.clone());
    const n1 = /'nonce-([^']+)'/.exec(r1.headers.get('Content-Security-Policy') ?? '')?.[1];
    const n2 = /'nonce-([^']+)'/.exec(r2.headers.get('Content-Security-Policy') ?? '')?.[1];
    expect(n1).toBeTruthy();
    expect(n1).not.toBe(n2);
    expect(await r1.text()).toBe(`<script nonce="${n1}">a()</script>`);
    expect(r1.headers.has('ETag')).toBe(false);
    expect(r1.headers.get('Content-Security-Policy')).not.toContain('track-collect.nocoo.cloud');
    const withTraks = await freshPublicHtml(new Response('track-collect.nocoo.cloud'));
    expect(withTraks.headers.get('Content-Security-Policy')).toContain('https://track-collect.nocoo.cloud');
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
