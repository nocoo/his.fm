import type { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { artLocation } from '../../src/shared/episode-art';
import type { StorageCleanupResult, StoragePage } from '../../src/shared/storage';
import worker from '../../worker';
import { artRecords } from '../../worker/episode-art-cache';
import { runStorageGc, STORAGE_GC_GRACE_MS, STORAGE_RETENTION_MS } from '../../worker/storage';
import { readyFixture } from './production-fixture';
import { agedEnv, clearBucket, createTestMiniflare, devLogin, origin } from './worker-fixture';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let mf: Miniflare;
let env: Env;
let cookie = '';

const call = (path = '', init: RequestInit = {}, bindings = env) =>
  worker.fetch(
    new Request(`${origin}/admin/api/storage${path}`, {
      ...init,
      headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', ...init.headers },
    }),
    bindings,
  );
const scan = async (bindings = env): Promise<StoragePage> => {
  const res = await call('', {}, bindings);
  expect(res.status).toBe(200);
  return res.json();
};
const put = (key: string, type?: string) =>
  env.MEDIA.put(key, '0123456789', { httpMetadata: type ? { contentType: type } : undefined });
const remove = async (items: { key: string; version: string }[], bindings = agedEnv(env)) => {
  const res = await call('/cleanup', { method: 'POST', body: JSON.stringify({ items }) }, bindings);
  expect(res.status).toBe(200);
  return ((await res.json()) as StorageCleanupResult).results;
};
async function seedArtworkFixtures() {
  const p = readyFixture();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO productions VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
      p.id,
      p.version,
      p.stage,
      JSON.stringify(p),
      p.createdAt,
      p.updatedAt,
      crypto.randomUUID(),
    ),
    env.DB.prepare(
      `INSERT INTO episodes (id, slug, episode_number, title, summary, transcript, cover_url, category, status, created_at, updated_at)
       VALUES ('art-episode', 'art-episode', 1, '当前节目', '', '', '/images/episode-01.webp', 'life', 'draft', 'now', 'now')`,
    ),
  ]);
  return artRecords(env.DB);
}

