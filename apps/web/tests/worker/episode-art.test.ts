import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'bun:test';
import { coverLayouts } from '../../src/shared/cover-composition';
import { type Episode, projectPublicEpisode } from '../../src/shared/episode';
import { type ArtRecord, artLocation, artVersion, withShareArtwork } from '../../src/shared/episode-art';
import type { Production } from '../../src/shared/production';
import worker from '../../worker';
import { renderCoverJpeg } from '../../worker/cover-raster';
import { artRecords, currentArtPrefixes, ensureEpisodeArt, routeEpisodeArt } from '../../worker/episode-art';
import * as pregeneration from '../../worker/episode-art-pregenerate';
import { HttpError } from '../../worker/http';
import { routeManagement } from '../../worker/management';
import { cacheablePublicRequest } from '../../worker/public-cache';
import { fixture, human, readyFixture } from './production-fixture';
import { putR2Fixture } from './r2-fixtures';
import {
  type AssetOverride,
  clearBucket,
  createTestMiniflare,
  createTinyWebp,
  defaultEpisodeInput,
  devLogin,
  origin as devOrigin,
  makeMockJpeg,
  mintAgentToken,
} from './worker-fixture';

vi.mock('../../worker/cover-raster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../worker/cover-raster')>()),
  renderCoverJpeg: vi.fn(),
  renderCoverPng: vi.fn(),
}));
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const origin = 'https://his.fm';
const coverKey = 'productions/one/cover.webp';
let mf: Miniflare;
let env: Env;
let assetOverrides: Map<string, AssetOverride>;
let assetReads: string[];
let tinyWebp: Buffer;

const artReq = (kind = 'art', query = '', method = 'GET', id = 'one') =>
  new Request(`${origin}/episodes/${id}/${kind}.jpg${query}`, { method });

async function callArt(kind: 'art' | 'share' = 'art', query = '', method = 'GET', bindings = env) {
  const res = await routeEpisodeArt(artReq(kind, query, method), bindings, 'one', kind);
  return res.status === 302
    ? routeEpisodeArt(
        new Request(new URL(res.headers.get('Location') ?? '', origin), { method }),
        bindings,
        'one',
        kind,
      )
    : res;
}

function mockRenderJpeg(size = 1024) {
  return vi
    .mocked(renderCoverJpeg)
    .mockReset()
    .mockImplementation(async (svg) => {
      const digest = createHash('sha256').update(svg).digest();
      const out = makeMockJpeg(size);
      out.set(digest.subarray(0, Math.min(digest.length, out.length - 4)), 2);
      return out;
    });
}

