import { describe, expect, it } from 'bun:test';
import {
  categoryFeedPath,
  categoryPublicPath,
  type Episode,
  episodeCanonicalUrl,
  episodePublicPath,
  formatEpisodeLabel,
  formatEpisodeNumber,
  mentionSchema,
  mentionsSchema,
  projectPublicEpisode,
  projectPublicEpisodeSummary,
} from '../../src/shared/episode';
import {
  episodeThumbnailKey,
  episodeThumbnailProps,
  episodeThumbnailSizes,
  episodeThumbnailWidths,
} from '../../src/shared/episode-art';
import {
  cachePurgeRequestSchema,
  CATALOGUE_PAGE_SIZE,
  catalogueCanonical,
  cataloguePageCount,
  cataloguePageHref,
  cataloguePageNumbers,
  cataloguePageRedirectTarget,
  cataloguePaginationLinks,
  categoriesWithIndexableEpisodes,
  filterIndexableEpisodes,
  isPublicEpisodeIndexable,
  PUBLIC_CACHE_REVISION_PARAM,
  PUBLIC_THUMBNAIL_RENDER_PARAM,
  paginateList,
  parseCataloguePage,
  programmeColumnDescription,
  programmeColumnDescriptionForEpisodes,
  publicContentRequestUrl,
  stripPublicCacheRevision,
  withPublicCacheRevision,
  withThumbnailRenderRevision,
} from '../../src/shared/public-runtime';
import { iso8601Duration, siteSeoSchema } from '../../src/shared/seo';
import { collectReferenceKeys, formatBytes, storageKind } from '../../src/shared/storage';

