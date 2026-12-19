import { afterEach, describe, expect, it, vi } from 'bun:test';
import {
  adjacentEpisodesInColumn,
  appearanceHref,
  catalogueCategoryFromSearch,
  catalogueHref,
  catalogueSearchParamsForCategory,
  categoriesWithEpisodes,
  categoryLabel,
  dateLabel,
  durationLabel,
  episodeDisplayLabel,
  episodeRequestPath,
  filterEpisodes,
  getAppearance,
  getCategories,
  getEpisodeDetail,
  getEpisodes,
  relatedEpisodes,
} from '../src/public/model';
import {
  compareColumnEpisodes,
  compareEpisodesByPublished,
  compareTimestampDesc,
  projectPublicEpisode,
  projectPublicEpisodeSummary,
} from '../src/shared/episode';
import { episodeFixture } from './worker/production-fixture';

const rawEpisodes = [
  episodeFixture({
    id: '1',
    slug: 'after-work',
    episodeNumber: 1,
    title: '下班后的 AI',
    summary: '从工作回到生活',
    coverUrl: '/images/episode-01.webp',
    category: 'manager-notes',
    tags: ['开发者'],
    durationSeconds: 600,
    featured: true,
    publishedAt: '2026-09-25T08:00:00Z',
  }),
  episodeFixture({
    id: '2',
    slug: 'walking',
    episodeNumber: 2,
    title: '去散步',
    summary: '看看路边的树',
    coverUrl: '/images/episode-02.webp',
    category: 'life',
    tags: ['不带手机'],
    durationSeconds: 0,
    publishedAt: null,
  }),
];
const summaries = rawEpisodes.map(projectPublicEpisodeSummary);
const episodes = rawEpisodes.map((e) => projectPublicEpisode(e, 'https://his.fm.test'));

afterEach(() => vi.unstubAllGlobals());

