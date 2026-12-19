import { afterEach, describe, expect, it, vi } from 'bun:test';
import { brief, episodeFixture, fixture, readyFixture } from '../../tests/worker/production-fixture';
import { getEnvironment, selectEnvironment } from './environment';
import { emptyEpisode } from './model';
import {
  ApiError,
  adminService,
  appearanceService,
  categoryService,
  connectProduction,
  downloadCover,
  productionService,
  promptSlotsPath,
  promptSlotsService,
  request,
  siteSeoService,
  storageMediaUrl,
  storageService,
} from './service';

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
const fetchMock = vi.fn<FetchFn>();
vi.stubGlobal('fetch', fetchMock);
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllEnvs();
  vi.stubGlobal('localStorage', undefined);
});

const respond = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(
    new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: status === 204 ? undefined : { 'Content-Type': 'application/json' },
    }),
  );
const last = () => {
  const c = fetchMock.mock.calls.at(-1);
  if (!c) throw new Error('No request recorded');
  return { url: c[0], ...c[1] };
};

describe('admin transport, environment switching and cover download', () => {
  it('handles transport headers, 204, errors, environment switching, production connect and covers', async () => {
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => saved.get(k),
      setItem: (k: string, v: string) => saved.set(k, v),
    });
    expect(getEnvironment()).toBe('local');
    selectEnvironment('production');
    expect(getEnvironment()).toBe('production');
    respond({ episodes: [] });
    await adminService.list();
    expect(last()).toMatchObject({
      url: '/admin/remote-api/episodes',
      headers: { 'Content-Type': 'application/json', 'X-Hisfm-Remote': '1' },
    });
    respond({ mode: 'local' });
    await adminService.session();
    expect(last().url).toBe('/admin/api/session');
    selectEnvironment('local');
    vi.stubEnv('DEV', false);
    expect(getEnvironment()).toBe('production');
    selectEnvironment('production');
    expect([...saved.values()]).toEqual(['local']);
    respond({ episodes: [] });
    await adminService.list();
    expect(last().url).toBe('/admin/api/episodes');
    vi.unstubAllEnvs();

    respond({ mode: 'access' });
    await connectProduction();
    respond({ error: 'Expired' }, 401);
    respond({ connected: true });
    respond({ mode: 'access' });
    await connectProduction();
    respond({ error: 'Offline' }, 502);
    await expect(connectProduction()).rejects.toThrow('Offline');
    respond({ error: 'Expired' }, 401);
    respond({}, 401);
    await expect(connectProduction()).rejects.toThrow('生产登录未完成');
    fetchMock.mockRejectedValueOnce(new TypeError('Disconnected'));
    await expect(connectProduction()).rejects.toThrow('Disconnected');

    const ctrl = new AbortController();
    respond({ ok: true });
    expect(await request('/test', { signal: ctrl.signal, headers: { 'X-T': '1' } })).toEqual({ ok: true });
    expect(last()).toMatchObject({ signal: ctrl.signal, headers: { 'X-T': '1' } });
    respond(null, 204);
    expect(await request('/test')).toBeUndefined();
    respond({ error: '冲突' }, 409);
    await expect(request('/test')).rejects.toMatchObject({ name: 'ApiError', message: '冲突', status: 409 });
    fetchMock.mockResolvedValueOnce(new Response('<html>Login</html>', { status: 401 }));
    await expect(request('/test')).rejects.toThrow('登录已失效，请重新登录');
    respond({ error: { nested: true } }, 500);
    await expect(request('/test')).rejects.toThrow('暂时无法完成操作');
    expect(new ApiError('No', 403)).toBeInstanceOf(Error);

    const bytes = new Uint8Array([137, 80, 78, 71]);
    fetchMock.mockResolvedValueOnce(new Response(bytes, { headers: { 'Content-Type': 'image/png' } }));
    const blob = await downloadCover('productions', 'a/b', 7, 'window-seat');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
    expect(last().url).toBe('/admin/api/productions/a%2Fb/cover.png?theme=window-seat&version=7');
    fetchMock.mockResolvedValueOnce(new Response('<html/>', { headers: { 'Content-Type': 'text/html' } }));
    await expect(downloadCover('episodes', 'one', 1, 'interval')).rejects.toThrow('服务器未返回封面图片');
  });

  it('covers episode, production, category, prompt-slot, SEO, storage and appearance adapters', async () => {
    const signal = new AbortController().signal;
    const prod = fixture();
    const cases: Array<[() => Promise<unknown>, string, string | undefined, unknown, number?]> = [
      [() => adminService.login(), '/admin/api/dev-login', 'POST', { mode: 'local' }],
      [() => adminService.logout(), '/admin/api/logout', 'POST', null, 204],
      [
        () => adminService.get('a/b', signal),
        '/admin/api/episodes/a%2Fb',
        undefined,
        { episode: emptyEpisode },
      ],
      [() => adminService.create(emptyEpisode), '/admin/api/episodes', 'POST', { episode: emptyEpisode }],
      [
        () => adminService.update('a/b', emptyEpisode, 3),
        '/admin/api/episodes/a%2Fb',
        'PUT',
        { episode: emptyEpisode },
      ],
      [() => adminService.remove('a/b', 4), '/admin/api/episodes/a%2Fb?version=4', 'DELETE', null, 204],
      [() => productionService.list(signal), '/admin/api/productions', undefined, { productions: [prod] }],
      [
        () => productionService.get('a/b', signal),
        '/admin/api/productions/a%2Fb',
        undefined,
        { production: prod },
      ],
      [() => productionService.create(brief), '/admin/api/productions', 'POST', { production: prod }],
      [
        () => productionService.update('a/b', 4, { transcript: 't' }),
        '/admin/api/productions/a%2Fb',
        'PUT',
        { production: prod },
      ],
      [
        () => productionService.action('a/b', { version: 4, action: 'revise_script', feedback: 'f' }),
        '/admin/api/productions/a%2Fb/actions',
        'POST',
        { production: prod },
      ],
      [
        () =>
          productionService.publish('a/b', 6, {
            platform: 'wechat',
            url: 'https://mp.weixin.qq.com/s/t',
            publishedAt: '2026-09-25T00:00:00Z',
          }),
        '/admin/api/productions/a%2Fb/publications',
        'POST',
        { production: prod },
      ],
      [
        () => productionService.remove('a/b', 7),
        '/admin/api/productions/a%2Fb?version=7',
        'DELETE',
        null,
        204,
      ],
      [
        () => productionService.detach('a/b', 10, 'audio'),
        '/admin/api/productions/a%2Fb/assets/audio?version=10',
        'DELETE',
        { production: prod },
      ],
      [() => productionService.tokens(signal), '/admin/api/agent-tokens', undefined, { tokens: [] }],
      [
        () => productionService.createToken('H', 30, ['productions:read']),
        '/admin/api/agent-tokens',
        'POST',
        { token: 't', record: { id: '1' } },
      ],
      [() => productionService.revokeToken('a/b'), '/admin/api/agent-tokens/a%2Fb/revoke', 'POST', null, 204],
      [() => productionService.deleteToken('a/b'), '/admin/api/agent-tokens/a%2Fb', 'DELETE', null, 204],
      [() => categoryService.list(signal), '/admin/api/categories', undefined, { categories: [] }],
      [
        () => categoryService.get('a/b', signal),
        '/admin/api/categories/a%2Fb',
        undefined,
        { category: { id: 'a/b' } },
      ],
      [
        () => categoryService.save({ name: 'T', icon: 'mic', color: 'blue', seo: {} }),
        '/admin/api/categories',
        'POST',
        { category: { id: 't' } },
      ],
      [
        () => categoryService.save({ name: 'T', icon: 'mic', color: 'blue', seo: {} }, 't', 2, 'r'),
        '/admin/api/categories/t',
        'PUT',
        { category: { id: 'r' } },
      ],
      [() => categoryService.remove('t', 3), '/admin/api/categories/t?version=3', 'DELETE', null, 204],
      [
        () => promptSlotsService.get(null, signal),
        '/admin/api/channel/prompt-slots',
        undefined,
        { version: 1, initialized: true, slots: [] },
      ],
      [
        () => promptSlotsService.save('a/b', 2, []),
        '/admin/api/categories/a%2Fb/prompt-slots',
        'PUT',
        { version: 3, initialized: true, slots: [] },
      ],
      [() => siteSeoService.read(signal), '/admin/api/seo', undefined, { seo: { version: 1 } }],
      [
        () => siteSeoService.save({ siteName: 'his.fm', version: 1 }),
        '/admin/api/seo',
        'PUT',
        { seo: { version: 2 } },
      ],
      [
        () => appearanceService.read(signal),
        '/admin/api/appearance',
        undefined,
        { appearance: { theme: 'grove', version: 1 } },
      ],
      [
        () => appearanceService.save({ theme: 'grove', version: 1 }),
        '/admin/api/appearance',
        'PUT',
        { appearance: { theme: 'grove', version: 2 } },
      ],
    ];
    for (const [fn, url, method, body, status = 200] of cases) {
      respond(body, status);
      await fn();
      expect(last().url).toBe(url);
      expect(last().method).toBe(method);
    }
    expect(promptSlotsPath('a/b')).toBe('/categories/a%2Fb/prompt-slots');

    const cover = new File(['img'], 'c.webp', { type: 'image/webp' });
    respond({ production: prod });
    await productionService.cover('a/b', 8, cover);
    expect(last()).toMatchObject({
      url: '/admin/api/productions/a%2Fb/assets/cover?version=8',
      body: cover,
      headers: { 'Content-Type': 'image/webp' },
    });
    for (const [file, mime] of [
      [new File(['w'], 'e.wav', { type: 'application/octet-stream' }), 'audio/wav'],
      [new File(['m'], 'e.mp3', { type: 'audio/mpeg' }), 'audio/mpeg'],
    ] as const) {
      respond({ production: prod });
      await productionService.audio('a/b', 9, file);
      expect(last().headers).toMatchObject({ 'Content-Type': mime });
    }

    vi.stubGlobal('localStorage', { getItem: () => 'local' });
    respond({ objects: [], cursor: null });
    await storageService.scan('a&b=c', signal);
    expect(last().url).toBe('/admin/api/storage?cursor=a%26b%3Dc');
    expect(storageMediaUrl('声音 & a.wav')).toBe(
      '/admin/api/storage/object?key=%E5%A3%B0%E9%9F%B3%20%26%20a.wav',
    );
    vi.stubGlobal('localStorage', { getItem: () => 'production' });
    respond({ results: [] });
    await storageService.cleanup([{ key: 'a', version: 'v2' }]);
    expect(last().url).toBe('/admin/remote-api/storage/cleanup');
    expect(storageMediaUrl('folder/声音.wav')).toBe('https://f.no.mt/folder/%E5%A3%B0%E9%9F%B3.wav');
    vi.stubEnv('DEV', false);
    expect(storageMediaUrl('x.wav')).toBe('/admin/api/storage/object?key=x.wav');
    vi.unstubAllEnvs();

    vi.stubGlobal('localStorage', { getItem: () => 'local' });
    const ready = readyFixture({ updatedAt: '2026-10-03T00:00:00Z' });
    const snap = episodeFixture({
      sourceProductionId: ready.id,
      publishedAt: '2026-10-03T00:00:00Z',
      updatedAt: '2026-10-06T00:00:00Z',
    });
    const eps = [1, 2, 4, 5].map((n) =>
      episodeFixture({
        id: String(n),
        episodeNumber: n,
        publishedAt: `2026-10-0${n}T00:00:00Z`,
        updatedAt: `2026-10-0${n}T00:00:00Z`,
      }),
    );
    fetchMock.mockImplementation((path) =>
      Promise.resolve(
        Response.json(
          String(path).endsWith('/categories')
            ? { categories: [{ id: 'life', name: '生活留白' }] }
            : String(path).endsWith('/episodes')
              ? { episodes: [...eps, snap] }
              : { productions: [ready, fixture({ id: 'coverless' })] },
        ),
      ),
    );
    const sources = await appearanceService.coverSources(signal);
    expect(sources.map((s) => s.id)).toEqual([
      'episode:5',
      'episode:4',
      `production:${ready.id}`,
      'episode:2',
    ]);
    expect(sources[0].categoryName).toBe('生活留白');
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        Response.json({ productions: [fixture()], episodes: [episodeFixture()], categories: [] }),
      ),
    );
    expect((await appearanceService.coverSources())[0].categoryName).toBe('life');
  });
});
