import { scopePresets } from '@his-fm/contracts';
import { SignJWT } from 'jose';
import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'bun:test';
import { version } from '../../../../package.json';
import { themeChromeColor, themeFaviconPngSrc, themeFaviconSrc, themes } from '../../src/brand/themes';
import { appearanceSchema, themeIds } from '../../src/shared/appearance';
import type { Episode, EpisodeInput } from '../../src/shared/episode';
import {
  editorialPriority,
  type Production,
  productionAudioMaxBytes,
  productionAudioMaxDurationSeconds,
  productionAudioMp3MaxBytes,
} from '../../src/shared/production';
import worker from '../../worker';
import { productionCapabilities } from '../../worker/agent-api';
import {
  agentOpenApi,
  productionCapabilitiesSchema,
  productionResponseSchema,
  serviceCapabilitiesSchema,
  serviceManifestSchema,
} from '../../worker/agent-contract';
import { agent, brief, fixture, readyFixture } from './production-fixture';
import {
  audience,
  buildWorkerRequest,
  createWorkerEnv,
  createWorkerEpisode,
  defaultEpisodeInput,
  issuer,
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

const call = (path: string, init: RequestInit = {}, b = env) =>
  worker.fetch(buildWorkerRequest(path, cookie, init), b);
const st = async (path: string, init: RequestInit = {}, b = env) => (await call(path, init, b)).status;
const create = (changes: Partial<EpisodeInput> = {}) => createWorkerEpisode(env, cookie, changes);
const token = (claims: Record<string, unknown> = {}) => signAccessToken(privateKey, claims);

beforeAll(async () => {
  ({ miniflare, env, privateKey } = await createWorkerEnv('hisfm-management-test', 'his-fm-management-test'));
}, 30000);
beforeEach(async () => {
  cookie = await resetWorkerEnv(env);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await miniflare?.dispose();
});

describe('website appearance', () => {
  const saved = async () =>
    appearanceSchema.parse(
      ((await (await call('/admin/api/appearance')).json()) as { appearance: unknown }).appearance,
    );

  it('persists all 8 themes, redirects favicons, renders theme shell and guards auth/errors', async () => {
    let cur = await saved();
    expect(cur.theme).toBe('interval');
    const pub = await call('/api/appearance', { headers: { Cookie: '' } });
    expect(pub.headers.get('Cache-Control')).toBe('no-store');
    expect(await pub.json()).toEqual({ appearance: { theme: 'interval' } });

    for (const theme of themeIds) {
      const r = await call('/admin/api/appearance', {
        method: 'PUT',
        ...jsonBody({ version: cur.version, theme }),
      });
      expect(r.status).toBe(200);
      cur = appearanceSchema.parse(((await r.json()) as { appearance: unknown }).appearance);
      expect(cur.theme).toBe(theme);
      for (const method of ['GET', 'HEAD']) {
        const fav = await call('/favicon.svg', { method, headers: { Cookie: '' } });
        expect(fav.status).toBe(302);
        expect(fav.headers.get('Location')).toBe(`${origin}${themeFaviconSrc(theme)}`);
        expect(await fav.text()).toBe('');
      }
    }
    const race = await Promise.all(
      ['grove', 'interval'].map((theme) =>
        call('/admin/api/appearance', { method: 'PUT', ...jsonBody({ version: cur.version, theme }) }),
      ),
    );
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    cur = await saved();

    for (const bad of [
      { theme: 'unknown', version: cur.version },
      { theme: 'grove', version: 0 },
      { theme: 'grove', version: 1.5 },
      { theme: 'grove' },
      { theme: 'grove', version: cur.version, content: 'x' },
    ])
      expect(await st('/admin/api/appearance', { method: 'PUT', ...jsonBody(bad) })).toBe(400);
    expect(await st('/admin/api/appearance', { method: 'DELETE' })).toBe(405);
    expect(await st('/favicon.svg', { method: 'POST' })).toBe(405);
    expect(await st('/api/appearance', { method: 'PUT', ...jsonBody(cur) })).toBe(405);
    for (const method of ['GET', 'PUT'])
      expect(
        await st('/admin/api/appearance', { method, headers: { Cookie: '', Authorization: 'Bearer t' } }),
      ).toBe(401);
    const xOrigin = new Request(`${origin}/admin/api/appearance`, {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: 'https://other.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: 'grove', version: cur.version }),
    });
    expect((await worker.fetch(xOrigin, env)).status).toBe(403);

    const shellEnv = {
      ...env,
      ASSETS: {
        fetch: async () =>
          new Response(
            '<html><head><meta name="theme-color" content="#fff" /><link rel="icon" href="/favicon.svg" /></head><body><div id="root"></div></body></html>',
          ),
      },
    } as unknown as Env;
    for (const theme of themeIds) {
      const html = await (await call(`/about?theme=${theme}`, {}, shellEnv)).text();
      expect(html.match(/rel="icon"/g)).toHaveLength(2);
      expect(html).toContain(`href="${themeFaviconSrc(theme)}"`);
      expect(html).toContain(`href="${themeFaviconPngSrc(theme)}"`);
      expect(html).toContain(`content="${themes[theme].palette[1]}"`);
      expect(html).toContain(`--public-chrome:${themes[theme].palette[1]}`);
    }
    for (const path of ['/', '/episodes', '/about?theme=unknown', '/not-found']) {
      const html = await (await call(path, {}, shellEnv)).text();
      expect(html).toContain(`content="${themeChromeColor(cur.theme, path.split('?')[0])}"`);
    }

    await env.DB.prepare('DELETE FROM site_appearance').run();
    try {
      for (const p of ['/api/appearance', '/admin/api/appearance', '/favicon.svg'])
        expect(await st(p)).toBe(503);
    } finally {
      await env.DB.prepare('INSERT INTO site_appearance VALUES (1,?,?,?,?)')
        .bind(cur.version, cur.theme, cur.updatedAt, cur.updatedBy)
        .run();
    }
  });
});

describe('editor CRUD, auth boundaries and media', () => {
  it('handles episode CRUD, claims, conflicts, validation, body limits and DB errors', async () => {
    const ep = await create();
    expect(ep.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await (await call('/admin/api/episodes')).json()).toEqual({ episodes: [ep] });
    expect(await (await call(`/admin/api/episodes/${ep.id}`)).json()).toEqual({ episode: ep });
    const up = await call(`/admin/api/episodes/${ep.id}`, {
      method: 'PUT',
      ...jsonBody({
        ...input,
        version: ep.version,
        title: '今晚先到这里',
        status: 'draft',
        publishedAt: null,
        featured: true,
      }),
    });
    const saved = ((await up.json()) as { episode: Episode }).episode;
    expect(saved).toMatchObject({ id: ep.id, title: '今晚先到这里', status: 'draft', featured: true });
    expect(await (await call('/api/episodes')).json()).toEqual({ episodes: [] });
    expect(await st(`/admin/api/episodes/${ep.id}?version=${saved.version}`, { method: 'DELETE' })).toBe(204);
    expect(await st(`/admin/api/episodes/${ep.id}`)).toBe(404);

    const e2 = await create({ status: 'draft', publishedAt: null, episodeNumber: 1 });
    const put = (id: string, data: unknown) =>
      call(`/admin/api/episodes/${id}`, { method: 'PUT', ...jsonBody(data) });
    const v2 = (
      (await (
        await put(e2.id, {
          ...input,
          version: 1,
          slug: e2.slug,
          episodeNumber: 1,
          status: 'draft',
          publishedAt: null,
        })
      ).json()) as { episode: Episode }
    ).episode;
    await env.DB.prepare('INSERT INTO episode_number_claims VALUES (?,?,?,?)')
      .bind(e2.category, 50, 'blk', 'production')
      .run();
    expect(
      (await put(e2.id, { ...input, version: v2.version, slug: e2.slug, episodeNumber: 50 })).status,
    ).toBe(409);
    expect(
      (
        await put(e2.id, {
          ...input,
          version: 1,
          slug: e2.slug,
          episodeNumber: 2,
          status: 'draft',
          publishedAt: null,
        })
      ).status,
    ).toBe(409);

    const other = await create({ slug: 'other', episodeNumber: undefined });
    expect(
      await st('/admin/api/episodes', {
        method: 'POST',
        ...jsonBody({ ...input, episodeNumber: undefined }),
      }),
    ).toBe(409);
    expect((await put(other.id, { ...input, version: other.version })).status).toBe(409);
    expect((await put(other.id, { ...input, title: '缺版本' })).status).toBe(400);

    for (const bad of [
      { ...input, title: '' },
      { ...input, id: 'x' },
      { ...input, publishedAt: null },
      { ...input, coverUrl: 'javascript:alert(1)' },
    ])
      expect(await st('/admin/api/episodes', { method: 'POST', ...jsonBody(bad) })).toBe(400);
    expect(
      await st('/admin/api/episodes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{',
      }),
    ).toBe(400);
    expect(
      await st('/admin/api/episodes', { method: 'POST', headers: { 'Content-Type': 'application/json' } }),
    ).toBe(400);
    expect(await st('/admin/api/episodes', { method: 'POST', body: '{}' })).toBe(415);
    expect(await st('/admin/api/episodes', { method: 'POST' })).toBe(415);
    expect(
      await st('/admin/api/episodes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': '600000' },
        body: '{}',
      }),
    ).toBe(413);
    expect(
      await st('/admin/api/episodes', {
        method: 'POST',
        ...jsonBody({ ...input, transcript: 'a'.repeat(512001) }),
      }),
    ).toBe(413);

    const xReq = new Request(`${origin}/admin/api/episodes`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: 'https://else.example', 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    expect((await worker.fetch(xReq, env)).status).toBe(403);
    for (const [p, m, s] of [
      ['/admin/api/episodes', 'PATCH', 405],
      ['/admin/api/episodes/no-id', 'POST', 405],
      ['/admin/api/episodes/no-id', 'DELETE', 404],
      ['/admin/api/missing', 'GET', 404],
      ['/admin/api', 'GET', 404],
    ] as const)
      expect(await st(p, { method: m })).toBe(s);
    expect((await put('no-id', input)).status).toBe(404);
    expect((await call('/admin/episodes')).headers.get('Cache-Control')).toBe('no-store');

    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await env.DB.prepare('ALTER TABLE episodes RENAME TO episodes_bak').run();
    try {
      const fail = await call('/admin/api/episodes', { method: 'POST', ...jsonBody(input) });
      expect(fail.status).toBe(500);
      expect(spy).toHaveBeenCalledWith(expect.stringContaining('request_failed'));
    } finally {
      await env.DB.prepare('ALTER TABLE episodes_bak RENAME TO episodes').run();
      spy.mockRestore();
    }
  });

  it('enforces local sessions, Access JWT verification and R2 media streaming', async () => {
    const asset = new Response('<html><body>Studio</body></html>', {
      headers: { 'Content-Type': 'text/html', 'Cache-Control': 'public, max-age=3600' },
    });
    const setSpy = vi.spyOn(asset.headers, 'set').mockImplementation(() => {
      throw new TypeError('Immutable');
    });
    const loginShell = await call(
      '/login',
      {},
      { ...env, ASSETS: { ...env.ASSETS, fetch: async () => asset } },
    );
    expect(loginShell.headers.get('Cache-Control')).toBe('no-store');
    expect(setSpy).not.toHaveBeenCalled();

    expect(await (await call('/admin/api/session')).json()).toEqual({
      user: { email: 'editor@his.fm', name: null, avatar: null },
      mode: 'local',
    });
    const hash = (
      await env.DB.prepare('SELECT token_hash FROM local_sessions').first<{ token_hash: string }>()
    )?.token_hash;
    expect(hash).toHaveLength(64);
    expect((await call('/admin/api/dev-login', { method: 'POST' })).headers.get('Set-Cookie')).toContain(
      'HttpOnly; SameSite=Strict; Max-Age=28800; Secure',
    );
    const out = await call('/admin/api/logout', { method: 'POST' });
    expect(out.headers.get('Clear-Site-Data')).toBe('"cookies", "storage"');
    expect(await st('/admin/api/session')).toBe(401);

    cookie = 'hisfm_local_session=forged';
    expect(await st('/admin/api/session')).toBe(401);
    expect(await st('/admin')).toBe(200);
    const loop = await worker.fetch(
      new Request('http://127.0.0.1:7057/admin/api/dev-login', {
        method: 'POST',
        headers: { Origin: 'http://127.0.0.1:7057' },
      }),
      env,
    );
    expect(loop.headers.get('Set-Cookie')).not.toContain('; Secure');
    expect(
      (
        await worker.fetch(
          new Request(`${origin}/admin/api/dev-login`, {
            method: 'POST',
            headers: { Origin: 'https://evil.example' },
          }),
          env,
        )
      ).status,
    ).toBe(403);
    for (const h of ['his.fm', 'hisfm.dev.hexly.ai.evil.example'])
      expect(
        (
          await worker.fetch(
            new Request(`https://${h}/admin/api/dev-login`, {
              method: 'POST',
              headers: { Origin: `https://${h}` },
            }),
            env,
          )
        ).status,
      ).toBe(404);
    expect(await st('/admin/api/dev-login', { method: 'POST' }, { ...env, ENVIRONMENT: 'production' })).toBe(
      404,
    );

    const prod = { ...env, ENVIRONMENT: 'production' };
    const jwtH = { 'Cf-Access-Jwt-Assertion': await token() };
    expect(await (await call('/admin/api/session', { headers: jwtH }, prod)).json()).toMatchObject({
      mode: 'access',
      user: { email: 'editor@example.com' },
    });
    expect(await (await call('/admin/api/logout', { method: 'POST', headers: jwtH }, prod)).json()).toEqual({
      redirect: '/cdn-cgi/access/logout',
    });

    const badAud = await new SignJWT({ email: 'a@b.com', sub: '1' })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(issuer)
      .setAudience('bad')
      .setExpirationTime('5m')
      .sign(privateKey);
    const badIss = await new SignJWT({ email: 'a@b.com', sub: '1' })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer('https://bad.access')
      .setAudience(audience)
      .setExpirationTime('5m')
      .sign(privateKey);
    for (const jwt of [
      '',
      'bad',
      await token({ exp: 1 }),
      await token({ exp: undefined }),
      await token({ email: '' }),
      await token({ email: 42 }),
      await token({ sub: undefined }),
      badAud,
      badIss,
    ])
      expect(
        await st(
          '/admin/api/session',
          {
            headers: { 'Cf-Access-Jwt-Assertion': jwt, 'Cf-Access-Authenticated-User-Email': 'owner@his.fm' },
          },
          prod,
        ),
      ).toBe(401);
    for (const p of ['/admin', '/admin/episodes', '/admin/unknown'])
      expect((await call(p, {}, prod)).headers.get('Location')).toContain('cdn-cgi/access/login/his.fm');

    await env.MEDIA.put('covers/test.webp', 'image-content', { httpMetadata: { contentType: 'image/webp' } });
    const med = await call('/media/covers/test.webp');
    expect(await med.text()).toBe('image-content');
    expect(med.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(
      await st('/media/covers/test.webp', { headers: { 'If-None-Match': med.headers.get('ETag') ?? '' } }),
    ).toBe(304);
    expect(await (await call('/media/covers/test.webp', { method: 'HEAD' })).text()).toBe('');
    for (const [p, m, s] of [
      ['/media/missing', 'GET', 404],
      ['/media/', 'GET', 404],
      ['/media/a..b', 'GET', 404],
      ['/media/%00', 'GET', 404],
      ['/media/a.webp', 'POST', 405],
    ] as const)
      expect(await st(p, { method: m })).toBe(s);
  });
});