const origin = 'https://his.fm';
const ep = (overrides: Partial<Episode> = {}): Episode => ({
  id: 'ep-1',
  version: 2,
  sourceProductionId: null,
  slug: 'one',
  episodeNumber: 1,
  title: '示例节目',
  summary: '公开摘要',
  transcript: '私密逐字稿',
  lead: '',
  researchNote: '',
  credits: '',
  body: '',
  topics: [],
  mentions: [],
  coverUrl: '/images/episode-01.webp',
  category: 'learning',
  tags: ['示例'],
  seo: {},
  durationSeconds: 600,
  audioUrl: '/media/a.mp3',
  status: 'published',
  featured: false,
  publishedAt: '2026-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('shared public, episode, thumbnail and storage helpers', () => {
  it('formats durations, episode labels/URLs, cache revisions, pagination, mentions and indexability', () => {
    expect([0, Number.NaN, 45, 90, 3600, 3661].map(iso8601Duration)).toEqual([
      undefined,
      undefined,
      'PT45S',
      'PT1M30S',
      'PT1H',
      'PT1H1M1S',
    ]);
    expect([formatEpisodeNumber(1), formatEpisodeNumber(12), formatEpisodeNumber(123)]).toEqual([
      'EP.01',
      'EP.12',
      'EP.123',
    ]);
    expect(formatEpisodeLabel('主理人手札', 5)).toBe('主理人手札 EP.05');
    expect(episodePublicPath('manager-notes', 'note')).toBe('/episodes/manager-notes/note');
    expect(categoryFeedPath('manager-notes')).toBe('/feeds/manager-notes.xml');
    expect(episodeCanonicalUrl(origin, { category: 'a', slug: 'b' })).toBe(`${origin}/episodes/a/b`);
    expect(categoryPublicPath('a b')).toBe('/episodes?category=a%20b');

    const url = new URL(`${origin}/episodes?category=learning&page=2`);
    const scoped = withPublicCacheRevision(url, 'rev1');
    expect(scoped.searchParams.get(PUBLIC_CACHE_REVISION_PARAM)).toBe('rev1');
    expect(stripPublicCacheRevision(scoped).href).toBe(url.href);
    const thumbScoped = withThumbnailRenderRevision(
      new URL(`${origin}/media/episode-thumbnails/one/1/stillwood/480.webp`),
      '1',
    );
    expect(thumbScoped.searchParams.get(PUBLIC_THUMBNAIL_RENDER_PARAM)).toBe('1');
    expect(stripPublicCacheRevision(thumbScoped).href).toBe(
      `${origin}/media/episode-thumbnails/one/1/stillwood/480.webp`,
    );
    expect(publicContentRequestUrl(new Request(`${origin}/?_hisfm_r=r1&_hisfm_t=1`)).href).toBe(`${origin}/`);
    expect(cachePurgeRequestSchema.parse({})).toEqual({ scope: 'pending' });
    expect(cachePurgeRequestSchema.safeParse({ scope: 'pending', episodeIds: ['ep-1'] }).success).toBe(false);
    expect(cachePurgeRequestSchema.safeParse({ scope: 'public', episodeIds: ['ep-1'] }).success).toBe(true);

    expect([null, '0', 'abc', '2'].map(parseCataloguePage)).toEqual([1, 1, 1, 2]);
    const items = Array.from({ length: 25 }, (_, i) => i + 1);
    expect(paginateList(items, 1)).toHaveLength(CATALOGUE_PAGE_SIZE);
    expect(paginateList(items, 2)).toEqual([21, 22, 23, 24, 25]);
    expect(cataloguePageCount(25)).toBe(2);
    expect(catalogueCanonical(origin, 'learning', 1, 20, 25)).toBe(`${origin}/episodes?category=learning`);
    expect(catalogueCanonical(origin, 'learning', 2, 20, 25)).toBe(
      `${origin}/episodes?category=learning&page=2`,
    );
    expect(cataloguePaginationLinks(origin, 'learning', 1, 10)).toEqual([]);
    expect(cataloguePaginationLinks(origin, 'learning', 2, 45)).toHaveLength(2);
    expect(cataloguePaginationLinks(origin, 'learning', 3, 45)).toHaveLength(1);
    expect([
      cataloguePageHref(null, 1),
      cataloguePageHref('all', 1),
      cataloguePageHref('learning', 2),
    ]).toEqual(['/episodes', '/episodes', '/episodes?category=learning&page=2']);
    expect(cataloguePageRedirectTarget('learning', null, 10)).toBeNull();
    expect(cataloguePageRedirectTarget('learning', '2', 40)).toBeNull();
    expect(cataloguePageRedirectTarget('learning', '2', 15)).toBe('/episodes?category=learning');
    expect(cataloguePageRedirectTarget('learning', '2', 15, 'stillwood')).toBe(
      '/episodes?category=learning&theme=stillwood',
    );
    expect(cataloguePageRedirectTarget(null, '0', 40)).toBe('/episodes');
    expect(cataloguePageRedirectTarget(null, 'abc', 40)).toBe('/episodes');
    expect(cataloguePageRedirectTarget(null, '1', 40, 'grove')).toBe('/episodes?theme=grove');
    expect(cataloguePageNumbers(1, 1)).toEqual([]);
    expect(cataloguePageNumbers(2, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(cataloguePageNumbers(1, 10)).toEqual([1, 2, 'ellipsis', 10]);
    expect(cataloguePageNumbers(5, 10)).toEqual([1, 'ellipsis', 4, 5, 6, 'ellipsis', 10]);
    expect(cataloguePageNumbers(9, 10)).toEqual([1, 'ellipsis', 8, 9, 10]);

    const cols = [
      { id: 'learning', name: '每日手冲', icon: 'coffee' as const, color: 'amber' as const, seo: {} },
      { id: 'life', name: '生活留白', icon: 'leaf' as const, color: 'amber' as const, seo: {} },
    ];
    expect(programmeColumnDescription([])).toBe('his.fm 是一档给开发者的中文播客。');
    expect(programmeColumnDescription(cols)).toContain('每日手冲');
    expect(programmeColumnDescriptionForEpisodes(cols, [{ category: 'learning' }])).not.toContain('生活留白');

    const site = siteSeoSchema.parse({});
    expect(isPublicEpisodeIndexable(ep(), origin, site)).toBe(true);
    for (const overrides of [
      { status: 'draft' as const },
      { publishedAt: null },
      { publishedAt: '2999-01-01T00:00:00.000Z' },
      { seo: { noindex: true } },
    ]) {
      expect(isPublicEpisodeIndexable(ep(overrides), origin, site)).toBe(false);
    }
    expect(filterIndexableEpisodes([ep(), ep({ seo: { noindex: true } })], origin, site)).toHaveLength(1);
    expect(categoriesWithIndexableEpisodes(cols, [{ category: 'learning' }]).map((c) => c.id)).toEqual([
      'learning',
    ]);

    expect(mentionSchema.parse({ name: '散步', description: '说明' })).toEqual({
      name: '散步',
      description: '说明',
    });
    expect(mentionSchema.safeParse({ name: 'A', description: 'B', url: 'http://example.com' }).success).toBe(
      true,
    );
    expect(mentionsSchema.safeParse([{ name: 'A', description: 'B', note: 'old' }]).success).toBe(false);
    for (const bad of ['https://u:p@example.com', 'not-a-url']) {
      expect(mentionSchema.safeParse({ name: 'A', description: 'B', url: bad }).success).toBe(false);
    }
  });

  it('projects episodes, validates thumbnail keys/sizes, and classifies/extracts storage keys', () => {
    const pub = projectPublicEpisode(ep(), origin);
    expect(pub).not.toHaveProperty('transcript');
    expect(JSON.stringify(pub)).not.toContain('私密逐字稿');
    const summary = projectPublicEpisodeSummary(ep());
    expect(summary).not.toHaveProperty('body');
    expect(summary).not.toHaveProperty('mentions');

    expect(episodeThumbnailKey('https://f.no.mt/productions/one/cover.png')).toBe(
      'productions/one/cover.png',
    );
    expect(episodeThumbnailKey('/media/covers/%E4%BB%8A%E5%A4%A9.png')).toBe('covers/今天.png');
    expect(episodeThumbnailKey('/media/one.png', 'http://localhost:7056', '/media')).toBe('one.png');
    expect(episodeThumbnailKey('https://cdn.test/store/one.png', origin, 'https://cdn.test/store')).toBe(
      'one.png',
    );
    for (const bad of [
      '/images/episode-01.webp',
      'https://elsewhere.test/cover.png',
      'https://f.no.mt.evil.test/cover.png',
      'https://u:p@f.no.mt/cover.png',
      'https://f.no.mt/cover.png?w=9',
      'https://f.no.mt/cover.png#x',
      'https://f.no.mt/',
      'https://f.no.mt/%',
      'https://f.no.mt/covers/%2e%2e%2fsecret.png',
      'https://f.no.mt/covers/%5csecret.png',
      'https://f.no.mt//cover.png',
      'https://[invalid',
    ]) {
      expect(episodeThumbnailKey(bad)).toBeNull();
    }
    expect(
      episodeThumbnailKey('https://cdn.test/storehouse/one.png', origin, 'https://cdn.test/store'),
    ).toBeNull();
    expect(episodeThumbnailKey('/media/one.png', 'invalid')).toBeNull();

    const thumbs = episodeThumbnailProps(
      { id: 'ep/1', version: 7, coverUrl: 'https://f.no.mt/c.png' },
      'stillwood',
    );
    expect(episodeThumbnailWidths).toEqual([240, 480, 960]);
    expect(thumbs.src).toBe('/media/episode-thumbnails/ep%2F1/7/stillwood/480.webp');
    expect(thumbs.srcSet).toBe(
      '/media/episode-thumbnails/ep%2F1/7/stillwood/240.webp 240w, ' +
        '/media/episode-thumbnails/ep%2F1/7/stillwood/480.webp 480w, ' +
        '/media/episode-thumbnails/ep%2F1/7/stillwood/960.webp 960w',
    );
    for (const coverUrl of [
      '/images/c.webp',
      'https://elsewhere.test/c.png',
      'https://f.no.mt/images/episode-01.webp',
    ]) {
      expect(episodeThumbnailProps({ id: 'one', version: 1, coverUrl }, 'interval')).toEqual({
        src: coverUrl,
      });
    }
    expect(episodeThumbnailSizes('interval')).toBe(
      '(max-width: 480px) calc((100vw - 48px) * 0.875), (max-width: 760px) calc((100vw - 68px) * 0.875 / 2), ' +
        '(max-width: 1100px) calc((90.8vw - 48px) * 0.875 / 3), calc((min(90.8vw, 1424px) - 64px) * 0.875 / 3)',
    );
    expect(episodeThumbnailSizes('human-sample', 'catalogue')).toBe(
      '(max-width: 480px) 116.953125px, (max-width: 760px) 155.9375px, 253.3984375px',
    );
    expect(episodeThumbnailSizes('grove', 'related')).toMatch(/^\(max-width: 760px\) 76px, /);
    expect(episodeThumbnailSizes('stillwood', 'catalogue')).toContain('clamp(88px, 24vw, 130px)');
    expect(episodeThumbnailSizes('stillwood')).toContain('calc((min(89.44vw, 1424px) - 84px) / 4)');
    expect(episodeThumbnailSizes('stillwood', 'detail')).toBe(
      '(max-width: 760px) 100vw, (max-height: 820px) 360px, (max-width: 1080px) 320px, 430px',
    );

    for (const [key, type, expected] of [
      ['a.png', 'image/png', 'image'],
      ['a.webp', 'application/octet-stream', 'image'],
      ['a.wav', '', 'audio'],
      ['a.flac', 'audio/flac', 'audio'],
      ['a.mp4', '', 'video'],
      ['a.webm', 'video/webm', 'video'],
      ['.hidden', 'application/octet-stream', 'other'],
      ['a.bin', '', 'other'],
    ] as const) {
      expect(storageKind(key, type)).toBe(expected);
    }
    expect([0, 512, 2048, 1024 ** 2, 1024 ** 3].map(formatBytes)).toEqual([
      '0 B',
      '512 B',
      '2.0 KiB',
      '1.0 MiB',
      '1.0 GiB',
    ]);
    expect(formatBytes(5 * 1024 ** 4)).toMatch(/TiB$/);

    expect(collectReferenceKeys('/images/a.png:https://f.no.mt/uploads/b.png')).toEqual(
      expect.arrayContaining(['images/a.png', 'uploads/b.png']),
    );
    expect(collectReferenceKeys('https://f.no.mt/uploads/a,b.png')).toContain('uploads/a,b.png');
    expect(collectReferenceKeys('/media/uploads/q.png?v=2')).toContain('uploads/q.png');
    expect(collectReferenceKeys('https://his.fm/images/episode-01.webp')).toContain('images/episode-01.webp');
    expect(collectReferenceKeys('/images/%E0%A4%A.png')).toEqual([]);
  });
});
