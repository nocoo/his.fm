import { beforeEach, describe, expect, it, vi } from 'bun:test';
import type { Episode } from '../../src/shared/episode';
import { artLocation } from '../../src/shared/episode-art';
import { type SiteSeoRecord, siteSeoSchema } from '../../src/shared/seo';
import { getAppearance } from '../../worker/appearance';
import { buildCategoryRssFeed, buildRssFeed, podcastGuid } from '../../worker/feed';
import { getSiteSeo } from '../../worker/seo-store';
import { episodeFixture } from './production-fixture';

vi.mock('../../worker/seo-store', () => ({ getSiteSeo: vi.fn() }));
vi.mock('../../worker/appearance', () => ({ getAppearance: vi.fn() }));

const origin = 'https://his.fm';
const mediaBase = 'https://f.no.mt';
let rows: Record<string, unknown>[] = [];
let mentionRows: Record<string, unknown>[] = [];
const catRows = [
  { id: 'manager-notes', name: '管理手记', icon: 'briefcase-business', color: 'blue', seo: '{}' },
  { id: 'learning', name: '每日手冲', icon: 'coffee', color: 'amber', seo: '{}' },
  { id: 'look-outside', name: '看看外面', icon: 'compass', color: 'teal', seo: '{}' },
];
let okQuery = true;
let catId: string | null = 'learning';
const query = vi.fn();
const db = {
  prepare(sql: string) {
    const res = (v: unknown[]) => {
      query(sql, v);
      return sql.includes('episode_mentions')
        ? mentionRows
        : sql.includes('FROM categories')
          ? catRows
          : rows;
    };
    const first = async () => (catId === null ? null : { rss_identity: catId });
    return {
      bind: (...v: unknown[]) => ({ all: async () => ({ success: okQuery, results: res(v) }), first }),
      all: async () => ({ success: okQuery, results: res([]) }),
      first,
    };
  },
} as unknown as D1Database;
let site: SiteSeoRecord;

const ep = (patch: Partial<Episode> = {}): Episode =>
  episodeFixture({
    id: 'episode-1',
    slug: 'episode-one',
    episodeNumber: 1,
    title: '第一期',
    summary: '节目简介',
    transcript: 'Private transcript',
    coverUrl: '/images/episode-01.webp',
    category: 'manager-notes',
    durationSeconds: 123,
    audioUrl: '/media/audio.mp3',
    publishedAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  });

function catalogue(...eps: Episode[]) {
  rows = eps.map((i) => ({
    ...i,
    seoRaw: JSON.stringify(i.seo ?? {}),
    categoryName: '生活',
    guid: `https://his.fm/episodes/${i.category}/${i.slug}`,
  }));
  mentionRows = eps.flatMap((i) =>
    i.mentions.map((m, idx) => ({
      episode_id: i.id,
      position: idx + 1,
      name: m.name,
      description: m.description,
      url: m.url ?? null,
    })),
  );
}

function media(size = 12345, contentType: string | undefined = 'audio/mpeg') {
  const head = vi
    .fn<(k: string) => Promise<R2Object | null>>()
    .mockResolvedValue({ size, httpMetadata: { contentType } } as R2Object);
  return { head, bucket: { head } as unknown as R2Bucket };
}

const artUrl = async (id = 'episode-1') =>
  (await artLocation({ ...ep({ id }), categoryName: '生活', resource: 'episodes' }, 'stillwood')).url;

beforeEach(() => {
  vi.resetAllMocks();
  okQuery = true;
  catId = 'learning';
  site = { ...siteSeoSchema.parse({}), version: 1, updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'owner' };
  vi.mocked(getSiteSeo).mockImplementation(async () => site);
  vi.mocked(getAppearance).mockResolvedValue({
    theme: 'stillwood',
    version: 1,
    updatedAt: '',
    updatedBy: '',
  });
  catalogue(ep());
});