describe('agent discovery and real bearer routing', () => {
  it('serves discovery docs, enforces prompt-slot isolation and runs bearer REST workflow', async () => {
    for (const p of [
      '/api/agent',
      '/api/agent/',
      '/api/agent/openapi.json',
      '/api/agent/instructions',
      '/.well-known/api-catalog',
      '/llms.txt',
    ]) {
      const r = await call(p);
      expect(r.status).toBe(200);
      expect(r.headers.get('Link')).toContain('rel="service-desc"');
      expect(await (await call(p, { method: 'HEAD' })).text()).toBe('');
      expect((await call(p, { method: 'OPTIONS' })).headers.get('Allow')).toBe('GET, HEAD, OPTIONS');
      expect(await st(p, { method: 'POST' })).toBe(405);
    }
    expect(serviceManifestSchema.parse(await (await call('/api/agent')).json())).toMatchObject({
      protocol: 'REST',
      version,
    });
    expect((await call('/.well-known/api-catalog')).headers.get('Content-Type')).toBe(
      'application/linkset+json',
    );
    expect(await (await call('/api/agent/openapi.json')).json()).toEqual(agentOpenApi(origin));
    const inst = await (await call('/api/agent/instructions')).text();
    expect(inst).toContain('productions:approve');
    expect(inst).not.toContain('https://his.fm');
    const summary = await (await call('/llms.txt')).text();
    for (const f of ['/api/agent/channel/prompt-slots', '## Sister sites', '李征'])
      expect(summary).toContain(f);
    expect(summary).not.toContain('migration/dry-run');
    const diag = (agentOpenApi(origin).paths['/productions/{id}/assets/cover'].put?.summary ?? '').split(
      'Successful versioned',
    )[1];
    expect(inst).toContain(`Successful versioned${diag}`);

    const unauth = await call('/api/agent/me');
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('WWW-Authenticate')).toContain('Bearer');
    for (const p of ['/api/agent/productions', '/api/agent/capabilities', '/api/agent/channel'])
      expect(await st(p)).toBe(401);

    await env.DB.prepare('DELETE FROM channel_profile').run();
    expect(await (await call('/admin/api/channel')).json()).toEqual({ priority: [...editorialPriority] });
    expect(await st('/admin/api/channel', { method: 'PUT', ...jsonBody({ version: 1, content: 'x' }) })).toBe(
      405,
    );
    expect(await st('/admin/api/channel', { method: 'DELETE' })).toBe(405);
    const slots = [
      {
        id: 'positioning',
        title: '定位',
        body: '自定义定位：下班后。',
        order: 0,
        enabled: true,
        mode: 'override',
      },
    ];
    expect(
      await st('/admin/api/channel/prompt-slots', { method: 'PUT', ...jsonBody({ version: 0, slots }) }),
    ).toBe(200);
    expect(
      (
        await worker.fetch(
          new Request(`${origin}/admin/api/channel/prompt-slots`, {
            method: 'PUT',
            headers: { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' },
            body: JSON.stringify({ version: 1, slots }),
          }),
          env,
        )
      ).status,
    ).toBe(403);

    const secret = (await (
      await call('/admin/api/agent-tokens', {
        method: 'POST',
        ...jsonBody({
          name: 'Hermes',
          expiresInDays: 1,
          scopes: [...scopePresets.editor, 'productions:delete', 'storage:write'],
        }),
      })
    ).json()) as { token: string; record: { id: string } };
    const ag = (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `bearer ${secret.token}`);
      return worker.fetch(new Request(`${origin}/api/agent${path}`, { ...init, headers }), env);
    };
    const agSt = async (path: string, init: RequestInit = {}) => (await ag(path, init)).status;

    expect(await (await ag('/me')).json()).toMatchObject({
      actor: { kind: 'agent', name: expect.stringContaining('Hermes') },
    });
    expect(serviceCapabilitiesSchema.parse(await (await ag('/capabilities')).json()).audio).toEqual({
      execution: 'external',
      uploadMimeTypes: ['audio/wav', 'audio/mpeg'],
      maximumSeconds: productionAudioMaxDurationSeconds,
      maximumBytes: productionAudioMaxBytes,
      maximumMp3Bytes: productionAudioMp3MaxBytes,
    });
    expect(await agSt('/me', { method: 'POST' })).toBe(405);
    expect(await agSt('/productions', { method: 'PATCH' })).toBe(405);
    expect(await agSt('/channel', { method: 'PUT', ...jsonBody({ version: 1, content: 'x' }) })).toBe(403);
    expect(await agSt('/channel/prompt-slots', { method: 'PUT', ...jsonBody({ version: 1, slots }) })).toBe(
      403,
    );

    const created = await ag('/productions', { method: 'POST', ...jsonBody(brief) });
    expect(created.status).toBe(201);
    const p = productionResponseSchema.parse(((await created.json()) as { production: unknown }).production);
    expect(await agSt('/productions/')).toBe(200);
    expect(await (await ag(`/productions/${p.id}`)).json()).toMatchObject({
      production: p,
      categoryProfile: { id: p.category },
    });
    expect(await (await ag(`/productions/${p.id}/prompts`)).text()).toContain('自定义定位');
    for (const pubPath of [
      '/api/agent',
      '/api/agent/openapi.json',
      '/llms.txt',
      '/api/categories',
      '/api/episodes',
    ])
      expect(await (await call(pubPath)).text()).not.toContain('自定义定位');

    const cap = productionCapabilitiesSchema.parse(
      await (await ag(`/productions/${p.id}/capabilities`)).json(),
    );
    expect(cap.availableActions).toEqual(['submit_brief']);
    expect(
      await agSt(`/productions/${p.id}`, { method: 'PUT', ...jsonBody({ version: 999, intent: 'x' }) }),
    ).toBe(409);
    const ed = (
      (await (
        await ag(`/productions/${p.id}`, {
          method: 'PUT',
          ...jsonBody({ version: p.version, intent: 'REST edit' }),
        })
      ).json()) as { production: Production }
    ).production;
    const rev = (
      (await (
        await ag(`/productions/${p.id}/actions`, {
          method: 'POST',
          ...jsonBody({ version: ed.version, action: 'submit_brief' }),
        })
      ).json()) as { production: Production }
    ).production;
    expect(rev.stage).toBe('brief_review');
    expect(
      await agSt(`/productions/${p.id}/actions`, {
        method: 'POST',
        ...jsonBody({ version: rev.version, action: 'approve_brief' }),
      }),
    ).toBe(403);
    expect(
      await agSt(`/productions/${p.id}/assets/cover?version=${rev.version}`, {
        method: 'PUT',
        ...jsonBody({}),
      }),
    ).toBe(409);
    expect(
      await agSt(`/productions/${p.id}/audio`, { method: 'POST', ...jsonBody({ version: rev.version }) }),
    ).toBe(404);
    expect(await agSt(`/productions/${p.id}/publications`, { method: 'POST', ...jsonBody({}) })).toBe(403);
    for (const u of ['/production-settings', '/unknown', '/productions/missing/capabilities'])
      expect(await agSt(u)).toBe(404);

    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await env.DB.prepare('ALTER TABLE productions RENAME TO productions_bak').run();
    try {
      const fail = await ag('/productions');
      expect(fail.status).toBe(500);
      expect(fail.headers.get('Link')).toContain('service-desc');
      expect(await fail.json()).toMatchObject({ code: 'internal_error' });
    } finally {
      await env.DB.prepare('ALTER TABLE productions_bak RENAME TO productions').run();
      log.mockRestore();
    }
    expect(await agSt(`/productions/${p.id}?version=${rev.version}`, { method: 'DELETE' })).toBe(204);
    expect(await agSt(`/productions/${p.id}`)).toBe(404);
    await call(`/admin/api/agent-tokens/${secret.record.id}/revoke`, { method: 'POST' });
    expect(await agSt('/me')).toBe(401);

    const ready = readyFixture({ stage: 'production' });
    expect(productionCapabilities(ready, agent, origin)).toMatchObject({
      availableActions: ['submit_final'],
      canUploadAudio: false,
    });
    expect(productionCapabilities(fixture({ sources: [] }), agent, origin).availableActions).toEqual([]);
    expect(
      productionCapabilities(
        readyFixture({
          publications: [
            {
              platform: 'wechat',
              url: 'https://mp.weixin.qq.com/s/a',
              publishedAt: '2026-01-01',
              confirmedAt: '2026-01-01',
              confirmedBy: 'O',
              version: 1,
            },
          ],
        }),
        agent,
        origin,
      ).canDelete,
    ).toBe(false);
  });
});