async function insertProd(p: Production) {
  await env.DB.prepare('INSERT INTO productions VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(p.id, p.version, p.stage, JSON.stringify(p), p.createdAt, p.updatedAt, crypto.randomUUID())
    .run();
}

beforeAll(async () => {
  tinyWebp = await createTinyWebp();
  ({
    miniflare: mf,
    env,
    assetOverrides,
    assetReads,
  } = await createTestMiniflare('episode-art-test', {
    r2Fixture: true,
    images: 'stub',
    publicAssets: true,
    environment: 'production',
    mediaBaseUrl: 'https://f.no.mt',
  }));
});

beforeEach(async () => {
  await clearBucket(env.MEDIA, 'rendered/');
  assetOverrides.clear();
  assetReads.length = 0;
  await env.DB.batch([
    ...['episodes', 'productions', 'episode_number_claims', 'agent_tokens', 'local_sessions'].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
    env.DB.prepare("UPDATE site_appearance SET theme = 'stillwood', version = 1"),
    env.DB.prepare("UPDATE categories SET name = '生活', version = 1 WHERE id = 'life'"),
    env.DB.prepare(
      `INSERT INTO episodes (id, slug, episode_number, title, summary, transcript, cover_url, category, status, published_at, created_at, updated_at)
       VALUES ('one', 'one', 1, '下班后，慢慢来', '', '', ?, 'life', 'published', '2020-01-01T00:00:00.000Z', 'now', 'now')`,
    ).bind(`https://f.no.mt/${coverKey}`),
  ]);
  await putR2Fixture(mf, coverKey, tinyWebp);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => mf.dispose());

describe('episode art descriptors, cache prefixes and routing', () => {
  it('hashes square and share descriptors, versions share OG URLs and resolves current prefixes', async () => {
    const rec: ArtRecord = {
      id: 'episode /一',
      title: '今晚先吃饭',
      episodeNumber: 8,
      coverUrl: 'https://f.no.mt/cover.png',
      categoryName: '生活',
      resource: 'episodes',
    };
    const expected = createHash('sha256')
      .update(
        JSON.stringify([
          'jpeg-v1',
          rec.coverUrl,
          'stillwood',
          rec.title,
          8,
          '生活',
          coverLayouts.stillwood.frameDigest,
        ]),
      )
      .digest('hex');
    expect(await artVersion(rec, 'stillwood')).toBe(expected);
    expect(await artVersion({ ...rec, title: '改标题' }, 'stillwood')).not.toBe(expected);
    expect(await artVersion({ ...rec, title: '改标题' }, null)).toBe(await artVersion(rec, null));
    const sq = await artLocation(rec, 'stillwood', 3000);
    expect(sq.key).toBe(`rendered/art/stillwood/${sq.version}/3000.jpg`);
    expect(sq.url).toContain('&size=3000');
    const ep = projectPublicEpisode(
      {
        ...defaultEpisodeInput,
        id: rec.id,
        version: 1,
        coverUrl: rec.coverUrl,
        createdAt: '',
        updatedAt: '',
      } as Episode,
      origin,
    );
    ep.pageSeo.ogImageUrl = `${origin}/episodes/${encodeURIComponent(rec.id)}/share.jpg`;
    const versioned = await withShareArtwork(ep, origin);
    expect(versioned.pageSeo.ogImageUrl).toContain(`?v=${await artVersion(rec, null)}`);
    expect(await withShareArtwork(versioned, origin)).toBe(versioned);

    await insertProd(readyFixture());
    await insertProd(fixture({ id: 'no-cover', episodeNumber: 9 }));
    const all = await artRecords(env.DB);
    expect(all).toHaveLength(2);
    expect(await artRecords(env.DB, { resource: 'episodes', id: 'one' })).toHaveLength(1);
    expect(await artRecords(env.DB, { resource: 'productions', category: 'life' })).toHaveLength(1);
    expect(await currentArtPrefixes(env.DB)).toHaveLength(4);
    const brokenDb = {
      prepare: () => ({ all: async () => ({ success: false, results: [] }) }),
    } as unknown as D1Database;
    await expect(artRecords(brokenDb, { resource: 'episodes' })).rejects.toMatchObject({ status: 503 });
    await expect(artRecords(brokenDb, { resource: 'productions' })).rejects.toMatchObject({ status: 503 });
  });

  it('serves rendered -> r2-hit, HEAD, 304, version changes, share theme independence and error recovery', async () => {
    const render = mockRenderJpeg();
    const redir = await routeEpisodeArt(artReq('share'), env, 'one', 'share');
    const url = new URL(redir.headers.get('Location') ?? '', origin);
    const first = await routeEpisodeArt(new Request(url), env, 'one', 'share');
    expect(first.headers.get('X-Hisfm-Art')).toBe('rendered');
    const bytes = await first.arrayBuffer();
    render.mockClear();
    const second = await routeEpisodeArt(new Request(url), env, 'one', 'share');
    expect(second.headers.get('X-Hisfm-Art')).toBe('r2-hit');
    expect(Buffer.from(await second.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
    const head = await routeEpisodeArt(new Request(url, { method: 'HEAD' }), env, 'one', 'share');
    expect(await head.text()).toBe('');
    for (const headers of [
      { 'If-None-Match': first.headers.get('ETag') ?? '' },
      { 'If-None-Match': '*' },
      { 'If-Modified-Since': first.headers.get('Last-Modified') ?? '' },
    ] as HeadersInit[]) {
      const r = await routeEpisodeArt(new Request(url, { headers }), env, 'one', 'share');
      expect(r.status).toBe(304);
      expect(r.headers.has('Content-Length')).toBe(false);
    }
    expect(
      (
        await routeEpisodeArt(
          new Request(url, { headers: { 'If-None-Match': '"other"' } }),
          env,
          'one',
          'share',
        )
      ).status,
    ).toBe(200);
    expect(render).not.toHaveBeenCalled();

    // Theme switch changes square art but not share art
    const art1 = Buffer.from(await (await callArt()).arrayBuffer());
    await env.DB.prepare("UPDATE site_appearance SET theme = 'interval'").run();
    const art2 = Buffer.from(await (await callArt()).arrayBuffer());
    expect(art1.equals(art2)).toBe(false);
    expect(assetReads).toContain('/brand/frames/interval.svg');
    expect(Buffer.from(await (await callArt('share')).arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);

    // Concurrent race put returns null, and unavailable R2 returns 503
    const origPut = env.MEDIA.put.bind(env.MEDIA);
    expect(
      (
        await callArt('art', '?size=1600', 'GET', {
          ...env,
          MEDIA: {
            ...env.MEDIA,
            head: env.MEDIA.head.bind(env.MEDIA),
            get: env.MEDIA.get.bind(env.MEDIA),
            put: async (...a: Parameters<R2Bucket['put']>) => {
              await origPut(...a);
              return null;
            },
          } as unknown as R2Bucket,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await callArt('art', '?size=1700', 'GET', {
          ...env,
          MEDIA: {
            head: () => null,
            get: env.MEDIA.get.bind(env.MEDIA),
            put: async () => null,
          } as unknown as R2Bucket,
        })
      ).status,
    ).toBe(503);
  });

  it('rejects unpublished, invalid queries/sources/frames/oversize and deduplicates/serializes concurrent renders', async () => {
    for (const q of ['?size=1399', '?size=3001', '?theme=grove', '?v=bad', '?size=1400&size=1400']) {
      await expect(callArt('art', q)).rejects.toMatchObject({ status: 400 });
      expect(cacheablePublicRequest(artReq('art', q))).toBe(false);
    }
    await expect(callArt('share', '?size=1400')).rejects.toMatchObject({ status: 400 });
    await expect(callArt('art', '', 'POST')).rejects.toMatchObject({ status: 405 });
    await expect(routeEpisodeArt(artReq(), env, '%xx', 'art')).rejects.toMatchObject({ status: 400 });

    // Oversize & invalid pixels & bad frame SVG
    const body = new ReadableStream();
    const cancel = vi.spyOn(body, 'cancel');
    await expect(
      callArt('share', '', 'GET', {
        ...env,
        MEDIA: { head: () => null, get: async () => ({ size: 20_000_001, body }) } as unknown as R2Bucket,
      }),
    ).rejects.toMatchObject({ status: 413 });
    expect(cancel).toHaveBeenCalled();
    await env.MEDIA.put(coverKey, 'corrupt');
    await expect(callArt('share')).rejects.toMatchObject({ status: 422 });
    await env.MEDIA.put(coverKey, tinyWebp, { httpMetadata: { contentType: 'image/webp' } });
    assetOverrides.set('/brand/stillwood-wordmark.svg', { body: 'bad', status: 404 });
    expect((await callArt('share')).status).toBe(503);
    assetOverrides.clear();

    // Same-key dedupe + 8-deep serialized queue overflow (503) + recovery after failure
    let release = () => {};
    let started = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const ready = new Promise<void>((r) => {
      started = r;
    });
    let shouldFail = true;
    const render = vi
      .mocked(renderCoverJpeg)
      .mockReset()
      .mockImplementation(async () => {
        started();
        await held;
        if (shouldFail) {
          shouldFail = false;
          throw new HttpError(422, 'invalid');
        }
        return makeMockJpeg(32);
      });
    const keys = Array.from({ length: 9 }, (_, i) => `productions/p1/q-${i}.webp`);
    await Promise.all(
      keys.map((k) => env.MEDIA.put(k, tinyWebp, { httpMetadata: { contentType: 'image/webp' } })),
    );
    const rec = (i: number): ArtRecord => ({
      resource: 'episodes',
      id: `q-${i}`,
      title: 'T',
      episodeNumber: 1,
      categoryName: 'C',
      coverUrl: `https://f.no.mt/${keys[i]}`,
    });
    const first = ensureEpisodeArt(env, origin, rec(0), null);
    await ready;
    const same = ensureEpisodeArt(env, origin, rec(0), null);
    const queued = Array.from({ length: 7 }, (_, i) => ensureEpisodeArt(env, origin, rec(i + 1), null));
    try {
      await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1));
      await new Promise((r) => setTimeout(r, 20));
      await expect(ensureEpisodeArt(env, origin, rec(8), null)).rejects.toMatchObject({ status: 503 });
    } finally {
      release();
    }
    await expect(first).rejects.toMatchObject({ status: 422 });
    await expect(same).rejects.toMatchObject({ status: 422 });
    expect((await Promise.all(queued)).every((r) => r.source === 'rendered')).toBe(true);
    expect(render).toHaveBeenCalledTimes(8);

    // Draft / missing episode hidden (404)
    await env.DB.prepare("UPDATE episodes SET status = 'draft'").run();
    expect((await worker.fetch(artReq('share'), env)).status).toBe(404);
  });

  it('uses edge cache on production GET/HEAD/304/Range, bypasses in local and tolerates cache errors', async () => {
    await mf.purgeCache();
    const edge = Reflect.get(await mf.getCaches(), 'default');
    vi.stubGlobal('caches', { default: edge });
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const loc = await artLocation(
      {
        resource: 'episodes',
        id: 'one',
        title: '下班后，慢慢来',
        episodeNumber: 1,
        categoryName: '生活',
        coverUrl: `https://f.no.mt/${coverKey}`,
      },
      null,
    );
    await env.MEDIA.put(loc.key, bytes);
    const url = new URL(loc.url, origin);

    // Cold HEAD & 304 don't populate edge cache
    expect(
      (await routeEpisodeArt(new Request(url, { method: 'HEAD' }), env, 'one', 'share')).headers.get(
        'X-Hisfm-Art',
      ),
    ).toBe('r2-hit');
    expect(await edge.match(url.href)).toBeUndefined();

    // First GET warms edge via waitUntil; repeat GET/HEAD/304 hit edge without R2
    const writes: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => writes.push(p) } as unknown as ExecutionContext;
    const first = await worker.fetch(new Request(url, { headers: { Cookie: 'secret=1' } }), env, ctx);
    expect(first.headers.get('X-Hisfm-Art')).toBe('r2-hit');
    await first.arrayBuffer();
    await Promise.all(writes);
    const noR2 = { ...env, MEDIA: { head: vi.fn(), get: vi.fn() } as unknown as R2Bucket };
    const hit = await routeEpisodeArt(new Request(url), noR2, 'one', 'share');
    expect(hit.headers.get('X-Hisfm-Art')).toBe('edge-hit');
    expect(hit.headers.has('X-Hisfm-Art-Length')).toBe(false);
    expect(new Uint8Array(await hit.arrayBuffer())).toEqual(bytes);
    expect(
      (await routeEpisodeArt(new Request(url, { method: 'HEAD' }), noR2, 'one', 'share')).headers.get(
        'X-Hisfm-Art',
      ),
    ).toBe('edge-hit');
    expect(
      (await routeEpisodeArt(new Request(url, { headers: { 'If-None-Match': '*' } }), noR2, 'one', 'share'))
        .status,
    ).toBe(304);
    expect(noR2.MEDIA.head).not.toHaveBeenCalled();

    // Range bypasses edge cache cleanly
    const partial = await routeEpisodeArt(
      new Request(url, { headers: { Range: 'bytes=0-1' } }),
      env,
      'one',
      'share',
    );
    expect(partial.status).toBe(206);
    expect([...new Uint8Array(await partial.arrayBuffer())]).toEqual([0xff, 0xd8]);

    // Local bypass & cache read/write errors fail soft
    const match = vi.fn().mockRejectedValue(new Error('read err'));
    const putErr = vi.fn(async (_k: Request, r: Response) => {
      await r.arrayBuffer();
      throw new Error('write err');
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('caches', { default: { match, put: putErr } });
    expect(
      (await routeEpisodeArt(new Request(url), { ...env, ENVIRONMENT: 'local' }, 'one', 'share')).headers.get(
        'X-Hisfm-Art',
      ),
    ).toBe('r2-hit');
    expect(match).not.toHaveBeenCalled();
    expect((await routeEpisodeArt(new Request(url), env, 'one', 'share')).status).toBe(200);
    expect(log).toHaveBeenCalledTimes(2);
  });
});

describe('artwork pregeneration triggers and error handling', () => {
  it('pregenerates only on published artwork-affecting mutations and isolates errors', async () => {
    mockRenderJpeg(64);
    await insertProd(readyFixture({ stage: 'production' }));
    const localEnv = { ...env, ENVIRONMENT: 'local' };
    const cookie = await devLogin(localEnv, devOrigin);
    const agentTok = await mintAgentToken(localEnv, [
      'productions:write',
      'storage:write',
      'appearance:write',
      'episodes:write',
      'episodes:publish',
    ]);
    const coverBytes = readFileSync(new URL('../../public/images/episode-01.webp', import.meta.url));
    const spy = vi.spyOn(pregeneration, 'pregenerateEpisodeArt');

    // Draft production cover upload must NOT trigger pregeneration
    const up = await worker.fetch(
      new Request(`${devOrigin}/api/agent/productions/production-test/assets/cover?version=1`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${agentTok}`, 'Content-Type': 'image/webp' },
        body: coverBytes,
      }),
      localEnv,
    );
    expect(up.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();

    // Standalone published episode write triggers pregeneration even without episodes:read
    const waitUntilEp = vi.fn();
    const createdPub = await routeManagement(
      new Request(`${devOrigin}/episodes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...defaultEpisodeInput,
          slug: 'write-only-pub',
          episodeNumber: 55,
          coverUrl: `https://f.no.mt/${coverKey}`,
          status: 'published',
          publishedAt: '2020-01-01T00:00:00.000Z',
        }),
      }),
      localEnv,
      '/episodes',
      { kind: 'agent', name: 'Writer', scopes: ['episodes:write', 'episodes:publish'] },
      { waitUntil: waitUntilEp } as unknown as ExecutionContext,
    );
    expect(createdPub?.status).toBe(201);
    const createdId = ((await createdPub?.json()) as { episode: { id: string } }).episode.id;
    expect(waitUntilEp).toHaveBeenCalledOnce();
    await waitUntilEp.mock.calls[0][0];
    expect(spy).toHaveBeenCalledWith(localEnv, devOrigin, `/episodes/${createdId}`);

    // Featured toggle PATCH does NOT trigger pregeneration
    spy.mockClear();
    const featured = await routeManagement(
      new Request(`${devOrigin}/episodes/${createdId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 1, featured: true }),
      }),
      localEnv,
      `/episodes/${createdId}`,
      human,
    );
    expect(featured?.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();

    // Category SEO-only update (unchanged name) does NOT trigger pregeneration
    spy.mockClear();
    const seoOnlyCat = await routeManagement(
      new Request(`${devOrigin}/categories/life`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 1, seo: { description: '只改 SEO' } }),
      }),
      localEnv,
      '/categories/life',
      human,
    );
    expect(seoOnlyCat?.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();

    // Category rename (name changed + nextId) triggers pregeneration with new canonical ID
    const waitUntil = vi.fn();
    const renamed = await routeManagement(
      new Request(`${devOrigin}/categories/life`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 2, nextId: 'slow-life', name: '慢生活' }),
      }),
      localEnv,
      '/categories/life',
      human,
      { waitUntil } as unknown as ExecutionContext,
    );
    expect(renamed?.status).toBe(200);
    expect(waitUntil).toHaveBeenCalledOnce();
    await waitUntil.mock.calls[0][0];
    expect(spy).toHaveBeenCalledWith(localEnv, devOrigin, '/categories/slow-life');

    // Appearance update with SAME theme does NOT trigger; DIFFERENT theme DOES trigger
    spy.mockClear();
    const sameTheme = await routeManagement(
      new Request(`${devOrigin}/appearance`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 1, theme: 'stillwood' }),
      }),
      localEnv,
      '/appearance',
      human,
    );
    expect(sameTheme?.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
    const diffTheme = await routeManagement(
      new Request(`${devOrigin}/appearance`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 2, theme: 'interval' }),
      }),
      localEnv,
      '/appearance',
      human,
    );
    expect(diffTheme?.status).toBe(200);
    expect(spy).toHaveBeenCalledWith(localEnv, devOrigin, '/appearance');

    // Direct pregenerateEpisodeArt targets + publishedOnly filtering + error isolation
    await env.DB.prepare(
      `INSERT INTO episodes (id, slug, episode_number, title, summary, transcript, cover_url, category, status, published_at, created_at, updated_at)
       VALUES ('future-ep', 'future-ep', 99, '未来期', '', '', ?, 'slow-life', 'published', '2999-01-01T00:00:00.000Z', 'now', 'now')`,
    )
      .bind(`https://f.no.mt/${coverKey}`)
      .run();
    const publishedOnly = await artRecords(env.DB, { resource: 'episodes', publishedOnly: true });
    expect(publishedOnly.map((r) => r.id)).not.toContain('future-ep');

    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await pregeneration.pregenerateEpisodeArt(env, origin, '/appearance');
    await pregeneration.pregenerateEpisodeArt(env, origin, '/episodes/one');
    await pregeneration.pregenerateEpisodeArt(env, origin, '/productions/production-test/publications');
    await pregeneration.pregenerateEpisodeArt(env, origin, '/channel');
    vi.mocked(renderCoverJpeg).mockRejectedValueOnce(new Error('fail once'));
    await pregeneration.pregenerateEpisodeArt(env, origin, '/episodes/one');
    await pregeneration.pregenerateEpisodeArt(
      {
        ...env,
        DB: {
          prepare: () => {
            throw new Error('db down');
          },
        } as unknown as D1Database,
      },
      origin,
      '/appearance',
    );
    expect(log).toHaveBeenCalled();

    // Admin cover upload with invalid mime does not trigger pregeneration
    spy.mockClear();
    expect(
      (
        await worker.fetch(
          new Request(`${devOrigin}/admin/api/productions/production-test/assets/cover?version=3`, {
            method: 'PUT',
            headers: { Cookie: cookie, Origin: devOrigin, 'Content-Type': 'image/png' },
            body: coverBytes,
          }),
          localEnv,
        )
      ).status,
    ).toBe(415);
    expect(spy).not.toHaveBeenCalled();
  });
});