describe('public model', () => {
  it('fetches appearance, categories, episodes and details while handling errors and preview hrefs', async () => {
    const req = vi.fn();
    vi.stubGlobal('fetch', req);
    const sig = new AbortController().signal;

    const cats = [
      { id: 'new-category', name: '新栏目', icon: 'mic' as const, color: 'blue' as const, seo: {} },
    ];
    req.mockResolvedValueOnce(Response.json({ categories: cats }));
    expect(await getCategories(sig)).toEqual(cats);
    expect(req).toHaveBeenLastCalledWith('/api/categories', { signal: sig });
    req.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(getCategories()).rejects.toThrow('栏目');

    req.mockResolvedValueOnce(Response.json({ appearance: { theme: 'stillwood' } }));
    expect(await getAppearance(sig)).toEqual({ theme: 'stillwood' });
    expect(req).toHaveBeenLastCalledWith('/api/appearance', { signal: sig, cache: 'no-store' });
    req.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(getAppearance()).rejects.toThrow('网站外观暂时没有加载出来');
    for (const b of [
      {},
      { appearance: { theme: 'missing' } },
      { appearance: { theme: 'grove', email: 'x' } },
    ]) {
      req.mockResolvedValueOnce(Response.json(b));
      await expect(getAppearance()).rejects.toThrow('网站外观设置无法识别');
    }
    req.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
    await expect(getAppearance(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });

    req.mockResolvedValueOnce(Response.json({ episodes: summaries }));
    expect(await getEpisodes(sig)).toEqual(summaries);
    req.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(getEpisodes()).rejects.toThrow('节目暂时没有加载出来');
    req.mockRejectedValueOnce(new Error('offline'));
    await expect(getEpisodes()).rejects.toThrow('offline');

    req.mockResolvedValueOnce(Response.json({ episode: episodes[0] }));
    expect(await getEpisodeDetail('manager-notes', 'after-work')).toEqual(episodes[0]);
    req.mockResolvedValueOnce(Response.json({ episode: episodes[0] }));
    expect(await getEpisodeDetail(undefined, 'after-work')).toEqual(episodes[0]);
    req.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await getEpisodeDetail('manager-notes', 'missing')).toBeNull();
    req.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(getEpisodeDetail('manager-notes', 'after-work')).rejects.toThrow('这期节目暂时没有加载出来');
    req.mockRejectedValueOnce(new Error('offline'));
    await expect(getEpisodeDetail('manager-notes', 'after-work')).rejects.toThrow('offline');
    expect(await getEpisodeDetail('manager-notes', undefined)).toBeNull();
    expect(episodeRequestPath('manager-notes', 'a b/c')).toBe('/api/episodes/manager-notes/a%20b%2Fc');
    expect(episodeRequestPath(undefined, 'a b')).toBe('/api/episodes/a%20b');
    expect(episodeRequestPath('manager-notes', undefined)).toBeNull();

    expect(appearanceHref('/episodes', 'interval')).toBe('/episodes?theme=interval');
    expect(appearanceHref('/about?from=home#story', 'tidal-hours')).toBe(
      '/about?from=home&theme=tidal-hours#story',
    );
    expect(appearanceHref('/?theme=grove', 'alpine-bloom')).toBe('/?theme=alpine-bloom');
    expect(appearanceHref('/episodes?from=home', null)).toBe('/episodes?from=home');
    expect(appearanceHref('/login', 'interval')).toBe('/login');
    expect(appearanceHref('/admin/appearance', 'interval')).toBe('/admin/appearance');
  });

  it('builds catalogue links, filters, sorts, derives adjacent/related episodes and formats labels', () => {
    const p = new URLSearchParams('theme=stillwood&category=life&page=2');
    expect(catalogueHref(p, 'manager-notes')).toBe('/episodes?theme=stillwood&category=manager-notes');
    expect(catalogueHref(p, 'all')).toBe('/episodes?theme=stillwood');
    expect(catalogueHref(new URLSearchParams('page=2'), 'learning')).toBe('/episodes?category=learning');
    expect(catalogueHref(new URLSearchParams('page=2'), 'all')).toBe('/episodes');
    expect(catalogueCategoryFromSearch(null)).toBe('all');
    expect(catalogueCategoryFromSearch('manager-notes')).toBe('manager-notes');
    const q = new URLSearchParams('category=life&q=1');
    expect(catalogueSearchParamsForCategory(q, 'manager-notes').toString()).toBe(
      'category=manager-notes&q=1',
    );
    expect(catalogueSearchParamsForCategory(q, 'all').toString()).toBe('q=1');

    expect(filterEpisodes(summaries, 'all', '')).toHaveLength(2);
    expect(filterEpisodes(summaries, 'manager-notes', '  ai ')).toEqual([summaries[0]]);
    expect(filterEpisodes(summaries, 'all', '路边')).toEqual([summaries[1]]);
    expect(filterEpisodes(summaries, 'all', '开发者')).toEqual([summaries[0]]);
    expect(filterEpisodes(summaries, 'life', 'AI')).toEqual([]);

    const cats = [
      {
        id: 'manager-notes',
        name: '主理人手札',
        icon: 'briefcase-business' as const,
        color: 'blue' as const,
        seo: {},
      },
      { id: 'life', name: '生活留白', icon: 'leaf' as const, color: 'teal' as const, seo: {} },
      {
        id: 'conversations',
        name: '对谈',
        icon: 'messages-square' as const,
        color: 'violet' as const,
        seo: {},
      },
    ];
    expect(categoriesWithEpisodes(cats, summaries).map((c) => c.id)).toEqual(['manager-notes', 'life']);
    expect(categoriesWithEpisodes(cats, [])).toEqual([]);

    const col = [
      { ...summaries[0], id: 'ep1', slug: 'n1', episodeNumber: 1, publishedAt: '2026-10-05T08:00:00Z' },
      { ...summaries[0], id: 'ep3', slug: 'n3', episodeNumber: 3, publishedAt: '2026-10-03T08:00:00Z' },
      { ...summaries[0], id: 'ep2', slug: 'n2', episodeNumber: 2, publishedAt: '2026-10-04T08:00:00Z' },
      summaries[1],
    ];
    expect(filterEpisodes(col, 'manager-notes', '').map((i) => i.id)).toEqual(['ep3', 'ep2', 'ep1']);
    expect(adjacentEpisodesInColumn(col, col[2])).toEqual({ previous: col[0], next: col[1] });
    expect(adjacentEpisodesInColumn(col, col[1])).toEqual({ previous: col[2], next: null });
    expect(adjacentEpisodesInColumn(col, col[0])).toEqual({ previous: null, next: col[2] });
    expect(adjacentEpisodesInColumn(summaries, { ...summaries[0], id: 'none' })).toEqual({
      previous: null,
      next: null,
    });
    expect(relatedEpisodes(col, col[0]).map((i) => i.id)).toEqual(['ep3', 'ep2', summaries[1].id]);
    const distributed = [
      { ...summaries[0], id: 'e5', slug: 's5', episodeNumber: 5, tags: ['AI'] },
      { ...summaries[0], id: 'e4', slug: 's4', episodeNumber: 4, tags: ['其他'] },
      { ...summaries[0], id: 'e3', slug: 's3', episodeNumber: 3, tags: ['AI'] },
      { ...summaries[0], id: 'e2', slug: 's2', episodeNumber: 2, tags: ['其他'] },
      { ...summaries[0], id: 'e1', slug: 's1', episodeNumber: 1, tags: ['AI'] },
    ];
    expect(relatedEpisodes(distributed, distributed[2]).map((i) => i.id)).toEqual(['e5', 'e1', 'e4']);
    expect(
      relatedEpisodes(distributed, { ...summaries[0], id: 'missing', episodeNumber: 99 }).map((i) => i.id),
    ).toEqual(['e5', 'e4', 'e3']);
    expect(compareTimestampDesc(null, null)).toBe(0);
    expect(compareTimestampDesc('2026-09-25T00:00:00Z', null)).toBe(-1);
    expect(compareTimestampDesc(null, '2026-09-25T00:00:00Z')).toBe(1);
    expect(
      compareEpisodesByPublished(
        { publishedAt: '2026-09-25T00:00:00Z', episodeNumber: 2 },
        { publishedAt: '2026-09-25T00:00:00Z', episodeNumber: 5 },
      ),
    ).toBeGreaterThan(0);
    expect(
      compareColumnEpisodes(
        { publishedAt: '2026-09-20T00:00:00Z', episodeNumber: 3 },
        { publishedAt: '2026-09-25T00:00:00Z', episodeNumber: 3 },
      ),
    ).toBeGreaterThan(0);

    expect(dateLabel('2026-09-24T22:00:00Z')).toBe('2026.09.25');
    expect(dateLabel(null)).toBe('即将发布');
    expect(durationLabel(601)).toBe('11 分钟');
    expect(durationLabel(0)).toBe('时长待定');
    expect(categoryLabel('manager-notes', [cats[0]])).toBe('主理人手札');
    expect(episodeDisplayLabel({ category: 'missing', episodeNumber: 3 }, [])).toBe('栏目 EP.03');
  });
});
