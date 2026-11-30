import { afterEach, describe, expect, it, vi } from 'vitest';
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
  type Episode,
  projectPublicEpisode,
  projectPublicEpisodeSummary,
} from '../src/shared/episode';

const rawEpisodes: Episode[] = [
  {
    id: '1',
    version: 1,
    slug: 'after-work',
    episodeNumber: 1,
    title: '下班后的 AI',
    summary: '从工作回到生活',
    transcript: '',
    lead: '',
    researchNote: '',
    credits: '',
    body: '',
    topics: [],
    coverUrl: '/images/episode-01.webp',
    category: 'manager-notes',
    tags: ['开发者'],
    durationSeconds: 600,
    audioUrl: null,
    status: 'published',
    featured: true,
    publishedAt: '2026-09-25T08:00:00Z',
    createdAt: '',
    updatedAt: '',
    mentions: [],
    seo: {},
  },
  {
    id: '2',
    version: 1,
    slug: 'walking',
    episodeNumber: 2,
    title: '去散步',
    summary: '看看路边的树',
    transcript: '',
    lead: '',
    researchNote: '',
    credits: '',
    body: '',
    topics: [],
    coverUrl: '/images/episode-02.webp',
    category: 'life',
    tags: ['不带手机'],
    durationSeconds: 0,
    audioUrl: null,
    status: 'published',
    featured: false,
    publishedAt: null,
    createdAt: '',
    updatedAt: '',
    mentions: [],
    seo: {},
  },
];
const summaries = rawEpisodes.map(projectPublicEpisodeSummary);
const episodes = rawEpisodes.map((episode) => projectPublicEpisode(episode, 'https://his.fm.test'));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('website appearance', () => {
  it('loads public category metadata without private prompt fields', async () => {
    const categories = [{ id: 'new-category', name: '新栏目', icon: 'mic', color: 'blue', seo: {} }];
    const request = vi.fn().mockResolvedValue(Response.json({ categories }));
    vi.stubGlobal('fetch', request);
    const signal = new AbortController().signal;
    expect(await getCategories(signal)).toEqual(categories);
    expect(request).toHaveBeenCalledWith('/api/categories', { signal });
    request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(getCategories()).rejects.toThrow('栏目');
  });
  it('loads the current theme without a browser cache and forwards cancellation', async () => {
    const controller = new AbortController();
    const request = vi.fn().mockResolvedValue(Response.json({ appearance: { theme: 'stillwood' } }));
    vi.stubGlobal('fetch', request);
    await expect(getAppearance(controller.signal)).resolves.toEqual({ theme: 'stillwood' });
    expect(request).toHaveBeenCalledWith('/api/appearance', { signal: controller.signal, cache: 'no-store' });
  });
  it('rejects unavailable or unrecognized settings instead of silently choosing another theme', async () => {
    const request = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', request);
    await expect(getAppearance()).rejects.toThrow('网站外观暂时没有加载出来');
    for (const body of [
      {},
      { appearance: { theme: 'missing' } },
      { appearance: { theme: 'grove', email: 'private' } },
    ]) {
      request.mockResolvedValue(Response.json(body));
      await expect(getAppearance()).rejects.toThrow('网站外观设置无法识别');
    }
    request.mockRejectedValue(new DOMException('Cancelled', 'AbortError'));
    await expect(getAppearance(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('preserves public preview across navigation, existing queries and fragments', () => {
    expect(appearanceHref('/episodes', 'interval')).toBe('/episodes?theme=interval');
    expect(appearanceHref('/about?from=home#story', 'tidal-hours')).toBe(
      '/about?from=home&theme=tidal-hours#story',
    );
    expect(appearanceHref('/?theme=grove', 'alpine-bloom')).toBe('/?theme=alpine-bloom');
    expect(appearanceHref('/episodes?from=home', null)).toBe('/episodes?from=home');
    expect(appearanceHref('/login', 'interval')).toBe('/login');
    expect(appearanceHref('/admin/appearance', 'interval')).toBe('/admin/appearance');
  });
});

describe('listening room', () => {
  it('builds real category links without losing preview or other query parameters', () => {
    const params = new URLSearchParams('theme=stillwood&category=life&page=2');
    expect(catalogueHref(params, 'manager-notes')).toBe('/episodes?theme=stillwood&category=manager-notes');
    expect(catalogueHref(params, 'all')).toBe('/episodes?theme=stillwood');
    expect(catalogueHref(new URLSearchParams('page=2'), 'learning')).toBe('/episodes?category=learning');
    expect(catalogueHref(new URLSearchParams('page=2'), 'all')).toBe('/episodes');
    expect(catalogueHref(new URLSearchParams(), 'all')).toBe('/episodes');
    expect(params.get('category')).toBe('life');
    expect(params.get('page')).toBe('2');
  });
  it('combines category and case-insensitive title, summary and tag search', () => {
    expect(filterEpisodes(summaries, 'all', '')).toHaveLength(2);
    expect(filterEpisodes(summaries, 'manager-notes', '  ai ')).toEqual([summaries[0]]);
    expect(filterEpisodes(summaries, 'all', '路边')).toEqual([summaries[1]]);
    expect(filterEpisodes(summaries, 'all', '开发者')).toEqual([summaries[0]]);
    expect(filterEpisodes(summaries, 'life', 'AI')).toEqual([]);
    expect(catalogueCategoryFromSearch(null)).toBe('all');
    expect(catalogueCategoryFromSearch('manager-notes')).toBe('manager-notes');
    const params = new URLSearchParams('category=life&q=1');
    expect(catalogueSearchParamsForCategory(params, 'manager-notes').toString()).toBe(
      'category=manager-notes&q=1',
    );
    expect(catalogueSearchParamsForCategory(params, 'all').toString()).toBe('q=1');
  });
  it('lists only categories that have at least one published episode in the library', () => {
    const categories = [
      { id: 'manager-notes', name: '主理人手札', icon: 'briefcase-business', color: 'blue', seo: {} },
      { id: 'life', name: '生活留白', icon: 'leaf', color: 'teal', seo: {} },
      { id: 'conversations', name: '对谈', icon: 'messages-square', color: 'violet', seo: {} },
    ] as const;
    expect(categoriesWithEpisodes([...categories], summaries).map((item) => item.id)).toEqual([
      'manager-notes',
      'life',
    ]);
    expect(categoriesWithEpisodes([...categories], [])).toEqual([]);
    expect(categoriesWithEpisodes([], summaries)).toEqual([]);
  });
  it('prefers same-column episodes in episode-number order for related lists, filters and adjacent navigation', () => {
    const current = summaries[0];
    const related = relatedEpisodes(summaries, current);
    expect(related).toHaveLength(1);
    expect(related[0]?.category).toBe('life');
    const columnList = [
      { ...summaries[0], id: 'ep1', slug: 'note-one', episodeNumber: 1, publishedAt: '2026-10-05T08:00:00Z' },
      {
        ...summaries[0],
        id: 'ep3',
        slug: 'note-three',
        episodeNumber: 3,
        publishedAt: '2026-10-03T08:00:00Z',
      },
      { ...summaries[0], id: 'ep2', slug: 'note-two', episodeNumber: 2, publishedAt: '2026-10-04T08:00:00Z' },
      summaries[1],
    ];
    expect(filterEpisodes(columnList, 'all', '').map((item) => item.id)).toEqual([
      'ep1',
      'ep3',
      'ep2',
      summaries[1].id,
    ]);
    expect(filterEpisodes(columnList, 'manager-notes', '').map((item) => item.id)).toEqual([
      'ep3',
      'ep2',
      'ep1',
    ]);
    expect(adjacentEpisodesInColumn(columnList, columnList[2])).toEqual({
      previous: columnList[0],
      next: columnList[1],
    });
    expect(adjacentEpisodesInColumn(columnList, columnList[1])).toEqual({
      previous: columnList[2],
      next: null,
    });
    expect(adjacentEpisodesInColumn(columnList, columnList[0])).toEqual({
      previous: null,
      next: columnList[2],
    });
    expect(adjacentEpisodesInColumn(summaries, summaries[0])).toEqual({
      previous: null,
      next: null,
    });
    expect(adjacentEpisodesInColumn(summaries, { ...summaries[0], id: 'not-in-list' })).toEqual({
      previous: null,
      next: null,
    });
    const mixed = [
      { ...summaries[0], id: 'a', slug: 'a', episodeNumber: 1, category: 'manager-notes' as const },
      { ...summaries[0], id: 'b', slug: 'b', episodeNumber: 2, category: 'life' as const },
      { ...summaries[0], id: 'c', slug: 'c', episodeNumber: 3, category: 'manager-notes' as const },
    ];
    expect(relatedEpisodes(mixed, mixed[1]).map((item) => item.id)).toEqual(['a', 'c']);
    expect(relatedEpisodes(mixed, mixed[0]).map((item) => item.id)).toEqual(['c', 'b']);
    expect(relatedEpisodes(columnList, columnList[0]).map((item) => item.id)).toEqual([
      'ep3',
      'ep2',
      summaries[1].id,
    ]);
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
  });
  it('formats dates consistently in Shanghai and represents unfinished media honestly', () => {
    expect(dateLabel('2026-09-24T22:00:00Z')).toBe('2026.09.25');
    expect(dateLabel(null)).toBe('即将发布');
    expect(durationLabel(601)).toBe('11 分钟');
    expect(durationLabel(0)).toBe('时长待定');
    expect(
      categoryLabel('manager-notes', [
        { id: 'manager-notes', name: '主理人手札', icon: 'briefcase-business', color: 'blue', seo: {} },
      ]),
    ).toBe('主理人手札');
    expect(episodeDisplayLabel(episodes[0], [])).toContain('栏目 EP.');
    expect(episodeDisplayLabel({ category: 'missing', episodeNumber: 3 }, [])).toBe('栏目 EP.03');
  });
  it('loads published episodes and forwards cancellation', async () => {
    const controller = new AbortController();
    const request = vi.fn().mockResolvedValue(Response.json({ episodes: summaries }));
    vi.stubGlobal('fetch', request);
    await expect(getEpisodes(controller.signal)).resolves.toEqual(summaries);
    expect(request).toHaveBeenCalledWith('/api/episodes', { signal: controller.signal });
  });
  it('loads one episode body from the detail endpoint and reports a missing episode', async () => {
    const request = vi.fn(async () => Response.json({ episode: episodes[0] }));
    vi.stubGlobal('fetch', request);
    await expect(getEpisodeDetail('manager-notes', 'after-work')).resolves.toEqual(episodes[0]);
    expect(request).toHaveBeenCalledWith('/api/episodes/manager-notes/after-work', { signal: undefined });
    await expect(getEpisodeDetail(undefined, 'after-work')).resolves.toEqual(episodes[0]);
    expect(request).toHaveBeenLastCalledWith('/api/episodes/after-work', { signal: undefined });
    request.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(getEpisodeDetail('manager-notes', 'missing')).resolves.toBeNull();
    request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(getEpisodeDetail('manager-notes', 'after-work')).rejects.toThrow('这期节目暂时没有加载出来');
    request.mockRejectedValueOnce(new Error('offline'));
    await expect(getEpisodeDetail('manager-notes', 'after-work')).rejects.toThrow('offline');
  });
  it('encodes detail paths and rejects requests without a slug', async () => {
    expect(episodeRequestPath('manager-notes', 'a b/c')).toBe('/api/episodes/manager-notes/a%20b%2Fc');
    expect(episodeRequestPath(undefined, 'a b')).toBe('/api/episodes/a%20b');
    expect(episodeRequestPath('manager-notes', undefined)).toBeNull();
    await expect(getEpisodeDetail('manager-notes', undefined)).resolves.toBeNull();
  });
  it('reports HTTP and transport errors instead of inventing an empty catalogue', async () => {
    const request = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', request);
    await expect(getEpisodes()).rejects.toThrow('节目暂时没有加载出来');
    request.mockRejectedValue(new Error('offline'));
    await expect(getEpisodes()).rejects.toThrow('offline');
  });
});
