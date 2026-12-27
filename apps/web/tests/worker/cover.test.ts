import type { Scope } from '@his-fm/contracts';
import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'bun:test';
import { themeIds } from '../../src/shared/appearance';
import type { Episode } from '../../src/shared/episode';
import worker from '../../worker';
import { coverSource, routeCover } from '../../worker/cover';
import { loadCoverFonts } from '../../worker/cover-fonts';
import { renderCoverPng, withCoverRenderLock } from '../../worker/cover-raster';
import { getEpisode, mutateEpisode } from '../../worker/episodes';
import { HttpError } from '../../worker/http';
import { routeManagement } from '../../worker/management';
import { getProduction } from '../../worker/production-store';
import { agent, human, readyFixture } from './production-fixture';
import { putR2Fixture } from './r2-fixtures';
import {
  type AssetOverride,
  createTestMiniflare,
  defaultEpisodeInput,
  devLogin,
  mintAgentToken,
  origin,
  PNG_1X1,
} from './worker-fixture';

vi.mock('../../worker/cover-fonts', () => ({ loadCoverFonts: vi.fn() }));
vi.mock('../../worker/cover-raster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../worker/cover-raster')>()),
  renderCoverPng: vi.fn(),
}));
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const production = readyFixture({ title: '下班后，还要追多少个 AI？' });
let mf: Miniflare;
let env: Env;
let assets: string[];
let overrides: Map<string, AssetOverride>;
let episode: Episode;
let cookie: string;

const req = (path: string, init: RequestInit = {}) => new Request(`${origin}${path}`, init);
const coverReq = (query = 'theme=interval', method = 'GET') =>
  req(`/api/agent/productions/${production.id}/cover.png?${query}`, { method });
const granted = (...scopes: Scope[]) => ({ ...agent, scopes });

beforeAll(async () => {
  ({
    miniflare: mf,
    env,
    assetReads: assets,
    assetOverrides: overrides,
  } = await createTestMiniflare('finished-cover-test', {
    r2Fixture: true,
    publicAssets: true,
    mediaBaseUrl: 'https://f.no.mt',
  }));
});

beforeEach(async () => {
  await env.DB.batch([
    ...['productions', 'episodes', 'episode_number_claims', 'agent_tokens', 'local_sessions'].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
    env.DB.prepare('INSERT INTO productions VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
      production.id,
      production.version,
      production.stage,
      JSON.stringify(production),
      production.createdAt,
      production.updatedAt,
      'cover-test',
    ),
  ]);
  const created = await mutateEpisode(
    req('/admin/api/episodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...defaultEpisodeInput,
        slug: 'finished-cover-test',
        episodeNumber: 1,
        title: production.title,
        coverUrl: 'https://f.no.mt/cover.png',
        category: 'life',
        status: 'draft',
        publishedAt: null,
      }),
    }),
    env.DB,
    human,
  );
  episode = ((await created.json()) as { episode: Episode }).episode;
  await putR2Fixture(mf, 'cover.png', PNG_1X1);
  assets.length = 0;
  overrides.clear();
  vi.mocked(loadCoverFonts)
    .mockReset()
    .mockResolvedValue({
      fonts: [],
      families: { 'noto-sans-sc': 'Test Sans', 'noto-serif-sc': 'Test Serif', 'space-grotesk': 'Test Space' },
    });
  vi.mocked(renderCoverPng).mockReset().mockResolvedValue(PNG_1X1);
  cookie = await devLogin(env);
});

afterAll(() => mf.dispose());

