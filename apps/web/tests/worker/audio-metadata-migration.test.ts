import { readdirSync, readFileSync } from 'node:fs';
import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it, vi } from 'bun:test';
import worker from '../../worker';
import { buildEpisodeCard } from '../../worker/card';
import { mutateEpisode } from '../../worker/episodes';
import { buildRssFeed } from '../../worker/feed';
import { publishProduction } from '../../worker/production';
import { human, readyFixture } from './production-fixture';
import { createTestMiniflare, defaultEpisodeInput, devLogin, origin } from './worker-fixture';

vi.mock('../../worker/episode-art-pregenerate', () => ({
  pregenerateEpisodeArt: vi.fn().mockResolvedValue(undefined),
}));
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const migrationDir = new URL('../../migrations/', import.meta.url);
const migrationFiles = readdirSync(migrationDir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

function execMigrationSql(db: D1Database, file: string) {
  const sql = readFileSync(new URL(file, migrationDir), 'utf8');
  return db.batch(
    sql
      .split(';')
      .filter((s) => s.trim())
      .map((s) => db.prepare(s)),
  );
}

describe('0031 migration backfill, zero-HEAD RSS/card, and optimistic-lock fences', () => {
  let mf: Miniflare;
  let env: Env;

  beforeAll(async () => {
    ({ miniflare: mf, env } = await createTestMiniflare('audio-meta-test', {
      dbName: 'audio-meta-test',
      mediaBaseUrl: 'https://f.no.mt',
    }));
  });

  afterAll(() => mf?.dispose());

  it('backfills only valid URL-matched immutable audio triples from 0030 to 0031', async () => {
    const { miniflare: migMf, env: migEnv } = await createTestMiniflare('mig-0031-test', {
      dbName: 'mig-0031-db',
      migrate: false,
    });
    try {
      const db = migEnv.DB;
      for (const file of migrationFiles.filter((f) => !f.startsWith('0031_'))) {
        await execMigrationSql(db, file);
      }

      const cases = [
        {
          id: 'ep-valid-mp3',
          prodId: 'p-valid-mp3',
          epUrl: 'https://f.no.mt/productions/p-valid-mp3/audio-1-a.mp3',
          data: {
            assets: {
              audio: {
                url: 'https://f.no.mt/productions/p-valid-mp3/audio-1-a.mp3',
                size: 123456,
                mimeType: 'audio/mpeg',
              },
            },
          },
        },
        {
          id: 'ep-valid-wav',
          prodId: 'p-valid-wav',
          epUrl: 'https://f.no.mt/productions/p-valid-wav/audio-1-b.wav',
          data: {
            assets: {
              audio: {
                url: 'https://f.no.mt/productions/p-valid-wav/audio-1-b.wav',
                size: 654321,
                mimeType: 'audio/wav',
              },
            },
          },
        },
        {
          id: 'ep-url-mismatch',
          prodId: 'p-url-mismatch',
          epUrl: 'https://f.no.mt/productions/p-url-mismatch/audio-new.mp3',
          data: {
            assets: {
              audio: {
                url: 'https://f.no.mt/productions/p-url-mismatch/audio-old.mp3',
                size: 99999,
                mimeType: 'audio/mpeg',
              },
            },
          },
        },
        {
          id: 'ep-bad-size-str',
          prodId: 'p-bad-size-str',
          epUrl: 'https://f.no.mt/productions/p-bad-size-str/audio.mp3',
          data: {
            assets: {
              audio: {
                url: 'https://f.no.mt/productions/p-bad-size-str/audio.mp3',
                size: '13x',
                mimeType: 'audio/mpeg',
              },
            },
          },
        },
        {
          id: 'ep-bad-size-float',
          prodId: 'p-bad-size-float',
          epUrl: 'https://f.no.mt/productions/p-bad-size-float/audio.mp3',
          data: {
            assets: {
              audio: {
                url: 'https://f.no.mt/productions/p-bad-size-float/audio.mp3',
                size: 3.9,
                mimeType: 'audio/mpeg',
              },
            },
          },
        },
        {
          id: 'ep-bad-mime',
          prodId: 'p-bad-mime',
          epUrl: 'https://f.no.mt/productions/p-bad-mime/audio.mp3',
          data: {
            assets: {
              audio: {
                url: 'https://f.no.mt/productions/p-bad-mime/audio.mp3',
                size: 5000,
                mimeType: 'application/octet-stream',
              },
            },
          },
        },
        {
          id: 'ep-mutable-upload',
          prodId: 'p-mutable-upload',
          epUrl: 'https://f.no.mt/uploads/staging.mp3',
          data: {
            assets: {
              audio: { url: 'https://f.no.mt/uploads/staging.mp3', size: 5000, mimeType: 'audio/mpeg' },
            },
          },
        },
        {
          id: 'ep-standalone',
          prodId: null,
          epUrl: 'https://f.no.mt/manual.mp3',
          data: null,
        },
      ];

      let num = 100;
      for (const c of cases) {
        num += 1;
        if (c.prodId && c.data) {
          await db
            .prepare(
              'INSERT INTO productions (id, version, stage, data, created_at, updated_at, write_id) VALUES (?, 1, ?, ?, ?, ?, ?)',
            )
            .bind(c.prodId, 'ready', JSON.stringify(c.data), 'now', 'now', `w-${num}`)
            .run();
        }
        await db
          .prepare(
            `INSERT INTO episodes (id, slug, episode_number, title, summary, transcript, cover_url, category, audio_url, status, published_at, created_at, updated_at, source_production_id)
             VALUES (?, ?, ?, 'T', 'S', '', '/images/episode-01.webp', 'life', ?, 'published', '2026-01-01T00:00:00Z', 'now', 'now', ?)`,
          )
          .bind(c.id, c.id, num, c.epUrl, c.prodId)
          .run();
      }

      const mig0031 = migrationFiles.find((f) => f.startsWith('0031_'));
      expect(mig0031).toBeDefined();
      await execMigrationSql(db, mig0031 as string);

      const { results } = await db
        .prepare(
          'SELECT id, audio_size_bytes AS size, audio_mime_type AS mime, audio_meta_url AS metaUrl FROM episodes ORDER BY id',
        )
        .all<{ id: string; size: number | null; mime: string | null; metaUrl: string | null }>();
      const byId = Object.fromEntries(results.map((r) => [r.id, r]));
      expect(byId['ep-valid-mp3']).toEqual({
        id: 'ep-valid-mp3',
        size: 123456,
        mime: 'audio/mpeg',
        metaUrl: 'https://f.no.mt/productions/p-valid-mp3/audio-1-a.mp3',
      });
      expect(byId['ep-valid-wav']).toEqual({
        id: 'ep-valid-wav',
        size: 654321,
        mime: 'audio/wav',
        metaUrl: 'https://f.no.mt/productions/p-valid-wav/audio-1-b.wav',
      });
      for (const skipped of [
        'ep-url-mismatch',
        'ep-bad-size-str',
        'ep-bad-size-float',
        'ep-bad-mime',
        'ep-mutable-upload',
        'ep-standalone',
      ]) {
        expect(byId[skipped], skipped).toEqual({ id: skipped, size: null, mime: null, metaUrl: null });
      }

      // Pending purge table exists and enforces PRIMARY KEY
      await db
        .prepare('INSERT INTO public_cache_pending_purges (tag, generation, failed_at) VALUES (?, ?, ?)')
        .bind('public-feed', 'g1', '2026-12-27T00:00:00Z')
        .run();
      const row = await db
        .prepare('SELECT tag, generation FROM public_cache_pending_purges WHERE tag = ?')
        .bind('public-feed')
        .first();
      expect(row).toEqual({ tag: 'public-feed', generation: 'g1' });
    } finally {
      await migMf.dispose();
    }
  });

  it('persists audio metadata on publication, serves RSS & card with zero R2 HEAD, hides internal fields, and fences 409 child writes', async () => {
    const mp3Prod = readyFixture({
      id: 'prod-zero-head',
      slug: 'zero-head-ep',
      episodeNumber: 42,
      assets: {
        cover: readyFixture().assets.cover,
        audio: {
          key: 'productions/prod-zero-head/audio-1-abc.mp3',
          url: 'https://f.no.mt/productions/prod-zero-head/audio-1-abc.mp3',
          mimeType: 'audio/mpeg',
          size: 777777,
          scriptVersion: 1,
          durationSeconds: 300,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
    });
    await env.DB.prepare(
      'INSERT INTO productions (id, version, stage, data, created_at, updated_at, write_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(
        mp3Prod.id,
        mp3Prod.version,
        mp3Prod.stage,
        JSON.stringify(mp3Prod),
        mp3Prod.createdAt,
        mp3Prod.updatedAt,
        'w-init',
      )
      .run();

    await publishProduction(
      env.DB,
      mp3Prod,
      { platform: 'site', version: mp3Prod.version, publishedAt: '2026-06-01T08:00:00.000Z' },
      human,
    );

    const throwingBucket = {
      head: vi.fn(() => {
        throw new Error('Unexpected R2 HEAD');
      }),
    } as unknown as R2Bucket;
    const xml = await buildRssFeed(env.DB, 'https://his.fm', 'https://f.no.mt', throwingBucket);
    expect(xml).toContain('length="777777"');
    expect(throwingBucket.head).not.toHaveBeenCalled();

    const card = await buildEpisodeCard(
      { ...env, MEDIA: throwingBucket },
      'https://his.fm',
      mp3Prod.category,
      mp3Prod.slug,
    );
    expect(card?.audio).toEqual({
      url: 'https://f.no.mt/productions/prod-zero-head/audio-1-abc.mp3',
      mime: 'audio/mpeg',
      bytes: 777777,
    });
    expect(throwingBucket.head).not.toHaveBeenCalled();

    // Verify internal columns never leak on public API, SSR HTML, or admin API
    const cookie = await devLogin(env);
    for (const path of [
      '/api/episodes',
      `/api/episodes/${mp3Prod.category}/${mp3Prod.slug}`,
      `/episodes/${mp3Prod.category}/${mp3Prod.slug}`,
      '/admin/api/episodes',
    ]) {
      const text = await (
        await worker.fetch(new Request(`${origin}${path}`, { headers: { Cookie: cookie } }), env)
      ).text();
      for (const secretKey of ['audioSizeBytes', 'audioMimeType', 'audioMetaUrl', 'audio_size_bytes']) {
        expect(text, `${path} leaked ${secretKey}`).not.toContain(secretKey);
      }
    }

    // Optimistic lock 409 on standalone episode PUT leaves episode_topics & episode_mentions untouched
    await env.MEDIA.put('productions/manual/ep.mp3', new Uint8Array([1, 2, 3, 4, 5]), {
      httpMetadata: { contentType: 'audio/mpeg' },
    });
    const createdRes = await mutateEpisode(
      new Request(`${origin}/admin/api/episodes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...defaultEpisodeInput,
          slug: 'fence-test',
          episodeNumber: 88,
          audioUrl: 'https://f.no.mt/productions/manual/ep.mp3',
          topics: [{ title: '原主题', detail: '说明', sourceUrls: [] }],
          mentions: [{ name: '原来源', description: '说明' }],
        }),
      }),
      env.DB,
      human,
      undefined,
      { bucket: env.MEDIA, origin, mediaBase: 'https://f.no.mt' },
    );
    const created = ((await createdRes.json()) as { episode: { id: string; version: number } }).episode;
    await expect(
      mutateEpisode(
        new Request(`${origin}/admin/api/episodes/${created.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...defaultEpisodeInput,
            slug: 'fence-test',
            episodeNumber: 88,
            version: 999,
            topics: [{ title: '冲突主题', detail: '不应写入', sourceUrls: [] }],
            mentions: [{ name: '冲突来源', description: '不应写入' }],
          }),
        }),
        env.DB,
        human,
        created.id,
        { bucket: env.MEDIA, origin, mediaBase: 'https://f.no.mt' },
      ),
    ).rejects.toMatchObject({ status: 409 });
    const topicsAfter = (
      await env.DB.prepare('SELECT title FROM episode_topics WHERE episode_id = ?').bind(created.id).all()
    ).results;
    const mentionsAfter = (
      await env.DB.prepare('SELECT name FROM episode_mentions WHERE episode_id = ?').bind(created.id).all()
    ).results;
    expect(topicsAfter).toEqual([{ title: '原主题' }]);
    expect(mentionsAfter).toEqual([{ name: '原来源' }]);

    // Concurrent publishProduction 409 also preserves existing snapshot topics & mentions
    await expect(
      publishProduction(
        env.DB,
        mp3Prod,
        { platform: 'site', version: mp3Prod.version, publishedAt: '2026-06-02T08:00:00.000Z' },
        human,
      ),
    ).rejects.toMatchObject({ status: 409 });
    const linked = await env.DB.prepare('SELECT id FROM episodes WHERE source_production_id = ?')
      .bind(mp3Prod.id)
      .first<{ id: string }>();
    const linkedTopics = (
      await env.DB.prepare('SELECT title FROM episode_topics WHERE episode_id = ? ORDER BY position')
        .bind(linked?.id)
        .all()
    ).results;
    expect(linkedTopics).toHaveLength(mp3Prod.topics.length);
  });
});
