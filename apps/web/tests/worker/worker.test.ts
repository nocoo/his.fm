import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'bun:test';
import { version } from '../../../../package.json';
import type { Episode, EpisodeInput, PublicEpisode, PublicEpisodeSummary } from '../../src/shared/episode';
import {
  PUBLIC_FEED_DELIVERY_CACHE_CONTROL,
  PUBLIC_HTML_DELIVERY_CACHE_CONTROL,
  PUBLIC_THUMBNAIL_RENDER_REVISION,
} from '../../src/shared/public-runtime';
import worker from '../../worker';
import { publicContentResponse } from '../../worker/public-cache';
import { brief } from './production-fixture';
import {
  buildWorkerRequest,
  createWorkerEnv,
  createWorkerEpisode,
  defaultEpisodeInput,
  jsonBody,
  origin,
  resetWorkerEnv,
  signAccessToken,
} from './worker-fixture';

vi.mock('../../worker/episode-art-pregenerate', () => ({
  pregenerateEpisodeArt: vi.fn().mockResolvedValue(undefined),
}));
vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });

const input = defaultEpisodeInput;
let miniflare: Miniflare;
let env: Env;
let privateKey: CryptoKey;
let cookie: string;

const req = (path: string, init: RequestInit = {}) => buildWorkerRequest(path, cookie, init);
const call = (path: string, init: RequestInit = {}, b = env) => worker.fetch(req(path, init), b);
const st = async (path: string, init: RequestInit = {}, b = env) => (await call(path, init, b)).status;
const create = (changes: Partial<EpisodeInput> = {}) => createWorkerEpisode(env, cookie, changes);
const token = (claims: Record<string, unknown> = {}) => signAccessToken(privateKey, claims);

function publicCache() {
  const entrypoint = { fetch: vi.fn(), invalidate: vi.fn().mockResolvedValue(undefined) };
  const context = {
    exports: { PublicContent: entrypoint },
    waitUntil: vi.fn(),
  } as unknown as ExecutionContext;
  return { entrypoint, context };
}

beforeAll(async () => {
  ({ miniflare, env, privateKey } = await createWorkerEnv('hisfm-test', 'his-fm-test'));
}, 30000);
beforeEach(async () => {
  cookie = await resetWorkerEnv(env);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await miniflare?.dispose();
});

