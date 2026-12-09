import { describe, expect, it } from 'vitest';
import {
  catalogueCanonical,
  cataloguePageCount,
  cataloguePageHref,
  cataloguePaginationLinks,
  paginateList,
  parseCataloguePage,
} from '../../src/shared/catalogue-pagination';
import { iso8601Duration } from '../../src/shared/duration-iso8601';
import { type Episode, projectPublicEpisode, projectPublicEpisodeSummary } from '../../src/shared/episode';
import {
  categoryFeedPath,
  categoryPublicPath,
  episodeCanonicalUrl,
  episodePublicPath,
  isReservedEpisodeSegment,
} from '../../src/shared/episode-url';
import {
  PUBLIC_CACHE_REVISION_PARAM,
  publicContentRequestUrl,
  stripPublicCacheRevision,
  withPublicCacheRevision,
} from '../../src/shared/public-cache-revision';
import {
  programmeColumnDescription,
  programmeColumnDescriptionForEpisodes,
} from '../../src/shared/public-copy';
import {
  categoriesWithIndexableEpisodes,
  filterIndexableEpisodes,
  isPublicEpisodeIndexable,
} from '../../src/shared/public-index';
import { siteSeoSchema } from '../../src/shared/seo';
import { formatBytes, storageKind } from '../../src/shared/storage';
import {
  collectExtendedReferenceKeys,
  collectMainReferenceKeys,
  collectReferenceKeys,
} from '../../src/shared/storage-references';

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

describe('public URL, duration, pagination, copy and index helpers', () => {
  it('formats durations, URLs, cache revisions, pagination and programme copy', () => {
    expect([0, Number.NaN, 45, 90, 3600, 3661].map(iso8601Duration)).toEqual([
      undefined,
      undefined,
      'PT45S',
      'PT1M30S',
      'PT1H',
      'PT1H1M1S',
    ]);
    expect(episodePublicPath('manager-notes', 'note')).toBe('/episodes/manager-notes/note');
    expect(categoryFeedPath('manager-notes')).toBe('/feeds/manager-notes.xml');
    expect(episodeCanonicalUrl(origin, { category: 'a', slug: 'b' })).toBe(`${origin}/episodes/a/b`);
    expect(categoryPublicPath('a b')).toBe('/episodes?category=a%20b');
    expect(isReservedEpisodeSegment('about')).toBe(true);
    expect(isReservedEpisodeSegment('custom')).toBe(false);

    const url = new URL(`${origin}/episodes?category=learning&page=2`);
    const scoped = withPublicCacheRevision(url, 'rev1');
    expect(scoped.searchParams.get(PUBLIC_CACHE_REVISION_PARAM)).toBe('rev1');
    expect(stripPublicCacheRevision(scoped).href).toBe(url.href);
    expect(publicContentRequestUrl(new Request(`${origin}/?_hisfm_r=r1`)).href).toBe(`${origin}/`);

    expect([null, '0', 'abc', '2'].map(parseCataloguePage)).toEqual([1, 1, 1, 2]);
    const items = Array.from({ length: 25 }, (_, i) => i + 1);
    expect(paginateList(items, 1)).toHaveLength(20);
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

    const cols = [
      { id: 'learning', name: '每日手冲', icon: 'coffee' as const, color: 'amber' as const, seo: {} },
      { id: 'life', name: '生活留白', icon: 'leaf' as const, color: 'amber' as const, seo: {} },
    ];
    expect(programmeColumnDescription([])).toBe('his.fm 是一档给开发者的中文播客。');
    expect(programmeColumnDescription(cols)).toContain('每日手冲');
    expect(programmeColumnDescriptionForEpisodes(cols, [{ category: 'learning' }])).not.toContain('生活留白');

    const site = siteSeoSchema.parse({});
    expect(isPublicEpisodeIndexable(ep(), origin, site)).toBe(true);
    expect(isPublicEpisodeIndexable(ep({ status: 'draft' }), origin, site)).toBe(false);
    expect(isPublicEpisodeIndexable(ep({ publishedAt: null }), origin, site)).toBe(false);
    expect(isPublicEpisodeIndexable(ep({ publishedAt: '2999-01-01T00:00:00.000Z' }), origin, site)).toBe(
      false,
    );
    expect(isPublicEpisodeIndexable(ep({ seo: { noindex: true } }), origin, site)).toBe(false);
    expect(filterIndexableEpisodes([ep(), ep({ seo: { noindex: true } })], origin, site)).toHaveLength(1);
    expect(categoriesWithIndexableEpisodes(cols, [{ category: 'learning' }]).map((c) => c.id)).toEqual([
      'learning',
    ]);
  });

  it('projects public episodes without transcripts and classifies/extracts storage keys', () => {
    const pub = projectPublicEpisode(ep(), origin);
    expect(pub).not.toHaveProperty('transcript');
    expect(JSON.stringify(pub)).not.toContain('私密逐字稿');
    const summary = projectPublicEpisodeSummary(ep());
    expect(summary).not.toHaveProperty('body');
    expect(summary).not.toHaveProperty('mentions');

    for (const [key, type, expected] of [
      ['a.png', 'image/png', 'image'],
      ['a.webp', 'application/octet-stream', 'image'],
      ['a.svg', '', 'image'],
      ['a.jpeg', '', 'image'],
      ['a.wav', '', 'audio'],
      ['a.flac', 'application/octet-stream', 'audio'],
      ['a.m4a', '', 'audio'],
      ['a.ogg', '', 'audio'],
      ['a.aac', '', 'audio'],
      ['a.mp4', '', 'video'],
      ['a.mov', '', 'video'],
      ['a.m4v', '', 'video'],
      ['a.webm', 'video/webm', 'video'],
      ['a.webm', 'application/octet-stream', 'video'],
      ['.hidden', 'application/octet-stream', 'other'],
      ['a.bin', 'application/octet-stream', 'other'],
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
    expect(collectMainReferenceKeys('仅 /images/episode-01.webp 引用')).toEqual([]);
    expect(collectExtendedReferenceKeys('仅 /images/episode-01.webp 引用')).toContain(
      'images/episode-01.webp',
    );
  });
});
