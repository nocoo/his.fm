import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PUBLIC_FEED_CACHE_CONTROL, PUBLIC_RSS_ROBOTS } from '../../src/shared/public-cache-policy';
import { getCategory } from '../../worker/categories';
import { buildCategoryRssFeed, buildRssFeed } from '../../worker/feed';
import { conditionalFeedResponse, feedResponse, feedRoute } from '../../worker/feed-response';

vi.mock('../../worker/categories', () => ({ getCategory: vi.fn() }));
vi.mock('../../worker/feed', () => ({ buildCategoryRssFeed: vi.fn(), buildRssFeed: vi.fn() }));
vi.mock('../../worker/episodes', async (orig) => ({
  ...(await orig<typeof import('../../worker/episodes')>()),
  resolveCategoryAlias: vi.fn(async (_db: D1Database, id: string) => id),
}));

const env = { DB: {}, MEDIA: {}, MEDIA_BASE_URL: 'https://f.no.mt' } as Env;
const req = (path = '/feed.xml', init?: RequestInit) => new Request(`https://his.fm${path}`, init);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(buildRssFeed).mockResolvedValue('<rss>channel</rss>');
  vi.mocked(buildCategoryRssFeed).mockResolvedValue('<rss>category</rss>');
  vi.mocked(getCategory).mockResolvedValue({ id: 'learning', name: '每日手冲' } as Awaited<
    ReturnType<typeof getCategory>
  >);
});

describe('feed HTTP responses', () => {
  it('routes exact feed paths, sets XML/cache/ETag headers, handles HEAD/405 and category errors', async () => {
    for (const p of ['/feed.xml', '/feeds/learning.xml']) expect(feedRoute.test(p)).toBe(true);
    for (const p of ['/feed.xml/other', '/feeds/.xml', '/feeds/UPPER.xml', '/feeds/a/b.xml'])
      expect(feedRoute.test(p)).toBe(false);

    const res = await feedResponse(req(), env);
    expect(await res.text()).toBe('<rss>channel</rss>');
    expect(res.headers.get('Content-Type')).toBe('application/rss+xml; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe(PUBLIC_FEED_CACHE_CONTROL);
    expect(res.headers.get('X-Robots-Tag')).toBe(PUBLIC_RSS_ROBOTS);
    const etag = res.headers.get('ETag');
    expect(etag).toMatch(/^"[a-f0-9]{64}"$/);

    const head = await feedResponse(req('/feed.xml', { method: 'HEAD' }), env);
    expect(await head.text()).toBe('');
    expect(head.headers.get('ETag')).toBe(etag);

    vi.mocked(buildRssFeed).mockResolvedValue('<rss>changed</rss>');
    expect(
      (await feedResponse(req(), { ...env, MEDIA_BASE_URL: undefined } as unknown as Env)).headers.get(
        'ETag',
      ),
    ).not.toBe(etag);
    expect(buildRssFeed).toHaveBeenLastCalledWith(env.DB, 'https://his.fm', 'https://f.no.mt', env.MEDIA);

    expect(await (await feedResponse(req('/feeds/learning.xml'), env)).text()).toBe('<rss>category</rss>');
    expect(buildCategoryRssFeed).toHaveBeenCalledWith(
      env.DB,
      'https://his.fm',
      'https://f.no.mt',
      'learning',
      '每日手冲',
      env.MEDIA,
    );
    vi.mocked(getCategory).mockRejectedValue(new Error('missing'));
    await expect(feedResponse(req('/feeds/missing.xml'), env)).rejects.toThrow('missing');
    await expect(feedResponse(req('/feed.xml', { method: 'POST' }), env)).rejects.toMatchObject({
      status: 405,
    });
  });

  it('honors If-None-Match 304 validators and leaves missing/failed responses intact', async () => {
    for (const etag of ['"same"', 'W/"same"', '"other", W/"same"', '*']) {
      const r = conditionalFeedResponse(
        req('/feed.xml', { headers: { 'If-None-Match': etag } }),
        new Response('body', { headers: { ETag: '"same"', 'Content-Length': '4' } }),
      );
      expect(r.status).toBe(304);
      expect(r.headers.has('Content-Length')).toBe(false);
    }
    for (const orig of [
      new Response('body'),
      new Response('body', { status: 503, headers: { ETag: '"same"' } }),
      new Response('body', { headers: { ETag: '"different"' } }),
    ]) {
      const r = conditionalFeedResponse(req('/feed.xml', { headers: { 'If-None-Match': '"same"' } }), orig);
      expect(r.status).not.toBe(304);
      expect(await r.text()).toBe('body');
    }
    expect(conditionalFeedResponse(req('/feed.xml', { method: 'HEAD' }), new Response(null)).status).toBe(
      200,
    );
    expect(
      conditionalFeedResponse(
        req('/feed.xml', { headers: { 'If-None-Match': '*' } }),
        new Response(null, { headers: { ETag: '"same"' } }),
      ).status,
    ).toBe(304);
  });
});