describe('public podcast catalog, routing and claims', () => {
  it('exposes published content, hides drafts/future/transcripts and handles legacy/alias URLs', async () => {
    const ep = await create();
    await create({ slug: 'draft', status: 'draft', publishedAt: null, episodeNumber: undefined });
    await create({ slug: 'future', publishedAt: '2999-01-01T00:00:00.000Z', episodeNumber: undefined });
    const listRes = await call('/api/episodes');
    expect(listRes.headers.get('Cache-Control')).toBe('no-store');
    const { episodes } = (await listRes.json()) as { episodes: PublicEpisodeSummary[] };
    expect(episodes).toHaveLength(1);
    expect(episodes[0]).toMatchObject({ id: ep.id, slug: ep.slug, title: ep.title, category: ep.category });
    for (const k of ['showNotes', 'mentions', 'topics', 'pageSeo', 'transcript'])
      expect(episodes[0]).not.toHaveProperty(k);

    const { episode: pub } = (await (await call(`/api/episodes/${ep.slug}`)).json()) as {
      episode: PublicEpisode;
    };
    expect(pub).toMatchObject({
      id: ep.id,
      mentions: input.mentions,
      topics: input.topics,
      canonical: expect.stringContaining(`/episodes/${ep.category}/${ep.slug}`),
      pageSeo: expect.objectContaining({ title: expect.stringContaining(ep.title) }),
    });
    expect(pub).not.toHaveProperty('transcript');
    expect(await st(`/api/episodes/${ep.category}/${ep.slug}`)).toBe(200);
    expect(
      ((await (await call(`/admin/api/episodes/${ep.id}`)).json()) as { episode: Episode }).episode
        .transcript,
    ).toBe(ep.transcript);
    for (const p of ['/api/episodes/draft', '/api/episodes/future', '/api/episodes/missing'])
      expect(await st(p)).toBe(404);

    for (const m of ['GET', 'HEAD']) {
      const redir = await call(`/episodes/${ep.slug}`, { method: m });
      expect(redir.status).toBe(301);
      expect(redir.headers.get('Location')).toContain(`/episodes/${ep.category}/${ep.slug}`);
    }
    const aboutEp = await create({ slug: 'about', episodeNumber: 12 });
    expect((await call('/episodes/about')).headers.get('Location')).toContain(
      `/episodes/${aboutEp.category}/about`,
    );

    await env.DB.prepare('INSERT INTO category_id_aliases (alias, category_id) VALUES (?, ?)')
      .bind('legacy-cat', ep.category)
      .run();
    const aliasRedir = await call(`/episodes/legacy-cat/${ep.slug}`);
    expect(aliasRedir.status).toBe(301);
    expect(aliasRedir.headers.get('Location')).toContain(`/episodes/${ep.category}/${ep.slug}`);

    const older = await create({
      slug: 'shared',
      category: 'life',
      episodeNumber: 1,
      publishedAt: '2026-01-01T08:00:00Z',
    });
    await create({
      slug: 'shared',
      category: 'manager-notes',
      episodeNumber: 13,
      publishedAt: '2026-06-01T08:00:00Z',
    });
    expect(((await (await call('/api/episodes/shared')).json()) as { episode: Episode }).episode.id).toBe(
      older.id,
    );
    expect((await call('/episodes/shared')).headers.get('Location')).toBe(
      `${origin}/episodes/${older.category}/shared`,
    );
  });

  it('manages episode claims, structured fields, ordering and uniqueness conflicts', async () => {
    const ep = await create({ episodeNumber: 2, slug: 'renumber-me' });
    const put = (id: string, data: Record<string, unknown>) =>
      call(`/admin/api/episodes/${id}`, { method: 'PUT', ...jsonBody(data) });
    const claimRow = (id: string) =>
      env.DB.prepare(
        'SELECT category, episode_number AS episodeNumber FROM episode_number_claims WHERE holder_kind=? AND holder_id=?',
      )
        .bind('episode', id)
        .first();

    expect(
      (
        await put(ep.id, {
          ...input,
          version: ep.version,
          slug: 'renumber-me',
          episodeNumber: 4,
          category: 'learning',
        })
      ).status,
    ).toBe(200);
    expect(await claimRow(ep.id)).toEqual({ category: 'learning', episodeNumber: 4 });
    expect(
      (
        await put(ep.id, {
          ...input,
          version: 2,
          slug: 'renumber-me',
          episodeNumber: 4,
          category: 'learning',
          title: '新',
        })
      ).status,
    ).toBe(200);
    expect(
      (await put(ep.id, { ...input, version: 999, slug: 'renumber-me', episodeNumber: 99, category: 'life' }))
        .status,
    ).toBe(409);
    expect(await claimRow(ep.id)).toEqual({ category: 'learning', episodeNumber: 4 });

    const structured = {
      ...input,
      version: 3,
      slug: 'renumber-me',
      episodeNumber: 4,
      category: 'learning',
      lead: '导语。',
      researchNote: '据称。',
      credits: '旁白。',
      body: '正文。',
      topics: [
        { title: '主题一', detail: '说明。', sourceUrls: ['https://example.com/s'] },
        { title: '主题二', detail: '', sourceUrls: [] },
      ],
      mentions: [{ name: '来源', description: '说明。', url: 'https://example.com/r' }],
    };
    const saved = ((await (await put(ep.id, structured)).json()) as { episode: Episode }).episode;
    expect(saved).toMatchObject({ lead: '导语。', mentions: structured.mentions });
    expect(saved.topics).toHaveLength(2);
    const { topics: _t, mentions: _m, ...noCols } = structured;
    const kept = (
      (await (await put(ep.id, { ...noCols, version: saved.version, title: '改标题' })).json()) as {
        episode: Episode;
      }
    ).episode;
    expect(kept.topics).toHaveLength(2);
    expect(kept.mentions).toEqual(structured.mentions);
    expect(
      ((await (await call('/api/episodes/renumber-me')).json()) as { episode: PublicEpisode }).episode
        .researchNote,
    ).toContain('据称');

    const draft = await create({ status: 'draft', publishedAt: null, episodeNumber: 24, slug: 'stale-del' });
    expect(await st(`/admin/api/episodes/${draft.id}?version=999`, { method: 'DELETE' })).toBe(409);

    for (let n = 1; n <= 8; n++)
      await env.DB.prepare('INSERT INTO episode_number_claims VALUES (?,?,?,?)')
        .bind(input.category, n, `h-${n}`, 'episode')
        .run();
    const raced = await call('/admin/api/episodes', {
      method: 'POST',
      ...jsonBody({ ...input, episodeNumber: undefined, slug: 'race-ep' }),
    });
    expect(raced.status).toBe(201);
    expect(((await raced.json()) as { episode: Episode }).episode.episodeNumber).toBe(25);

    expect(
      await st('/admin/api/episodes', {
        method: 'POST',
        ...jsonBody({ ...input, slug: 'race-ep', episodeNumber: 23 }),
      }),
    ).toBe(409);
    expect(
      await st('/admin/api/episodes', {
        method: 'POST',
        ...jsonBody({ ...input, slug: 'dup-num', episodeNumber: 25 }),
      }),
    ).toBe(409);
    const second = await create({ slug: 'slug-b', episodeNumber: 21 });
    expect(
      (await put(second.id, { ...input, version: second.version, slug: 'race-ep', episodeNumber: 21 }))
        .status,
    ).toBe(409);
    expect(
      await st('/admin/api/productions', {
        method: 'POST',
        ...jsonBody({ ...brief, category: input.category, slug: 'p1', episodeNumber: 25 }),
      }),
    ).toBe(409);
    expect(await st('/admin/api/productions', { method: 'POST', ...jsonBody(brief) })).toBe(201);
    const dupP = await call('/admin/api/productions', {
      method: 'POST',
      ...jsonBody({ ...brief, slug: 'dup-p' }),
    });
    expect(dupP.status).toBe(409);
    expect(await dupP.json()).toEqual({ error: '该栏目下已有相同期数' });
  });

  it('orders site-wide catalogue by published_at and single-column/llms-full by episode_number', async () => {
    await create({
      category: 'learning',
      episodeNumber: 1,
      slug: 'ep1',
      title: '补发第一期',
      publishedAt: '2026-09-20T08:00:00Z',
    });
    await create({
      category: 'learning',
      episodeNumber: 2,
      slug: 'ep2',
      title: '原发第二期',
      publishedAt: '2026-09-10T08:00:00Z',
    });
    const list = ((await (await call('/api/episodes')).json()) as { episodes: { slug: string }[] }).episodes;
    expect(list.map((i) => i.slug)).toEqual(['ep1', 'ep2']);
    for (const p of ['/episodes?category=learning', '/llms-full.txt']) {
      const text = await (await call(p)).text();
      expect(text.indexOf('原发第二期')).toBeLessThan(text.indexOf('补发第一期'));
    }
  });
});