beforeAll(async () => {
  ({ miniflare: mf, env } = await createTestMiniflare('storage-test'));
}, 30_000);
beforeEach(async () => {
  await env.DB.batch([
    ...[
      'media_provenance',
      'episodes',
      'productions',
      'episode_number_claims',
      'channel_profile',
      'storage_gc_queue',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("UPDATE site_seo SET data = '{}' WHERE id = 1"),
    env.DB.prepare("UPDATE categories SET seo = '{}', prompt_slots = NULL, prompt_slots_version = 0"),
    env.DB.prepare("UPDATE site_appearance SET theme = 'stillwood', version = 1"),
  ]);
  await clearBucket(env.MEDIA);
  cookie = await devLogin(env);
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => mf.dispose());

describe('owner R2 inventory, references, cleanup, streaming and GC', () => {
  it('protects persisted assets, prose links, SEO images, brand/voice assets and cleans stale objects', async () => {
    const p = readyFixture({ seo: { ogImageUrl: '/media/uploads/production-og.png' } });
    p.sources = [
      {
        id: 'source-1',
        type: 'text',
        title: '素材',
        content:
          '[图](https://f.no.mt/source%20image.webp?x=1)。 https://other.test/not-ours.wav https://f.no.mt/%ZZ',
      },
    ];
    await env.DB.batch([
      env.DB.prepare('INSERT INTO productions VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
        p.id,
        1,
        'ready',
        JSON.stringify(p),
        p.createdAt,
        p.updatedAt,
        crypto.randomUUID(),
      ),
      env.DB.prepare("INSERT INTO media_provenance VALUES ('settings', ?)").bind(
        JSON.stringify({ intro: { key: 'bumper-current.wav' }, outro: null }),
      ),
      env.DB.prepare("INSERT INTO media_provenance VALUES ('active', ?)").bind(
        JSON.stringify({ jobId: 'active', introKey: 'bumper-active.wav', outroKey: null }),
      ),
      env.DB.prepare(
        `INSERT INTO channel_profile (id, version, updated_at, updated_by, prompt_slots, prompt_slots_version)
         VALUES (1, 1, 'now', 'owner', ?, 1)`,
      ).bind(
        JSON.stringify([
          {
            id: 'positioning',
            title: '定位',
            body: '封面：/images/episode-01.webp，备用：https://f.no.mt/channel.webp',
            order: 0,
            enabled: true,
            mode: 'override',
            version: 1,
            updatedAt: 'now',
            updatedBy: 'owner',
          },
        ]),
      ),
      env.DB.prepare('UPDATE site_seo SET data = ? WHERE id = 1').bind(
        JSON.stringify({
          defaultOgImageUrl: 'https://f.no.mt/uploads/site-og.png',
          podcastCoverUrl: '/media/uploads/site-cover.png',
          overrides: { ogImageUrl: 'https://his.fm/media/uploads/site-override.png' },
        }),
      ),
      env.DB.prepare('UPDATE categories SET seo = ? WHERE id = ?').bind(
        JSON.stringify({ ogImageUrl: 'https://f.no.mt/uploads/category-og.png' }),
        'life',
      ),
      env.DB.prepare(
        `INSERT INTO episodes (id, slug, episode_number, title, summary, transcript, lead, cover_url, category, seo, status, created_at, updated_at)
         VALUES ('ep', 'ep', 1, '目录', '', '/media/transcript.wav', 'https://his.fm/media/notes.wav', 'https://f.no.mt/published.webp', 'life', ?, 'draft', 'now', 'now')`,
      ).bind(
        JSON.stringify({ ogImageUrl: '/media/uploads/ep-og.png?v=2', description: '图 /images/ref.webp#p' }),
      ),
      env.DB.prepare(
        'INSERT INTO episode_mentions (episode_id, position, name, description, url) VALUES (?, 1, ?, ?, ?)',
      ).bind('ep', '来源', '提及', 'https://f.no.mt/uploads/mention.png'),
      env.DB.prepare(
        'INSERT INTO episode_topics (episode_id, position, title, detail, source_urls) VALUES (?, 1, ?, ?, ?)',
      ).bind('ep', '听点', '正文', JSON.stringify(['https://f.no.mt/uploads/topic.png'])),
    ]);
    const referenced = [
      'cover.png',
      'audio.wav',
      'source image.webp',
      'channel.webp',
      'published.webp',
      'transcript.wav',
      'notes.wav',
      'bumper-current.wav',
      'bumper-active.wav',
      'images/episode-01.webp',
      'images/ref.webp',
      'uploads/production-og.png',
      'uploads/site-og.png',
      'uploads/site-cover.png',
      'uploads/site-override.png',
      'uploads/category-og.png',
      'uploads/ep-og.png',
      'uploads/mention.png',
      'uploads/topic.png',
    ];
    const protectedKeys = ['images/hero-retina-20260926-1752.webp', 'reference/voices/gemini-Kore.mp3'];
    const unused = ['images/hero.webp', 'reference/voices/Kore.wav', 'not-ours.wav', 'unused.mp4'];
    await Promise.all([...referenced, ...protectedKeys, ...unused].map((k) => put(k)));
    const objects = (await scan(agedEnv(env))).objects;
    const states = Object.fromEntries(objects.map((o) => [o.key, o.state]));
    for (const k of referenced) expect(states[k], k).toBe('referenced');
    for (const k of protectedKeys) expect(states[k], k).toBe('protected');
    for (const k of unused) expect(states[k], k).toBe('unused');
    const keep = objects.filter((o) => o.state !== 'unused');
    expect(
      (await remove(keep.map(({ key, version }) => ({ key, version })))).every((r) => r.status === 'skipped'),
    ).toBe(true);
  });

  it('protects current rendered art prefixes across sizes/themes and revalidates before cleanup', async () => {
    const records = await seedArtworkFixtures();
    const current = [
      ...(await Promise.all(
        records.flatMap((r) => [1400, 3000].map(async (s) => (await artLocation(r, 'stillwood', s)).key)),
      )),
      ...(await Promise.all(records.map(async (r) => (await artLocation(r, null)).key))),
    ];
    const stale = [
      ...(await Promise.all(records.map(async (r) => (await artLocation(r, 'interval')).key))),
      'rendered/episodes/deleted/art/stillwood/old/1400.jpg',
    ];
    await Promise.all([...current, ...stale].map((k) => put(k, 'image/jpeg')));
    const objects = (await scan(agedEnv(env))).objects;
    const results = await remove(objects.map(({ key, version }) => ({ key, version })));
    for (const k of current) expect(results.find((r) => r.key === k)?.status).toBe('skipped');
    for (const k of stale) expect(results.find((r) => r.key === k)?.status).toBe('deleted');
    // Theme switch makes old square art deletable while keeping share art protected
    await env.DB.prepare("UPDATE site_appearance SET theme = 'interval'").run();
    const afterTheme = await remove(
      (await scan(agedEnv(env))).objects.map(({ key, version }) => ({ key, version })),
    );
    expect(afterTheme.filter((r) => r.status === 'deleted').length).toBeGreaterThan(0);
    expect(afterTheme.filter((r) => r.status === 'skipped').length).toBe(records.length);
  });

  it('handles single-object DELETE, newly saved references, replacements, failures and pagination', async () => {
    const fresh = await put('fresh.wav', 'audio/wav');
    expect((await scan()).objects[0]).toMatchObject({ state: 'recent', kind: 'audio' });
    expect((await remove([{ key: fresh.key, version: fresh.version }], env))[0].status).toBe('skipped');
    const delObj = await put('rendered/deleted/old.jpg', 'image/jpeg');
    expect((await call('/object', { method: 'DELETE' })).status).toBe(400);
    const delRes = await call(
      `/object?key=${encodeURIComponent(delObj.key)}&version=${encodeURIComponent(delObj.version)}`,
      { method: 'DELETE' },
      agedEnv(env),
    );
    expect(await delRes.json()).toEqual({
      results: [{ key: delObj.key, status: 'deleted', reason: '已删除', bytes: 10 }],
    });
    const [used, replaced, gone, failed, disposable] = await Promise.all([
      put('new-ref.wav'),
      put('replaced.png'),
      put('gone.mp4'),
      put('failed.mp4'),
      put('disposable.mp4'),
    ]);
    const items = [used, replaced, gone, failed, disposable].map(({ key, version }) => ({ key, version }));
    await env.DB.prepare('UPDATE site_seo SET data = ? WHERE id = 1')
      .bind(JSON.stringify({ defaultOgImageUrl: `https://f.no.mt/${used.key}` }))
      .run();
    await put(replaced.key);
    await env.MEDIA.delete(gone.key);
    const bindings = agedEnv(env);
    const origDelete = bindings.MEDIA.delete;
    bindings.MEDIA.delete = async (key) => {
      if (key === failed.key) throw new Error('R2 error');
      await origDelete(key);
    };
    const results = await remove([...items, items[4]], bindings);
    expect(results.map((r) => r.status)).toEqual(['skipped', 'skipped', 'skipped', 'failed', 'deleted']);
    // Pagination > 200 items
    await Promise.all(Array.from({ length: 202 }, (_, i) => put(`files/${i}.webp`, 'image/webp')));
    let page = await scan();
    const keys = page.objects.map((o) => o.key);
    expect(page.cursor).toBeTruthy();
    while (page.cursor) {
      page = (await (await call(`?cursor=${encodeURIComponent(page.cursor)}`)).json()) as StoragePage;
      keys.push(...page.objects.map((o) => o.key));
    }
    expect(new Set(keys).size).toBeGreaterThanOrEqual(202);
  });

  it('fails closed on unavailable/partial reference reads and validates auth/methods/bounds', async () => {
    await seedArtworkFixtures();
    const object = await put('rendered/unused/old.jpg', 'image/jpeg');
    const itemBody = JSON.stringify({ items: [{ key: object.key, version: object.version }] });
    for (const resource of ['episodes', 'productions', 'appearance'] as const) {
      const bindings = {
        ...agedEnv(env),
        DB: {
          batch: env.DB.batch.bind(env.DB),
          prepare: (sql: string) => {
            if (resource === 'appearance' && sql.startsWith('SELECT theme, version'))
              return { first: async () => null } as unknown as D1PreparedStatement;
            if (
              (resource === 'episodes' && sql.startsWith('SELECT e.id, e.title')) ||
              (resource === 'productions' && sql.startsWith('SELECT p.data, c.name'))
            )
              return { all: async () => ({ success: false, results: [] }) } as unknown as D1PreparedStatement;
            return env.DB.prepare(sql);
          },
        } as unknown as D1Database,
      };
      expect((await call('', {}, bindings)).status).toBe(503);
      expect((await call('/cleanup', { method: 'POST', body: itemBody }, bindings)).status).toBe(503);
    }
    // Partial batch failure -> 503; mid-cleanup partial failure -> failed item
    const partialBatch = {
      ...agedEnv(env),
      DB: {
        prepare: env.DB.prepare.bind(env.DB),
        batch: async (stmts: D1PreparedStatement[]) =>
          (await env.DB.batch(stmts)).map((r, i, a) => (i === a.length - 1 ? { ...r, success: false } : r)),
      } as unknown as D1Database,
    };
    expect((await call('', {}, partialBatch)).status).toBe(503);
    let reads = 0;
    const midFail = {
      ...agedEnv(env),
      DB: {
        batch: env.DB.batch.bind(env.DB),
        prepare: (sql: string) =>
          sql.startsWith('SELECT p.data, c.name') && ++reads > 1
            ? ({ all: async () => ({ success: false, results: [] }) } as unknown as D1PreparedStatement)
            : env.DB.prepare(sql),
      } as unknown as D1Database,
    };
    expect(await remove([{ key: object.key, version: object.version }], midFail)).toEqual([
      expect.objectContaining({ status: 'failed', bytes: 0 }),
    ]);
    // Auth, same-origin, methods, bounds
    expect((await call('', { headers: { Cookie: '' } })).status).toBe(401);
    expect(
      (await call('/cleanup', { method: 'POST', headers: { Origin: 'https://other.test' } })).status,
    ).toBe(403);
    for (const [p, m, s] of [
      ['', 'PUT', 405],
      ['', 'POST', 415],
      ['?unexpected=1', 'POST', 400],
      ['?key=bad%20key&extra=1', 'POST', 400],
      ['/cleanup', 'GET', 405],
      ['/object', 'PUT', 405],
      ['/missing', 'GET', 404],
      ['/object', 'GET', 400],
      ['/object?key=missing', 'GET', 404],
      [`?cursor=${'x'.repeat(4097)}`, 'GET', 400],
    ] as const)
      expect((await call(p, { method: m })).status, `${m} ${p}`).toBe(s);
    for (const items of [
      [],
      [{ key: '', version: 'x' }],
      Array.from({ length: 51 }, () => ({ key: 'x', version: 'v' })),
    ])
      expect((await call('/cleanup', { method: 'POST', body: JSON.stringify({ items }) })).status).toBe(400);
  });

  it('streams previews with Range/If-Range/HEAD/416/409 and forces attachment for unsafe formats', async () => {
    const obj = await put('声音 & image.wav', 'audio/wav');
    const p = `/object?key=${encodeURIComponent(obj.key)}`;
    const full = await call(p);
    expect(full.headers.get('Content-Disposition')).toContain('inline');
    expect(await full.text()).toBe('0123456789');
    expect(await (await call(p, { method: 'HEAD', headers: { Range: 'bytes=2-4' } })).text()).toBe('');
    for (const [range, expected, cr] of [
      ['bytes=2-4', '234', 'bytes 2-4/10'],
      ['bytes=8-', '89', 'bytes 8-9/10'],
      ['bytes=-3', '789', 'bytes 7-9/10'],
    ]) {
      const r = await call(p, { headers: { Range: range, 'If-Range': obj.httpEtag } });
      expect(r.status).toBe(206);
      expect(r.headers.get('Content-Range')).toBe(cr);
      expect(await r.text()).toBe(expected);
    }
    expect((await call(p, { headers: { Range: 'bytes=0-2', 'If-Range': '"bad"' } })).status).toBe(200);
    for (const range of ['nonsense', 'bytes=-', 'bytes=30-', 'bytes=8-2'])
      expect((await call(p, { headers: { Range: range } })).status).toBe(416);
    await Promise.all([put('unsafe.svg', 'image/svg+xml'), put('unknown')]);
    for (const k of ['unsafe.svg', 'unknown']) {
      const r = await call(`/object?key=${k}`);
      expect(r.headers.get('Content-Type')).toBe('application/octet-stream');
      expect(r.headers.get('Content-Disposition')).toContain('attachment');
      await r.body?.cancel();
    }
    const stale = {
      ...env,
      MEDIA: { head: env.MEDIA.head.bind(env.MEDIA), get: async () => null } as unknown as R2Bucket,
    };
    expect((await call(p, {}, stale)).status).toBe(409);
  });

  it('runs scheduled soft-retention GC with 24h uploads, 7-day grace queue, revivals and maxDeletes', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const day0 = Date.parse('2026-11-01T03:00:00.000Z');
    const [oldUp, freshUp, detached, revived, brand] = await Promise.all([
      put('uploads/old.png', 'image/png'),
      put('uploads/fresh.png', 'image/png'),
      put('productions/p1/audio-1.mp3', 'audio/mpeg'),
      put('productions/p1/audio-2.mp3', 'audio/mpeg'),
      put('images/hero-retina-20260926-1752.webp', 'image/webp'),
    ]);
    await env.DB.prepare('INSERT INTO storage_gc_queue (key, first_unreferenced_at) VALUES (?, ?)')
      .bind('already-gone.wav', new Date(day0 - STORAGE_GC_GRACE_MS).toISOString())
      .run();
    const times: Record<string, number> = { [freshUp.key]: day0 - 1000 };
    const timed: Env = {
      ...env,
      MEDIA: {
        head: async (k: string) => {
          const o = await env.MEDIA.head(k);
          return o ? { ...o, uploaded: new Date(times[k] ?? day0 - 2 * STORAGE_RETENTION_MS) } : null;
        },
        list: async (opts?: R2ListOptions) => {
          const pg = await env.MEDIA.list(opts);
          return {
            ...pg,
            objects: pg.objects.map((o) => ({
              ...o,
              uploaded: new Date(times[o.key] ?? day0 - 2 * STORAGE_RETENTION_MS),
            })),
          };
        },
        delete: (k: string | string[]) => env.MEDIA.delete(k),
      } as R2Bucket,
    };
    expect(await runStorageGc(timed, { nowMs: day0 })).toEqual({
      scanned: 5,
      enqueued: 2,
      dequeued: 1,
      deleted: 1,
      deletedBytes: 10,
      skipped: 0,
      failed: 0,
    });
    expect(await env.MEDIA.head(oldUp.key)).toBeNull();
    expect(await env.MEDIA.head(brand.key)).not.toBeNull();
    expect((await scan(timed)).objects.find((o) => o.key === detached.key)?.purgeAfter).toBe(
      new Date(day0 + STORAGE_GC_GRACE_MS).toISOString(),
    );
    await env.DB.prepare("INSERT INTO media_provenance VALUES ('revived', ?)")
      .bind(JSON.stringify({ key: revived.key }))
      .run();
    const mid = await runStorageGc(timed, { nowMs: day0 + 3 * 86_400_000 });
    expect(mid).toMatchObject({ dequeued: 1, deleted: 1 });
    expect(await env.MEDIA.head(freshUp.key)).toBeNull();
    const fin = await runStorageGc(timed, { nowMs: day0 + STORAGE_GC_GRACE_MS });
    expect(fin).toMatchObject({ deleted: 1, deletedBytes: 10 });
    expect(await env.MEDIA.head(detached.key)).toBeNull();
    expect(await env.MEDIA.head(revived.key)).not.toBeNull();

    // Revalidation skip, delete failure, maxDeletes and scheduled env gate
    const dueIso = new Date(day0 - STORAGE_GC_GRACE_MS - 1000).toISOString();
    const [skipObj, failObj, deferObj] = await Promise.all([
      put('p2/01.mp3', 'audio/mpeg'),
      put('p2/02.mp3', 'audio/mpeg'),
      put('p2/03.mp3', 'audio/mpeg'),
    ]);
    await env.DB.batch(
      [skipObj, failObj, deferObj].map((o) =>
        env.DB.prepare('INSERT INTO storage_gc_queue (key, first_unreferenced_at) VALUES (?, ?)').bind(
          o.key,
          dueIso,
        ),
      ),
    );
    const b = agedEnv(env);
    const origHead = b.MEDIA.head;
    const origDel = b.MEDIA.delete;
    b.MEDIA.head = async (k: string) => (k === skipObj.key ? null : origHead(k));
    b.MEDIA.delete = async (k: string | string[]) => {
      if (k === failObj.key) throw new Error('boom');
      return origDel(k);
    };
    expect(await runStorageGc(b, { nowMs: day0, maxDeletes: 2 })).toMatchObject({
      skipped: 1,
      failed: 1,
      deleted: 0,
    });
    await worker.scheduled({} as ScheduledController, { ...b, ENVIRONMENT: 'local' });
    expect(await env.MEDIA.head(deferObj.key)).not.toBeNull();
    await worker.scheduled({} as ScheduledController, { ...agedEnv(env), ENVIRONMENT: 'production' });
    expect(await env.MEDIA.head(deferObj.key)).toBeNull();
  });
});