describe('podcast feeds', () => {
  it.each([false, true])(
    'emits explicit=%s, brand cover, owner contact and atom:author',
    async (explicit) => {
      site.itunesExplicit = explicit;
      const xml = await buildRssFeed(db, origin, mediaBase, media().bucket);
      expect(xml).toContain(`<itunes:explicit>${explicit}</itunes:explicit>`);
      expect(xml).toContain('<itunes:image href="https://his.fm/brand/podcast.jpg" />');
      expect(xml).toContain(`<itunes:image href="${origin}${await artUrl()}" />`);
      expect(xml).not.toMatch(/<itunes:owner|<atom:author|Private transcript/);
      expect(xml).toContain('<itunes:duration>123</itunes:duration>');
      expect(xml).toContain('<pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate>');

      site.podcastCoverUrl = '/images/confirmed.png';
      site.podcastOwnerEmail = 'owner@example.test';
      site.podcastAuthor = '李征';
      site.podcastAuthorUrl = 'https://lizheng.dev';
      const custom = await buildRssFeed(db, origin, mediaBase, media().bucket);
      expect(custom).toContain('<itunes:image href="https://his.fm/images/confirmed.png" />');
      expect(custom).toContain('<itunes:email>owner@example.test</itunes:email>');
      expect(custom).toContain(
        '<atom:author><atom:name>李征</atom:name><atom:uri>https://lizheng.dev</atom:uri></atom:author>',
      );
      site.podcastAuthorUrl = '';
      expect(await buildRssFeed(db, origin, mediaBase, media().bucket)).not.toContain('<atom:author');
    },
  );

  it('resolves channel artwork, encoded item IDs, trusted/untrusted media, R2 sizes, MIMEs and durations', async () => {
    for (const [cover, url] of [
      ['/media/cover.jpg', 'https://f.no.mt/cover.jpg'],
      ['https://cdn.example.test/cover.jpg?x=1&v=2', 'https://cdn.example.test/cover.jpg?x=1&amp;v=2'],
      ['/brand/podcast.jpg', 'https://his.fm/brand/podcast.jpg'],
    ]) {
      site.podcastCoverUrl = cover;
      catalogue(ep({ seo: { ogImageUrl: 'https://cdn.example.test/share.jpg' } }));
      const xml = await buildRssFeed(db, origin, mediaBase, media().bucket);
      expect(xml).toContain(`<itunes:image href="${url}" />`);
      expect(xml).not.toContain('share.jpg');
    }

    const weirdId = 'episode /节目?&"#';
    catalogue(
      ep({ id: weirdId }),
      ep({ id: 'second-id', slug: 's2' }),
      ep({ id: 'no-audio', audioUrl: null }),
    );
    const multi = await buildRssFeed(db, origin, mediaBase, media().bucket);
    expect([...multi.matchAll(/<item>[\s\S]*?<\/item>/g)]).toHaveLength(2);
    expect(multi).toContain(await artUrl(weirdId));
    expect(multi).not.toContain('/episodes/no-audio/art.jpg');

    for (const [audioUrl, base, key, url] of [
      ['/media/audio.mp3', mediaBase, 'audio.mp3', `${mediaBase}/audio.mp3`],
      [
        `${mediaBase}/audio.mp3?download=1&v=2`,
        mediaBase,
        'audio.mp3',
        `${mediaBase}/audio.mp3?download=1&amp;v=2`,
      ],
      [`${origin}/media/audio.mp3`, mediaBase, 'audio.mp3', `${mediaBase}/audio.mp3`],
      [
        'https://cdn.example.test/podcast/audio.mp3',
        'https://cdn.example.test/podcast/',
        'audio.mp3',
        'https://cdn.example.test/podcast/audio.mp3',
      ],
      ['/media/audio.mp3', '/media', 'audio.mp3', `${origin}/media/audio.mp3`],
      [
        '/media///external.test/audio.mp3',
        mediaBase,
        '//external.test/audio.mp3',
        `${mediaBase}///external.test/audio.mp3`,
      ],
      [`${mediaBase}/audio%20one.mp3`, mediaBase, 'audio one.mp3', `${mediaBase}/audio%20one.mp3`],
    ]) {
      catalogue(ep({ audioUrl }));
      const { bucket, head } = media();
      const xml = await buildRssFeed(db, origin, base, bucket);
      expect(head).toHaveBeenCalledExactlyOnceWith(key);
      expect(xml).toContain(`<enclosure url="${url}" length="12345" type="audio/mpeg" />`);
    }

    for (const bad of [
      null,
      '',
      '/images/x.png',
      'https://ext.test/a.mp3',
      'https://f.no.mt.evil.test/a.mp3',
      'https://f.no.mt@evil.test/a.mp3',
      'https://u:p@f.no.mt/a.mp3',
      'http://f.no.mt/a.mp3',
      'https://[invalid/a.mp3',
      '//f.no.mt/a.mp3',
      '/media/a.mp3#f',
      '/media/%ZZ.mp3',
      '/media/../a.mp3',
      'javascript:alert(1)',
    ]) {
      catalogue(ep({ audioUrl: bad }));
      const { bucket, head } = media();
      expect(await buildRssFeed(db, origin, mediaBase, bucket)).not.toContain('<item>');
      expect(head).not.toHaveBeenCalled();
    }
    catalogue(ep({ audioUrl: 'https://cdn.example.test/podcasts-other/audio.mp3' }));
    expect(await buildRssFeed(db, origin, 'https://cdn.example.test/podcasts', media().bucket)).not.toContain(
      '<item>',
    );

    catalogue(ep());
    expect(await buildRssFeed(db, origin, mediaBase)).not.toContain('<item>');
    const m0 = media();
    m0.head.mockResolvedValue(null);
    expect(await buildRssFeed(db, origin, mediaBase, m0.bucket)).not.toContain('<item>');
    m0.head.mockRejectedValue(new Error('R2 down'));
    await expect(buildRssFeed(db, origin, mediaBase, m0.bucket)).rejects.toThrow('R2 down');

    for (const sz of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])
      expect(await buildRssFeed(db, origin, mediaBase, media(sz).bucket)).not.toContain('<item>');
    for (const ct of ['image/png', 'text/html', 'application/octet-stream', 'video/mp4'])
      expect(await buildRssFeed(db, origin, mediaBase, media(10, ct).bucket)).not.toContain('<item>');
    for (const [u, ct] of [
      ['/media/audio.mp3', 'Audio/MPEG; charset=binary'],
      ['/media/audio.mp3?d=1', ''],
    ]) {
      catalogue(ep({ audioUrl: u }));
      expect(await buildRssFeed(db, origin, mediaBase, media(10, ct).bucket)).toContain('type="audio/mpeg"');
    }
    for (const ct of ['audio/wav', 'audio/x-wav', '']) {
      catalogue(ep({ audioUrl: '/media/audio.wav' }));
      expect(await buildRssFeed(db, origin, mediaBase, media(10, ct).bucket)).not.toContain('<item>');
    }
    catalogue(ep({ audioUrl: '/media/cover.png' }));
    expect(await buildRssFeed(db, origin, mediaBase, media(10, '').bucket)).not.toContain('<item>');

    for (const [dur, exp] of [
      [542.68, 543],
      [986.59, 987],
      [2259.39, 2259],
      [1.5, 2],
    ]) {
      catalogue(ep({ durationSeconds: dur }));
      expect(await buildRssFeed(db, origin, mediaBase, media().bucket)).toContain(
        `<itunes:duration>${exp}</itunes:duration>`,
      );
    }
    for (const dur of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      catalogue(ep({ durationSeconds: dur }));
      const xml = await buildRssFeed(db, origin, mediaBase, media().bucket);
      expect(xml).toContain('<item>');
      expect(xml).not.toContain('<itunes:duration>');
    }
    for (const bad of [{ publishedAt: null }, { publishedAt: 'bad' }, { title: ' ' }]) {
      catalogue(ep(bad));
      expect(await buildRssFeed(db, origin, mediaBase, media().bucket)).not.toContain('<item>');
    }
  });

  it('escapes HTML/CDATA, filters/orders category feeds, dedupes R2 lookups and validates GUID/limits', async () => {
    catalogue(
      ep({
        title: 'Title <&> "q"',
        summary: 'Summary ]]><injected /> & text',
        mentions: [{ name: 'N ]]><injected />', description: 'D <&>', url: 'https://e.test/?q=]]>&b=2' }],
      }),
    );
    const esc = await buildRssFeed(db, origin, mediaBase, media().bucket);
    expect(esc).not.toContain('<injected');
    expect(esc).toContain('<title>Title &lt;&amp;&gt; &quot;q&quot;</title>');
    expect(esc).toContain('<p>本期提到</p><ul>');

    catalogue(
      ep({
        id: 'e1',
        slug: 'newer',
        category: 'learning',
        title: 'Newer',
        episodeNumber: 1,
        publishedAt: '2026-04-20T08:00:00Z',
      }),
      ep({
        id: 'e2',
        slug: 'higher',
        category: 'learning',
        title: 'Higher',
        episodeNumber: 2,
        publishedAt: '2026-04-10T08:00:00Z',
      }),
      ep({ id: 'other', slug: 'o', category: 'manager-notes', title: 'Other' }),
      ep({ id: 'no-a', slug: 'na', category: 'learning', audioUrl: null }),
    );
    const siteXml = await buildRssFeed(db, origin, mediaBase, media().bucket);
    expect(siteXml.indexOf('Newer')).toBeLessThan(siteXml.indexOf('Higher'));
    const catXml = await buildCategoryRssFeed(db, origin, mediaBase, 'learning', '每日手冲', media().bucket);
    expect(catXml).toContain('<link>https://his.fm/episodes?category=learning</link>');
    expect(catXml).toContain('<title>每日手冲 · his.fm</title>');
    expect(catXml).not.toContain('text="每日手冲"');
    expect(catXml).not.toContain('Other');
    expect(catXml.indexOf('Higher')).toBeLessThan(catXml.indexOf('Newer'));

    catalogue(ep(), ep({ id: 'e2', slug: 's2', audioUrl: `${mediaBase}/audio.mp3` }));
    const shared = media();
    await buildRssFeed(db, origin, mediaBase, shared.bucket);
    expect(shared.head).toHaveBeenCalledExactlyOnceWith('audio.mp3');
    expect(query.mock.calls.every(([sql]) => !String(sql).includes('transcript'))).toBe(true);

    expect(podcastGuid('/feed.xml')).toBe('aaec6c4e-48bc-5668-9dbb-57d637222774');
    expect(podcastGuid('/feed.xml')).not.toBe(podcastGuid('/feeds/learning.xml'));
    expect(await buildRssFeed(db, 'https://hisfm.dev.hexly.ai', mediaBase, media().bucket)).toContain(
      `<podcast:guid>${podcastGuid('/feed.xml')}</podcast:guid>`,
    );
    catId = null;
    await expect(
      buildCategoryRssFeed(db, origin, mediaBase, 'learning', 'L', media().bucket),
    ).rejects.toMatchObject({ status: 503 });

    rows[0].guid = 'https://his.fm/episodes/old/old-slug';
    rows[0].slug = 'new-slug';
    expect(await buildRssFeed(db, origin, mediaBase, media().bucket)).toContain(
      '<guid isPermaLink="true">https://his.fm/episodes/old/old-slug</guid>',
    );
    rows[0].guid = 'urn:his.fm:episode:1';
    expect(await buildRssFeed(db, origin, mediaBase, media().bucket)).toContain(
      '<guid isPermaLink="false">urn:his.fm:episode:1</guid>',
    );

    catalogue(ep({ summary: '&😀'.repeat(3000) }));
    const capped =
      (await buildRssFeed(db, origin, mediaBase, media().bucket)).match(
        /<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/,
      )?.[1] ?? '';
    expect(capped.length).toBeLessThanOrEqual(8007);
    expect(capped).toMatch(/^<p>(?:&amp;😀)*(?:&amp;)?<\/p>$/);

    catalogue(
      ep({
        summary: '简介'.repeat(1000),
        mentions: Array.from({ length: 50 }, (_, i) => ({
          name: `L${i}`,
          description: '<&>'.repeat(150),
          url: 'https://e.test/p',
        })),
      }),
    );
    const rich =
      (await buildRssFeed(db, origin, mediaBase, media().bucket)).match(
        /<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/,
      )?.[1] ?? '';
    expect(rich.length).toBeLessThanOrEqual(10000);
    expect(rich).toContain('完整节目介绍与相关链接');
    expect(rich.match(/<li>/g)?.length).toBe(rich.match(/<\/li>/g)?.length);

    okQuery = false;
    await expect(buildRssFeed(db, origin, mediaBase, media().bucket)).rejects.toMatchObject({ status: 503 });
  });

  it('uses zero-R2 fast path for persisted immutable audio metadata and falls back on mismatch or mutable keys', async () => {
    const throwingHead = vi.fn(() => {
      throw new Error('R2 head should not be called');
    });
    const throwingBucket = { head: throwingHead } as unknown as R2Bucket;

    // Persisted MP3 metadata on immutable production key -> zero R2 HEAD calls
    catalogue(ep({ audioUrl: `${mediaBase}/productions/p1/audio-1-abc.mp3` }));
    rows[0].audioSizeBytes = 987654;
    rows[0].audioMimeType = 'audio/mpeg';
    rows[0].audioMetaUrl = `${mediaBase}/productions/p1/audio-1-abc.mp3`;
    const fastXml = await buildRssFeed(db, origin, mediaBase, throwingBucket);
    expect(throwingHead).not.toHaveBeenCalled();
    expect(fastXml).toContain(
      `<enclosure url="${mediaBase}/productions/p1/audio-1-abc.mp3" length="987654" type="audio/mpeg" />`,
    );

    // Persisted WAV metadata on immutable key -> excluded with zero R2 HEAD calls
    catalogue(ep({ audioUrl: `${mediaBase}/productions/p1/audio-1-abc.wav` }));
    rows[0].audioSizeBytes = 123456;
    rows[0].audioMimeType = 'audio/wav';
    rows[0].audioMetaUrl = `${mediaBase}/productions/p1/audio-1-abc.wav`;
    expect(await buildRssFeed(db, origin, mediaBase, throwingBucket)).not.toContain('<item>');
    expect(throwingHead).not.toHaveBeenCalled();

    // URL mismatch falls back to R2.head()
    catalogue(ep({ audioUrl: `${mediaBase}/productions/p1/audio-2-new.mp3` }));
    rows[0].audioSizeBytes = 987654;
    rows[0].audioMimeType = 'audio/mpeg';
    rows[0].audioMetaUrl = `${mediaBase}/productions/p1/audio-1-old.mp3`;
    const fallback = media(44444, 'audio/mpeg');
    const fbXml = await buildRssFeed(db, origin, mediaBase, fallback.bucket);
    expect(fallback.head).toHaveBeenCalledExactlyOnceWith('productions/p1/audio-2-new.mp3');
    expect(fbXml).toContain('length="44444"');

    // Mutable staging / voice-preview keys bypass persisted fast path and verify live
    for (const key of ['uploads/tmp-1.mp3', 'reference/voices/sample.mp3']) {
      catalogue(ep({ audioUrl: `${mediaBase}/${key}` }));
      rows[0].audioSizeBytes = 99999;
      rows[0].audioMimeType = 'audio/mpeg';
      rows[0].audioMetaUrl = `${mediaBase}/${key}`;
      const live = media(55555, 'audio/mpeg');
      const liveXml = await buildRssFeed(db, origin, mediaBase, live.bucket);
      expect(live.head).toHaveBeenCalledExactlyOnceWith(key);
      expect(liveXml).toContain('length="55555"');
    }
  });
});