describe('cover source resolution and PNG export', () => {
  it('resolves trusted local/media/CDN sources and rejects unsafe URLs', async () => {
    expect(coverSource(origin, 'https://f.no.mt', '/images/episode-01.webp')).toEqual({
      assetPath: '/images/episode-01.webp',
      key: null,
    });
    expect(coverSource(origin, '/media', `${origin}/media/a%20b.png`)).toEqual({
      assetPath: null,
      key: 'a b.png',
    });
    expect(coverSource(origin, 'https://cdn.test/podcast/', 'https://cdn.test/podcast/封面.webp')).toEqual({
      assetPath: null,
      key: '封面.webp',
    });
    expect(coverSource(origin, '/media', 'https://f.no.mt/images/episode-01.webp', true)).toEqual({
      assetPath: '/images/episode-01.webp',
      key: null,
    });
    for (const bad of [
      'http://[',
      'https://evil.test/a.png',
      'https://user:pass@cdn.test/podcast/a.png',
      'https://cdn.test/podcast/a.png?q=1',
      '/media/%zz',
      '/media/a%2f..%2fb.png',
      'data:image/png;base64,AAAA',
    ])
      expect(() => coverSource(origin, 'https://cdn.test/podcast', bad)).toThrow(
        expect.objectContaining({ status: 400 }),
      );
  });

  it.each(themeIds)('composes %s without mutating records or exposing transcripts', async (theme) => {
    const res = await routeManagement(
      coverReq(`theme=${theme}&version=1`),
      env,
      `/productions/${production.id}/cover.png`,
      granted('productions:read'),
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get('Content-Type')).toBe('image/png');
    expect(res?.headers.get('X-Cover-Theme')).toBe(theme);
    expect(res?.headers.get('Content-Disposition')).toContain(`his-fm-ep-008-${theme}.png`);
    const svg = vi.mocked(renderCoverPng).mock.calls[0][0];
    expect(svg).toContain('生活留白');
    expect(svg).not.toContain(production.transcript);
    expect(assets).toEqual([`/brand/frames/${theme}.svg`]);
    expect(await getProduction(env.DB, production.id)).toEqual(production);
  });

  it('enforces scopes, query/version/media/frame errors and isolate concurrency guard', async () => {
    expect((await routeCover(coverReq(), env, granted('episodes:read'), 'episodes', episode.id)).status).toBe(
      200,
    );
    await expect(
      routeCover(coverReq(), env, granted('productions:read'), 'episodes', episode.id),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      routeCover(coverReq(), env, granted('episodes:read'), 'productions', production.id),
    ).rejects.toMatchObject({ status: 403 });
    for (const q of ['', 'theme=invalid', 'theme=interval&version=0', 'theme=interval&theme=grove'])
      await expect(routeCover(coverReq(q), env, human, 'productions', production.id)).rejects.toMatchObject({
        status: 400,
      });
    await expect(
      routeCover(coverReq('theme=interval&version=9'), env, human, 'productions', production.id),
    ).rejects.toMatchObject({ status: 409 });
    await expect(routeCover(coverReq(), env, human, 'productions', 'missing')).rejects.toMatchObject({
      status: 404,
    });
    await env.DB.prepare("UPDATE productions SET data=json_set(data, '$.assets.cover', NULL) WHERE id=?")
      .bind(production.id)
      .run();
    await expect(routeCover(coverReq(), env, human, 'productions', production.id)).rejects.toMatchObject({
      status: 409,
    });

    // Oversize / corrupt / missing media & bad frame SVG
    await putR2Fixture(mf, 'cover.png', new Uint8Array(4 * 1024 * 1024 + 1));
    await expect(routeCover(coverReq(), env, human, 'episodes', episode.id)).rejects.toMatchObject({
      status: 413,
    });
    await env.MEDIA.put('cover.png', '<svg/>');
    await expect(routeCover(coverReq(), env, human, 'episodes', episode.id)).rejects.toMatchObject({
      status: 415,
    });
    await env.MEDIA.delete('cover.png');
    await expect(routeCover(coverReq(), env, human, 'episodes', episode.id)).rejects.toMatchObject({
      status: 404,
    });
    await putR2Fixture(mf, 'cover.png', PNG_1X1);
    overrides.set('/brand/frames/interval.svg', { body: '<html>bad</html>' });
    await expect(routeCover(coverReq(), env, human, 'episodes', episode.id)).rejects.toMatchObject({
      status: 503,
    });
    overrides.clear();

    // Renderer 503/413/422 + concurrent isolate guard
    vi.mocked(renderCoverPng).mockRejectedValueOnce(new HttpError(503, 'busy'));
    expect((await routeCover(coverReq(), env, human, 'episodes', episode.id)).status).toBe(503);
    vi.mocked(renderCoverPng).mockRejectedValueOnce(new HttpError(413, 'big'));
    await expect(routeCover(coverReq(), env, human, 'episodes', episode.id)).rejects.toMatchObject({
      status: 413,
    });
    vi.mocked(renderCoverPng).mockRejectedValueOnce(new Error('bad'));
    await expect(routeCover(coverReq(), env, human, 'episodes', episode.id)).rejects.toMatchObject({
      status: 422,
    });
    let finish!: (b: Uint8Array) => void;
    let started!: () => void;
    const ready = new Promise<void>((r) => {
      started = r;
    });
    vi.mocked(renderCoverPng).mockImplementationOnce(() => {
      started();
      return new Promise((r) => {
        finish = r;
      });
    });
    const first = routeCover(coverReq(), env, human, 'episodes', episode.id);
    await ready;
    const busy = await routeCover(coverReq(), env, human, 'episodes', episode.id);
    expect(busy.status).toBe(503);
    expect(busy.headers.get('Retry-After')).toBe('1');
    // Shared isolate lock also blocks concurrent public JPEG renderers while admin PNG export holds it
    await expect(withCoverRenderLock(async () => 'blocked')).rejects.toMatchObject({ status: 503 });
    finish(PNG_1X1);
    expect((await first).status).toBe(200);
    expect(await getEpisode(env.DB, episode.id, false, human)).toEqual(episode);
  });

  it('authenticates bearer and human cover routes and reports 405 Allow and 422', async () => {
    const path = `/episodes/${episode.id}/cover.png?theme=interval&version=1`;
    expect((await worker.fetch(req(`/api/agent${path}`), env)).status).toBe(401);
    expect((await worker.fetch(req(`/admin/api${path}`, { headers: { Cookie: cookie } }), env)).status).toBe(
      200,
    );
    const tok = await mintAgentToken(env, ['episodes:read']);
    const headers = { Authorization: `Bearer ${tok}` };
    expect((await worker.fetch(req(`/api/agent${path}`, { headers }), env)).status).toBe(200);
    const wrong = await worker.fetch(req(`/api/agent${path}`, { method: 'POST', headers }), env);
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get('Allow')).toBe('GET');
    vi.mocked(renderCoverPng).mockRejectedValueOnce(new Error('decode'));
    const bad = await worker.fetch(req(`/api/agent${path}`, { headers }), env);
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ code: 'invalid_cover' });
  });
});
