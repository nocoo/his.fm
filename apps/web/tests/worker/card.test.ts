import { beforeEach, describe, expect, it, vi } from 'bun:test';
import { themes } from '../../src/brand/themes';
import { projectPublicEpisode } from '../../src/shared/episode';
import { getAppearance } from '../../worker/appearance';
import { buildEpisodeCard, parseEpisodePageUrl, routeEpisodeCard } from '../../worker/card';
import { getCategory } from '../../worker/categories';
import { getPublishedEpisodeWithAudioMeta, resolveCategoryAlias } from '../../worker/episodes';
import { enclosureForEpisode } from '../../worker/feed';
import { HttpError } from '../../worker/http';
import { episodeFixture } from './production-fixture';

vi.mock('../../worker/episodes', () => ({
  getPublishedEpisodeWithAudioMeta: vi.fn(),
  resolveCategoryAlias: vi.fn(),
}));
vi.mock('../../worker/appearance', () => ({ getAppearance: vi.fn() }));
vi.mock('../../worker/categories', () => ({ getCategory: vi.fn() }));
vi.mock('../../worker/feed', async (orig) => ({
  ...(await orig<typeof import('../../worker/feed')>()),
  enclosureForEpisode: vi.fn(),
}));

const origin = 'https://his.fm';
const mediaBase = 'https://f.no.mt';
const env = (bucket?: R2Bucket) =>
  ({ DB: {} as D1Database, MEDIA: bucket, MEDIA_BASE_URL: mediaBase }) as Env;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(resolveCategoryAlias).mockImplementation(async (_db, id) => id);
  vi.mocked(getAppearance).mockResolvedValue({ theme: 'interval', version: 1, updatedAt: '', updatedBy: '' });
  vi.mocked(getCategory).mockResolvedValue({
    id: 'manager-notes',
    name: '主理人手札',
    icon: 'book-open',
    color: 'slate',
    seo: {},
    version: 1,
    updatedAt: '',
    updatedBy: '',
  });
  vi.mocked(getPublishedEpisodeWithAudioMeta).mockImplementation(async () => ({
    episode: projectPublicEpisode(
      episodeFixture({
        id: 'episode-1',
        version: 3,
        slug: 'leave-a-note',
        episodeNumber: 3,
        title: '给明天留一张纸条',
        summary: '记录今天停下来的位置。',
        coverUrl: '/media/covers/note.webp',
        category: 'manager-notes',
        durationSeconds: 321,
        audioUrl: '/media/audio.mp3',
        publishedAt: '2026-01-15T08:00:00.000Z',
      }),
      origin,
    ),
    audioMeta: {
      audioSizeBytes: 2048,
      audioMimeType: 'audio/mpeg',
      audioMetaUrl: '/media/audio.mp3',
    },
  }));
  vi.mocked(enclosureForEpisode).mockResolvedValue({
    url: `${mediaBase}/audio.mp3`,
    length: 2048,
    type: 'audio/mpeg',
  });
});

describe('episode embed card', () => {
  it('parses canonical episode URLs and rejects invalid/foreign URLs', () => {
    for (const u of [
      'https://his.fm/episodes/manager-notes/leave-a-note/',
      'https://his.fm/episodes/manager-notes/leave-a-note?ref=blog#play',
    ])
      expect(parseEpisodePageUrl(u, origin)).toEqual({ category: 'manager-notes', slug: 'leave-a-note' });
    expect(
      parseEpisodePageUrl(
        'https://hisfm.dev.hexly.ai/episodes/learning/daily-brew',
        'https://hisfm.dev.hexly.ai',
      ),
    ).toEqual({
      category: 'learning',
      slug: 'daily-brew',
    });
    for (const u of [
      null,
      '',
      'not-a-url',
      'https://evil.test/episodes/a/b',
      'https://his.fm/about',
      'https://his.fm/episodes/only-one',
      'https://his.fm/episodes/BAD/slug',
    ])
      expect(parseEpisodePageUrl(u, origin)).toBeNull();
  });

  it('builds protocol v1 cards and handles GET/HEAD/OPTIONS/400/404', async () => {
    const built = await buildEpisodeCard(env({} as R2Bucket), origin, 'manager-notes', 'leave-a-note');
    expect(built).toMatchObject({
      v: 1,
      status: 'published',
      episode_label: '主理人手札 EP.03',
      duration: 321,
      audio: { url: `${mediaBase}/audio.mp3`, mime: 'audio/mpeg', bytes: 2048 },
      cover: {
        url: `${mediaBase}/covers/note.webp`,
        frame_svg: 'https://his.fm/brand/frames/interval.svg',
      },
      theme: { name: themes.interval.name, accent: themes.interval.palette[2] },
    });
    expect(((built?.cover as { sizes?: { width: number }[] }).sizes ?? []).map((s) => s.width)).toEqual([
      240, 480, 960,
    ]);
    expect(enclosureForEpisode).toHaveBeenCalledWith(
      expect.anything(),
      origin,
      mediaBase,
      expect.objectContaining({
        audioUrl: '/media/audio.mp3',
        audioSizeBytes: 2048,
        audioMimeType: 'audio/mpeg',
        audioMetaUrl: '/media/audio.mp3',
      }),
      expect.any(Map),
    );
    vi.mocked(enclosureForEpisode).mockResolvedValueOnce(null);
    expect(
      await buildEpisodeCard(env({} as R2Bucket), origin, 'manager-notes', 'leave-a-note'),
    ).not.toHaveProperty('audio');

    const cardUrl = 'https://his.fm/api/card?url=https://his.fm/episodes/manager-notes/leave-a-note';
    const get = await routeEpisodeCard(new Request(cardUrl), env());
    expect(get.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(get.headers.get('Cache-Control')).toBe('public, max-age=300, stale-while-revalidate=3600');
    expect(await get.json()).toMatchObject({ v: 1, status: 'published' });
    const head = await routeEpisodeCard(new Request(cardUrl, { method: 'HEAD' }), env());
    expect(await head.text()).toBe('');
    expect(
      (await routeEpisodeCard(new Request('https://his.fm/api/card', { method: 'OPTIONS' }), env())).status,
    ).toBe(204);
    expect((await routeEpisodeCard(new Request('https://his.fm/api/card'), env())).status).toBe(400);

    vi.mocked(getPublishedEpisodeWithAudioMeta).mockRejectedValue(new HttpError(404, '这期节目不存在'));
    expect(await buildEpisodeCard(env({} as R2Bucket), origin, 'manager-notes', 'missing')).toBeNull();
    const missing = await routeEpisodeCard(
      new Request('https://his.fm/api/card?url=https://his.fm/episodes/manager-notes/missing'),
      env(),
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ v: 1, status: 'not_found' });
  });
});