describe('SSR, SEO, feeds, cards, sitemap, headers and PublicContent cache', () => {
  it('renders SSR HTML safely with SEO tags, CSP nonces, redirects and 404s', async () => {
    const ep = await create({
      lead: '开场导语。',
      topics: [{ title: 'Listen closely', detail: '说明。', sourceUrls: [] }],
    });
    await create({ slug: 'priv', episodeNumber: 99, title: 'PRIVATE DRAFT', status: 'draft' });
    for (const path of ['/', '/episodes', '/about', `/episodes/${ep.category}/${ep.slug}`]) {
      const res = await call(path);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('<h1');
      expect(html).not.toContain('PRIVATE DRAFT');
      expect(html).not.toContain('"transcript":');
      const data = JSON.parse(
        html.match(
          /<script id="public-data" type="application\/json"(?: nonce="[^"]+")?>(.*?)<\/script>/s,
        )?.[1] ?? '{}',
      );
      expect(data.site).not.toHaveProperty('updatedBy');
      expect(data.appearance).not.toHaveProperty('updatedBy');
      const epCats = new Set((data.episodes as { category: string }[]).map((e) => e.category));
      for (const c of data.categories as { id: string }[]) expect(epCats.has(c.id)).toBe(true);
      if (path.includes(ep.slug)) {
        expect(html).toContain('<h3>Listen closely</h3>');
        expect(html).toContain('property="og:title"');
        expect(html).toContain('application/ld+json');
      }
    }
    const home = await call('/?theme=interval');
    expect(home.headers.get('Server-Timing')).toMatch(/load;dur=/);
    const homeHtml = await home.text();
    expect(homeHtml).toContain('imageSrcSet=');
    expect(homeHtml).toContain('media="(max-width: 760px)"');
    expect(homeHtml).toContain('property="og:site_name" content="his.fm"');
    expect(homeHtml).toContain('property="og:locale" content="zh_CN"');
    const aboutHtml = await (await call('/about')).text();
    expect(aboutHtml).toContain('https://lizheng.me');
    expect(aboutHtml).toContain('https://lizheng.blog');
    expect(await (await call('/', { method: 'HEAD' })).text()).toBe('');

    for (const p of [
      '/feed',
      '/missing',
      '/episodes/episodes',
      '/episodes/unknown',
      '/episodes/life/unknown',
    ]) {
      const r = await call(p);
      expect(r.status).toBe(404);
      expect(await r.text()).toContain('noindex, follow');
    }
    expect(await st('/@vite/client')).toBe(200);
    expect(await st('/login')).toBe(200);
    const prod = await call('/', {}, { ...env, ENVIRONMENT: 'production' });
    expect(prod.headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
    expect(prod.headers.get('X-Frame-Options')).toBe('DENY');
    expect(prod.headers.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()');
    const csp = prod.headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("base-uri 'none'");
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    const prodHtml = await prod.text();
    expect(prodHtml).toContain(`<script nonce="${nonce}"`);
    expect(prodHtml.match(/<script(?![^>]*\bnonce=)/g)).toBeNull();
    expect(prodHtml.indexOf('<style id="public-critical">')).toBeLessThan(
      prodHtml.indexOf('<link rel="stylesheet"'),
    );

    for (const u of ['http://his.fm/about?x=1', 'https://www.his.fm/about?x=1']) {
      const r = await worker.fetch(new Request(u), env);
      expect(r.status).toBe(308);
      expect(r.headers.get('Location')).toBe('https://his.fm/about?x=1');
    }
    for (const p of ['/about', '/episodes', '/episodes/life/test', '/login']) {
      const r = await call(`${p}/?theme=interval`);
      expect(r.status).toBe(308);
      expect(r.headers.get('Location')).toBe(`${origin}${p}?theme=interval`);
    }
  });

  it('serves robots, sitemap, llms, RSS feeds, cards, site-seo, alias redirects and liveness', async () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 4]);
    await env.MEDIA.put('sample.mp3', bytes, { httpMetadata: { contentType: 'audio/mpeg' } });
    const ep = await create({ audioUrl: '/media/sample.mp3' });

    const robots = await (await call('/robots.txt')).text();
    expect(robots).toContain(`${origin}/sitemap.xml`);
    for (const p of ['/admin', '/login', '/api/']) expect(robots).toContain(`Disallow: ${p}`);
    expect(await (await call('/sitemap.xml')).text()).toContain(`/episodes/${ep.category}/${ep.slug}`);
    expect(await st('/api/site-seo', { method: 'HEAD' })).toBe(200);
    expect(
      ((await (await call('/api/site-seo')).json()) as { seo: { defaultTitle: string } }).seo.defaultTitle,
    ).toContain('his.fm');

    const feed = await call('/feed.xml');
    expect(feed.headers.get('Content-Type')).toContain('application/rss+xml');
    expect(feed.headers.get('X-Robots-Tag')).toBe('noindex');
    const xml = await feed.text();
    expect(xml).toContain('sample.mp3');
    expect(xml).toContain(`length="${bytes.byteLength}"`);
    expect(xml).toContain('本期提到');
    expect(await (await call(`/feeds/${ep.category}.xml`)).text()).toContain('<itunes:author>');
    expect(await st('/feeds/unknown-category.xml')).toBe(404);

    const pageUrl = `${origin}/episodes/${ep.category}/${ep.slug}`;
    const card = await call(`/api/card?url=${encodeURIComponent(pageUrl)}`);
    expect(card.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await card.json()).toMatchObject({
      v: 1,
      status: 'published',
      episode_label: '主理人手札 EP.07',
      audio: { bytes: 5 },
    });
    expect(await st('/api/card', { method: 'OPTIONS' })).toBe(204);
    expect(await st(`/api/card?url=${encodeURIComponent(pageUrl)}`, { method: 'HEAD' })).toBe(200);
    expect(await st('/api/card')).toBe(400);
    expect(await st('/api/card?url=https://his.fm/about')).toBe(400);
    expect(
      await (
        await call(`/api/card?url=${encodeURIComponent(`${origin}/episodes/${ep.category}/missing`)}`)
      ).json(),
    ).toEqual({ v: 1, status: 'not_found' });

    const llms = await call('/llms.txt');
    expect(llms.headers.get('Cache-Control')).toContain('stale-while-revalidate');
    expect(await llms.text()).toContain('## Agent API');
    expect(await (await call('/llms-full.txt')).text()).toContain('Episodes by category');
    const seo = (await (await call('/admin/api/seo')).json()) as { seo: { version: number } };
    expect(
      await st('/admin/api/seo', {
        method: 'PUT',
        ...jsonBody({ version: seo.seo.version, defaultTitle: 'SEO 测试' }),
      }),
    ).toBe(200);
    expect(
      await st('/admin/api/seo', {
        method: 'PUT',
        ...jsonBody({ version: seo.seo.version, defaultTitle: 'stale' }),
      }),
    ).toBe(409);

    const liveRes = await call('/api/live');
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(liveRes.headers.get('Cache-Control')).toBe('no-store');
    expect(liveRes.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(liveRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await liveRes.json()).toEqual({
      status: 'ok',
      service: 'his.fm',
      version,
      revision: 'test-revision',
      checks: { db: 'ok' },
    });
    for (const p of ['/api/live', '/api/episodes', '/api/episodes/test'])
      expect(await st(p, { method: 'POST' })).toBe(405);
    expect(await st('/api/unknown')).toBe(404);
    expect(await st('/api')).toBe(404);

    await env.DB.prepare('INSERT INTO category_id_aliases VALUES (?,?)').bind('legacy-cat-id', 'life').run();
    expect((await call('/feeds/legacy-cat-id.xml')).headers.get('Location')).toBe('/feeds/life.xml');
    expect((await call('/episodes?category=legacy-cat-id&page=2')).headers.get('Location')).toBe(
      '/episodes?category=life&page=2',
    );
    for (const badPage of [
      '/episodes?category=manager-notes&page=2',
      '/episodes?page=2&category=manager-notes',
      '/episodes?category=manager-notes&page=0',
      '/episodes?category=manager-notes&page=abc',
    ]) {
      const redir = await call(badPage);
      expect(redir.status, badPage).toBe(301);
      expect(redir.headers.get('Location'), badPage).toBe(`${origin}/episodes?category=manager-notes`);
    }
    for (const rootBad of ['/episodes?page=99', '/episodes?page=0', '/episodes?page=1&theme=stillwood']) {
      const redir = await call(rootBad);
      expect(redir.status, rootBad).toBe(301);
      expect(redir.headers.get('Location'), rootBad).toBe(
        rootBad.includes('theme=stillwood') ? `${origin}/episodes?theme=stillwood` : `${origin}/episodes`,
      );
    }
    const bogus = await call('/episodes?category=bogus');
    expect(bogus.status).toBe(404);
    const bHtml = await bogus.text();
    expect(bHtml).not.toContain('rel="canonical"');
    expect(bHtml).toContain('.site-header');
    for (let i = 1; i <= 21; i += 1) {
      await create({ category: 'learning', episodeNumber: 100 + i, slug: `paged-${i}` });
    }
    const pagedHtml = await (await call('/episodes?category=learning')).text();
    expect(pagedHtml).toContain('catalogue-page-list');
    expect(pagedHtml).toContain('/episodes?category=learning&amp;page=2');
  });

  it('filters empty and noindex categories from sitemap and routes PublicContent cache cleanly', async () => {
    await create({ category: 'learning', episodeNumber: 1, slug: 'd1', status: 'draft' });
    await create({ category: 'learning', episodeNumber: 2, slug: 'f2', publishedAt: '2999-01-01T00:00:00Z' });
    expect(await st('/episodes?category=learning')).toBe(404);
    expect(await (await call('/sitemap.xml')).text()).not.toContain('category=learning');
    const pub = await create({ category: 'learning', episodeNumber: 3, slug: 'pub-prog' });
    const hid = await create({
      category: 'learning',
      episodeNumber: 4,
      slug: 'hid-ep',
      seo: { noindex: true },
    });
    expect(await (await call('/episodes?category=learning')).text()).toContain('index, follow');
    const sm = await (await call('/sitemap.xml')).text();
    expect(sm).toContain(`/episodes/learning/${pub.slug}`);
    expect(sm).not.toContain(`/episodes/learning/${hid.slug}`);
    await env.DB.prepare("UPDATE categories SET seo=? WHERE id='learning'")
      .bind(JSON.stringify({ noindex: true }))
      .run();
    expect(await (await call('/episodes?category=learning')).text()).toContain('noindex, follow');
    expect(await (await call('/sitemap.xml')).text()).not.toContain('category=learning');
    await env.DB.prepare("UPDATE categories SET seo='{}' WHERE id='learning'").run();

    const { entrypoint, context } = publicCache();
    const prod = { ...env, ENVIRONMENT: 'production' };
    const tpl = '<html><script nonce="__HISFM_CSP_NONCE__">ok()</script><h1>Cached</h1></html>';
    entrypoint.fetch.mockImplementation(
      async () => new Response(tpl, { headers: { 'Content-Type': 'text/html', 'CF-Cache-Status': 'HIT' } }),
    );
    const nonces = new Set<string>();
    for (const method of ['GET', 'GET', 'HEAD']) {
      const r = await worker.fetch(
        new Request('https://his.fm/?theme=interval', {
          method,
          headers: { Cookie: 's=1', Authorization: 'Bearer x' },
        }),
        prod,
        context,
      );
      expect(r.headers.get('X-Public-Cache')).toBe('HIT');
      expect(r.headers.get('Cache-Control')).toBe(PUBLIC_HTML_DELIVERY_CACHE_CONTROL);
      expect(r.headers.has('Cache-Tag')).toBe(false);
      const nonce = /'nonce-([^']+)'/.exec(r.headers.get('Content-Security-Policy') ?? '')?.[1] ?? '';
      nonces.add(nonce);
      expect(await r.text()).toBe(method === 'HEAD' ? '' : tpl.replace('__HISFM_CSP_NONCE__', nonce));
    }
    expect(nonces.size).toBe(3);
    for (const [fwd] of entrypoint.fetch.mock.calls) {
      expect(fwd.url).toBe('https://his.fm/?theme=interval&_hisfm_r=test-revision');
      expect([...fwd.headers]).toEqual([]);
    }

    // Real gateway -> publicContentResponse delegation for HTML, RSS, 304, HEAD and thumbnails
    await env.MEDIA.put('productions/p-feed/ep.mp3', new Uint8Array([1, 2, 3, 4]), {
      httpMetadata: { contentType: 'audio/mpeg' },
    });
    await env.DB.prepare(
      "UPDATE episodes SET audio_url = '/media/productions/p-feed/ep.mp3', audio_size_bytes = 4, audio_mime_type = 'audio/mpeg', audio_meta_url = '/media/productions/p-feed/ep.mp3' WHERE id = ?",
    )
      .bind(pub.id)
      .run();
    entrypoint.fetch.mockImplementation(async (innerReq: Request) => {
      const inner = await publicContentResponse(innerReq, prod);
      const headers = new Headers(inner.headers);
      headers.set('CF-Cache-Status', 'HIT');
      return new Response(inner.body, { status: inner.status, headers });
    });
    const realFeed = await worker.fetch(new Request('https://his.fm/feed.xml'), prod, context);
    expect(realFeed.status).toBe(200);
    expect(realFeed.headers.get('X-Public-Cache')).toBe('HIT');
    expect(realFeed.headers.get('Cache-Control')).toBe(PUBLIC_FEED_DELIVERY_CACHE_CONTROL);
    expect(realFeed.headers.has('Cache-Tag')).toBe(false);
    const feedEtag = realFeed.headers.get('ETag') ?? '';
    expect(feedEtag).toMatch(/^"[a-f0-9]{64}"$/);

    // Conditional 304 on RSS preserves PUBLIC_FEED_DELIVERY_CACHE_CONTROL (never clobbered to no-store)
    const feed304 = await worker.fetch(
      new Request('https://his.fm/feed.xml', { headers: { 'If-None-Match': feedEtag } }),
      prod,
      context,
    );
    expect(feed304.status).toBe(304);
    expect(feed304.headers.get('Cache-Control')).toBe(PUBLIC_FEED_DELIVERY_CACHE_CONTROL);
    expect(feed304.headers.get('ETag')).toBe(feedEtag);

    // Category feed 200 and missing category feed 404 keep no-store
    const catFeed = await worker.fetch(new Request('https://his.fm/feeds/learning.xml'), prod, context);
    expect(catFeed.status).toBe(200);
    expect(catFeed.headers.get('Cache-Control')).toBe(PUBLIC_FEED_DELIVERY_CACHE_CONTROL);
    const missingFeed = await worker.fetch(new Request('https://his.fm/feeds/missing.xml'), prod, context);
    expect(missingFeed.status).toBe(404);
    expect(missingFeed.headers.get('Cache-Control')).toBe('no-store');

    // /media/* 304 preserves Cache-Control instead of no-store
    await env.MEDIA.put('covers/c.webp', 'bytes', { httpMetadata: { contentType: 'image/webp' } });
    const mediaFirst = await worker.fetch(new Request('https://his.fm/media/covers/c.webp'), prod, context);
    const media304 = await worker.fetch(
      new Request('https://his.fm/media/covers/c.webp', {
        headers: { 'If-None-Match': mediaFirst.headers.get('ETag') ?? '' },
      }),
      prod,
      context,
    );
    expect(media304.status).toBe(304);
    expect(media304.headers.get('Cache-Control')).not.toBe('no-store');

    entrypoint.fetch.mockReset();
    await env.DB.prepare('INSERT INTO category_id_aliases VALUES (?,?)').bind('old-cat', 'learning').run();
    expect((await worker.fetch(req('/episodes?category=old-cat'), prod, context)).status).toBe(301);
    for (const u of ['http://his.fm/about?x=1', 'https://www.his.fm/about?x=1', 'https://his.fm/about/'])
      expect((await worker.fetch(new Request(u), prod, context)).status).toBe(308);
    expect((await worker.fetch(new Request('https://his.fm/admin/api/episodes'), prod, context)).status).toBe(
      401,
    );
    expect((await worker.fetch(new Request('https://his.fm/api/episodes'), prod, context)).status).toBe(200);
    expect((await worker.fetch(new Request('https://his.fm/?utm_source=ext'), prod, context)).status).toBe(
      200,
    );
    expect((await worker.fetch(req('/'), env, context)).status).toBe(200);
    expect(entrypoint.fetch).not.toHaveBeenCalled();

    // Thumbnail forwards independent _hisfm_t render revision (NOT _hisfm_r) and strips Cache-Tag
    entrypoint.fetch.mockResolvedValueOnce(
      new Response('img', {
        headers: { 'Content-Type': 'image/webp', 'Cache-Tag': 'public-thumb,ep-a-one' },
      }),
    );
    const img = await worker.fetch(
      new Request('https://his.fm/media/episode-thumbnails/one/1/stillwood/480.webp'),
      prod,
      context,
    );
    expect(img.headers.get('X-Public-Cache')).toBe('UNKNOWN');
    expect(img.headers.has('Cache-Tag')).toBe(false);
    expect(entrypoint.fetch.mock.calls[0][0].url).toBe(
      `https://his.fm/media/episode-thumbnails/one/1/stillwood/480.webp?_hisfm_t=${PUBLIC_THUMBNAIL_RENDER_REVISION}`,
    );

    const jwt = await token();
    // Draft production creation does NOT trigger public cache purge
    const draftProd = await worker.fetch(
      new Request('https://his.fm/admin/api/productions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://his.fm',
          'Cf-Access-Jwt-Assertion': jwt,
        },
        body: JSON.stringify(brief),
      }),
      prod,
      context,
    );
    expect(draftProd.status).toBe(201);
    expect(entrypoint.invalidate).not.toHaveBeenCalled();

    const cur = (await (await call('/admin/api/seo')).json()) as { seo: { version: number } };
    const putSeo = (v: number) =>
      worker.fetch(
        new Request('https://his.fm/admin/api/seo', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://his.fm',
            'Cf-Access-Jwt-Assertion': jwt,
          },
          body: JSON.stringify({ version: v, defaultTitle: `Purge ${v}` }),
        }),
        prod,
        context,
      );
    expect((await putSeo(cur.seo.version)).status).toBe(200);
    expect(entrypoint.invalidate).toHaveBeenCalledExactlyOnceWith(['public-html', 'public-feed']);
    expect((await putSeo(cur.seo.version)).status).toBe(409);
    expect(entrypoint.invalidate).toHaveBeenCalledOnce();
    entrypoint.invalidate.mockRejectedValueOnce(new Error('Purge down'));
    const errLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const committed = await putSeo(cur.seo.version + 1);
      expect(committed.status).toBe(200);
      expect(committed.headers.get('X-Public-Cache')).toBe('invalidation-failed');
      expect(errLog).toHaveBeenCalledWith(expect.stringContaining('public_cache_purge_failed'));
    } finally {
      errLog.mockRestore();
    }

    // Pending purge rows persisted in D1 are drained by POST /admin/api/cache/purge and scheduled()
    const pendingCount = await env.DB.prepare(
      'SELECT COUNT(*) AS count FROM public_cache_pending_purges',
    ).first<{ count: number }>();
    expect(pendingCount?.count).toBe(2);
    const recover = await worker.fetch(
      new Request('https://his.fm/admin/api/cache/purge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://his.fm',
          'Cf-Access-Jwt-Assertion': jwt,
        },
        body: JSON.stringify({ scope: 'pending' }),
      }),
      prod,
      context,
    );
    expect(recover.status).toBe(200);
    expect(await recover.json()).toEqual({ ok: true, purgedCount: 2, remainingCount: 0 });

    // Cron scheduled() replays any pending purges before storage GC
    await env.DB.prepare(
      'INSERT INTO public_cache_pending_purges (tag, generation, failed_at) VALUES (?, ?, ?)',
    )
      .bind('public-feed', 'cron-gen', '2026-12-27T00:00:00.000Z')
      .run();
    await worker.scheduled?.({} as ScheduledController, prod, context);
    expect(
      (
        await env.DB.prepare('SELECT COUNT(*) AS count FROM public_cache_pending_purges').first<{
          count: number;
        }>()
      )?.count,
    ).toBe(0);
  });
});
