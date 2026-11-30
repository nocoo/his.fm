import { describe, expect, it } from 'vitest';
import { fixture, readyFixture } from '../../../tests/worker/production-fixture';
import type { Episode } from '../../shared/episode';
import { resolveEpisodePublishedAt } from '../../shared/production';
import { filterLibrary, programLibrary } from './model';

function episode(changes: Partial<Episode> = {}): Episode {
  return {
    id: 'episode',
    version: 1,
    title: 'Catalog record',
    slug: 'dinner-before-the-prompt',
    episodeNumber: 8,
    category: 'life',
    tags: ['tag'],
    mentions: [],
    seo: {},
    summary: 'Summary',
    transcript: '',
    lead: '',
    researchNote: '',
    credits: '',
    body: '',
    topics: [],
    coverUrl: '/media/cover.png',
    audioUrl: null,
    durationSeconds: 0,
    featured: false,
    status: 'draft',
    publishedAt: null,
    createdAt: '2026-09-25T00:00:00Z',
    updatedAt: '2026-09-25T00:00:00Z',
    ...changes,
  };
}
describe('unified program library', () => {
  it('deduplicates snapshots only by explicit production relation, never title, slug or episode number', () => {
    const production = fixture();
    const unrelated = episode({ title: production.title });
    const snapshot = episode({
      id: 'snapshot',
      sourceProductionId: production.id,
      status: 'published',
      publishedAt: '2026-09-25T00:00:00Z',
    });
    const rows = programLibrary([production], [unrelated, snapshot]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'episode:episode',
      href: '/admin/episodes/episode',
      status: 'draft',
    });
    expect(rows[1]).toMatchObject({
      id: 'production:production-test',
      status: 'published',
      publishedAt: '2026-09-25T00:00:00Z',
      snapshot,
      href: '/admin/productions/production-test',
    });
  });
  it('does not lose orphaned snapshots and never routes them to catalog CRUD', () => {
    expect(programLibrary([], [episode({ sourceProductionId: 'missing' })])[0].href).toBe(
      '/admin/productions/missing',
    );
  });
  it('represents draft, ready and published entries and preserves live editable values', () => {
    expect(programLibrary([fixture()], [])[0]).toMatchObject({
      status: 'draft',
      coverUrl: null,
      audioUrl: null,
      summary: fixture().intent,
    });
    expect(programLibrary([readyFixture()], [])[0]).toMatchObject({
      status: 'ready',
      summary: readyFixture().summary,
      coverUrl: 'https://f.no.mt/cover.png',
    });
    expect(programLibrary([], [episode({ status: 'published' })])[0].status).toBe('published');
    const publication = {
      platform: 'wechat' as const,
      url: 'https://mp.weixin.qq.com/s/test',
      publishedAt: '2026-09-25T00:00:00Z',
      confirmedAt: '2026-09-25T00:00:00Z',
      confirmedBy: 'editor',
      version: 1,
    };
    expect(programLibrary([fixture({ publications: [publication] })], [])[0].status).toBe('published');
  });
  it('orders unpublished entries first by updatedAt and published entries by publishedAt then episodeNumber', () => {
    const rows = programLibrary(
      [
        fixture({ id: 'draft-older', episodeNumber: 1, updatedAt: '2026-09-25T00:00:00Z' }),
        readyFixture({
          id: 'ready',
          episodeNumber: 9,
          category: 'manager-notes',
          updatedAt: '2026-09-26T00:00:00Z',
        }),
        fixture({
          id: 'pub-old-edited',
          episodeNumber: 2,
          updatedAt: '2026-10-10T00:00:00Z',
          publications: [
            {
              platform: 'site',
              url: '',
              publishedAt: '2026-09-01T00:00:00Z',
              confirmedAt: '2026-09-01T00:00:00Z',
              confirmedBy: 'editor',
              version: 1,
            },
          ],
        }),
      ],
      [
        episode({
          id: 'pub-newer',
          episodeNumber: 5,
          tags: ['KEYWORD'],
          status: 'published',
          publishedAt: '2026-09-20T00:00:00Z',
          updatedAt: '2026-09-20T00:00:00Z',
        }),
        episode({
          id: 'pub-same-day-higher',
          episodeNumber: 6,
          status: 'published',
          publishedAt: '2026-09-20T00:00:00Z',
          updatedAt: '2026-09-20T00:00:00Z',
        }),
        episode({
          id: 'draft-newer',
          episodeNumber: 10,
          status: 'draft',
          updatedAt: '2026-09-27T00:00:00Z',
        }),
      ],
    );
    expect(rows.map((row) => row.id)).toEqual([
      'episode:draft-newer',
      'production:ready',
      'production:draft-older',
      'episode:pub-same-day-higher',
      'episode:pub-newer',
      'production:pub-old-edited',
    ]);
    expect(filterLibrary(rows, ' keyword ', 'all', 'life')).toHaveLength(1);
    expect(filterLibrary(rows, '', 'ready', 'manager-notes').map((row) => row.id)).toEqual([
      'production:ready',
    ]);
    expect(filterLibrary(rows, 'missing', 'all', 'all')).toEqual([]);
    expect(filterLibrary(rows, '', 'all', 'all')).toEqual(rows);
  });
  it('breaks ties cleanly for unpublished and published entries with matching timestamps', () => {
    const rows = programLibrary(
      [
        fixture({ id: 'draft-a', episodeNumber: 1, updatedAt: '2026-09-25T00:00:00Z' }),
        fixture({ id: 'draft-b', episodeNumber: 3, updatedAt: '2026-09-25T00:00:00Z' }),
      ],
      [
        episode({
          id: 'pub-a',
          episodeNumber: 4,
          status: 'published',
          publishedAt: '2026-09-20T00:00:00Z',
          updatedAt: '2026-09-21T00:00:00Z',
        }),
        episode({
          id: 'pub-b',
          episodeNumber: 4,
          status: 'published',
          publishedAt: '2026-09-20T00:00:00Z',
          updatedAt: '2026-09-22T00:00:00Z',
        }),
      ],
    );
    expect(rows.map((row) => row.id)).toEqual([
      'production:draft-b',
      'production:draft-a',
      'episode:pub-b',
      'episode:pub-a',
    ]);
  });
  it('resolves publication timestamps preferring site or earliest external platform', () => {
    expect(resolveEpisodePublishedAt([])).toBeNull();
    expect(
      resolveEpisodePublishedAt([
        { platform: 'xiaoyuzhou', publishedAt: '2026-06-01T00:00:00Z' },
        { platform: 'site', publishedAt: '2026-03-01T00:00:00Z' },
        { platform: 'wechat', publishedAt: '2026-01-01T00:00:00Z' },
      ]),
    ).toBe('2026-03-01T00:00:00Z');
    expect(
      resolveEpisodePublishedAt([
        { platform: 'xiaoyuzhou', publishedAt: '2026-06-01T00:00:00Z' },
        { platform: 'wechat', publishedAt: '2026-02-01T00:00:00Z' },
      ]),
    ).toBe('2026-02-01T00:00:00Z');
  });
});
