import { type Principal, type Scope, wavHeader } from '@his-fm/contracts';
import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'bun:test';
import { tinyMp3Bytes } from '../../../../packages/contracts/src/mp3-fixtures.ts';
import type { Episode } from '../../src/shared/episode';
import { editorialPriority } from '../../src/shared/production';
import { routeAppearance } from '../../worker/appearance';
import { routeBumpers } from '../../worker/bumpers';
import { routeCategories } from '../../worker/categories';
import {
  getEpisode,
  listAllEpisodes,
  listPublishedEpisodeSummaries,
  mutateEpisode,
} from '../../worker/episodes';
import { routeChannel } from '../../worker/management';
import { routeStorage } from '../../worker/storage';
import { agent, human } from './production-fixture';
import { agedEnv, createTestMiniflare, defaultEpisodeInput, origin, PNG_1X1 } from './worker-fixture';

vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });
let mf: Miniflare;
let env: Env;
const unscoped: Principal = { kind: 'agent', name: agent.name };
const gr = (...scopes: Scope[]): Principal => ({ ...agent, scopes });
const req = (m = 'GET', data?: unknown, path = '') =>
  new Request(`${origin}/admin/api/${path}`, {
    method: m,
    headers: { 'Content-Type': 'application/json' },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
const draft = {
  ...defaultEpisodeInput,
  slug: 'versioned-episode',
  episodeNumber: 1,
  title: 'Versioned episode',
  summary: 'Summary',
  transcript: '',
  coverUrl: '/images/cover.webp',
  category: 'life',
  tags: [],
  durationSeconds: 0,
  status: 'draft' as const,
  publishedAt: null,
  mentions: [],
};
const wav = new Uint8Array(48044);
wav.set(wavHeader(wav.length - 44));
const up = (type = 'audio/wav', bytes = wav, path = 'storage') =>
  new Request(`${origin}/admin/api/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': type },
    body: bytes,
  });
const err = (p: Promise<unknown>, status: number) => expect(p).rejects.toMatchObject({ status });

beforeAll(async () => {
  ({ miniflare: mf, env } = await createTestMiniflare('resource-test', { dbName: 'resources' }));
});
beforeEach(async () => {
  await env.DB.batch(
    ['media_provenance', 'productions', 'episodes', 'episode_number_claims', 'bumpers'].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
});
afterAll(() => mf.dispose());

it('rejects unsupported methods, unavailable storage and unscoped private calls', async () => {
  for (const fn of [
    () => routeAppearance(req('POST'), env, human),
    () => routeChannel(req('PATCH'), env, human),
    () => mutateEpisode(req('GET'), env.DB, human),
    () => mutateEpisode(req('PUT'), env.DB, human),
    () => mutateEpisode(req('POST'), env.DB, human, 'unexpected'),
  ])
    await err(fn(), 405);
  await err(mutateEpisode(req('PUT', { ...draft, version: 1 }), env.DB, human, 'missing'), 404);
  await err(routeBumpers(req(), env, human, 'missing'), 404);
  await err(routeBumpers(req('DELETE', undefined, '?version=1'), env, human, 'missing'), 404);

  const down = {
    ...env,
    DB: {
      prepare: () => ({
        bind() {
          return this;
        },
        run: async () => ({}),
        first: async () => null,
      }),
    } as unknown as D1Database,
  };
  await err(routeAppearance(req(), down, human), 503);
  expect(await (await routeChannel(req(), down, human)).json()).toEqual({ priority: [...editorialPriority] });
  await err(routeCategories(req('POST', { name: 'N', icon: 'leaf', color: 'teal' }), down, human), 503);

  for (const fn of [
    () => routeCategories(req(), env, unscoped),
    () => routeChannel(req(), env, unscoped),
    () => routeAppearance(req(), env, unscoped),
    () => routeBumpers(req(), env, unscoped),
    () => routeStorage(req('GET', undefined, 'storage'), env, unscoped),
    () => listAllEpisodes(env.DB),
    () => getEpisode(env.DB, 'missing', false),
    () => listAllEpisodes(env.DB, unscoped),
    () => getEpisode(env.DB, 'missing', false, unscoped),
    () => mutateEpisode(req('POST', draft), env.DB, unscoped),
    () => routeCategories(req('POST'), env, unscoped),
    () => routeCategories(req('PUT'), env, unscoped, 'manager-notes'),
    () => routeCategories(req('DELETE'), env, unscoped, 'manager-notes'),
    () => routeChannel(req('PUT'), env, unscoped),
    () => routeAppearance(req('PUT'), env, unscoped),
    () => routeBumpers(req('POST'), env, unscoped),
    () => routeBumpers(req('PUT'), env, unscoped, 'missing'),
    () => routeBumpers(req('DELETE'), env, unscoped, 'missing'),
    () => routeStorage(req('POST', undefined, 'storage/cleanup'), env, unscoped),
    () => routeStorage(req('DELETE', undefined, 'storage/object'), env, unscoped),
  ])
    await err(fn(), 403);
  expect(await listPublishedEpisodeSummaries(env.DB)).toEqual([]);
});

it('versions standalone episodes, enforces publish/delete scopes and bounds request bodies', async () => {
  const ed = gr('episodes:write');
  const ep = (m: string, d?: unknown, actor = ed, id?: string, p = '') =>
    mutateEpisode(req(m, d, p), env.DB, actor, id);
  const { episode } = (await (await ep('POST', draft)).json()) as {
    episode: Pick<Episode, 'id' | 'version'>;
  };
  expect(episode.version).toBe(1);
  expect((await listAllEpisodes(env.DB, gr('episodes:read')))[0].id).toBe(episode.id);
  expect((await getEpisode(env.DB, episode.id, false, gr('episodes:read'))).version).toBe(1);
  await err(ep('PUT', draft, ed, episode.id), 400);
  expect(await (await ep('PUT', { ...draft, title: 'Rev', version: 1 }, ed, episode.id)).json()).toEqual({
    episode: { id: episode.id, version: 2 },
  });
  await err(ep('PUT', { ...draft, version: 1 }, ed, episode.id), 409);

  const pub = { ...draft, version: 2, status: 'published', publishedAt: '2020-01-01T00:00:00Z' };
  await err(ep('PUT', pub, ed, episode.id), 403);
  await ep('PUT', pub, gr('episodes:write', 'episodes:publish'), episode.id);
  expect((await getEpisode(env.DB, draft.slug, true)).status).toBe('published');
  await err(ep('PUT', { ...draft, version: 3 }, ed, episode.id), 403);

  await env.DB.prepare('UPDATE episodes SET source_production_id=? WHERE id=?')
    .bind('source', episode.id)
    .run();
  await err(ep('PUT', { ...draft, version: 3 }, human, episode.id), 409);
  await err(ep('DELETE', undefined, human, episode.id, '?version=3'), 409);
  expect(await (await ep('PATCH', { featured: true, version: 3 }, ed, episode.id)).json()).toEqual({
    episode: { id: episode.id, version: 4 },
  });
  expect(await getEpisode(env.DB, episode.id, false, human)).toMatchObject({
    version: 4,
    featured: true,
    sourceProductionId: 'source',
  });
  await err(ep('PATCH', { featured: false, version: 3 }, ed, episode.id), 409);
  await err(ep('PATCH', { title: 'X', featured: false, version: 4 }, ed, episode.id), 400);

  const { episode: del } = (await (
    await ep('POST', { ...draft, slug: 'del-ep', episodeNumber: 2 }, human)
  ).json()) as { episode: Episode };
  await err(ep('DELETE', undefined, human, del.id), 400);
  await err(ep('DELETE', undefined, human, del.id, '?version=2'), 409);
  await err(ep('DELETE', undefined, ed, del.id, '?version=1'), 403);
  expect((await ep('DELETE', undefined, gr('episodes:delete'), del.id, '?version=1')).status).toBe(204);
  await err(getEpisode(env.DB, del.id, false, human), 404);

  await err(ep('POST', draft, human), 409);
  for (const [headers, body, status] of [
    [{}, JSON.stringify(draft), 415],
    [{ 'Content-Type': 'application/json' }, undefined, 400],
    [{ 'Content-Type': 'application/json' }, '{', 400],
    [{ 'Content-Type': 'application/json', 'Content-Length': '512001' }, '{}', 413],
    [{ 'Content-Type': 'application/json' }, 'x'.repeat(512001), 413],
  ] as const)
    await err(mutateEpisode(new Request(origin, { method: 'POST', headers, body }), env.DB, human), status);
  await err(ep('POST', { ...draft, slug: 'sched', publishedAt: '2030-01-01T00:00:00Z' }, ed), 403);
});

it('handles categories legacy prompts, channel priority, appearance versions and bumpers', async () => {
  const fields = { name: 'Private', icon: 'leaf', color: 'teal' };
  const { category: saved } = (await (await routeCategories(req('POST', fields), env, human)).json()) as {
    category: { id: string };
  };
  const meta = gr('categories:read', 'categories:write');
  expect(await (await routeCategories(req(), env, meta, saved.id)).json()).toMatchObject({
    category: { id: saved.id, version: 1 },
  });
  expect(JSON.stringify(await (await routeCategories(req(), env, meta)).json())).not.toContain('prompt');
  await routeCategories(req('PUT', { ...fields, name: 'Renamed', version: 1 }), env, meta, saved.id);
  expect(
    await (await routeCategories(req(), env, gr('categories:read', 'prompts:read'), saved.id)).json(),
  ).toMatchObject({
    category: { name: 'Renamed', version: 2 },
  });
  for (const [m, b, actor, id, s] of [
    ['PUT', { ...fields, prompt: 'S', version: 2 }, meta, saved.id, 403],
    ['PUT', { ...fields, prompt: 'S', version: 2 }, gr('categories:write', 'prompts:write'), saved.id, 400],
    [
      'PUT',
      { prompt: 'S', version: 2 },
      gr('categories:write', 'prompts:write', 'prompts:read'),
      saved.id,
      400,
    ],
    ['PUT', { version: 4 }, meta, saved.id, 400],
    ['POST', { ...fields, prompt: 'S' }, meta, undefined, 403],
    ['POST', { ...fields, prompt: 'S' }, human, undefined, 400],
  ] as const)
    await err(routeCategories(req(m, b), env, actor, id), s);

  for (const [actor, s] of [
    [gr('prompts:write'), 405],
    [human, 405],
    [gr('prompts:read'), 403],
  ] as const)
    await err(routeChannel(req('PUT', { version: 1, content: 'x' }), env, actor), s);
  expect(await (await routeChannel(req(), env, gr('prompts:read'))).json()).toEqual({
    priority: [...editorialPriority],
  });

  const { appearance: app } = (await (await routeAppearance(req(), env, gr('appearance:read'))).json()) as {
    appearance: { version: number; theme: string };
  };
  expect(
    await (
      await routeAppearance(
        req('PUT', { theme: app.theme, version: app.version }),
        env,
        gr('appearance:write'),
      )
    ).json(),
  ).toMatchObject({
    appearance: { version: app.version + 1, updatedBy: agent.name },
  });
  await err(routeAppearance(req('PUT', { theme: app.theme, version: app.version }), env, human), 409);

  const ack = (await (
    await routeBumpers(up('audio/wav', wav, 'bumpers?name=Opening&position=intro'), env, gr('bumpers:write'))
  ).json()) as {
    bumper: { id: string; version: number };
  };
  const { bumper: bmp } = (await (
    await routeBumpers(req(), env, gr('bumpers:read'), ack.bumper.id)
  ).json()) as {
    bumper: { id: string; key: string };
  };
  const edit = { version: 1, name: 'Closing', position: 'outro' };
  expect(await (await routeBumpers(req('PUT', edit), env, gr('bumpers:write'), bmp.id)).json()).toEqual({
    bumper: { id: bmp.id, version: 2 },
  });
  await err(routeBumpers(req('PUT', edit), env, human, bmp.id), 409);
  await err(routeBumpers(req('DELETE'), env, human, bmp.id), 400);
  await err(routeBumpers(req('DELETE', undefined, '?version=1'), env, human, bmp.id), 409);
  for (const [k, v] of [
    ['settings', { intro: { key: bmp.key } }],
    ['snapshot', { introKey: bmp.key }],
  ] as const) {
    await env.DB.prepare('DELETE FROM media_provenance').run();
    await env.DB.prepare('INSERT INTO media_provenance VALUES (?,?)').bind(k, JSON.stringify(v)).run();
    await err(routeBumpers(req('DELETE', undefined, '?version=2'), env, human, bmp.id), 409);
  }
  await env.DB.prepare('DELETE FROM media_provenance').run();
  expect(
    (await routeBumpers(req('DELETE', undefined, '?version=2'), env, gr('bumpers:delete'), bmp.id)).status,
  ).toBe(204);
  expect(await env.MEDIA.head(bmp.key)).not.toBeNull();
});

it('validates storage uploads, key collisions, grace windows and reference revalidation', async () => {
  await err(routeStorage(up(), env, unscoped), 403);
  for (const [r, s] of [
    [up('image/svg+xml', new TextEncoder().encode('<svg/>')), 415],
    [up('image/png'), 415],
    [up('audio/wav', wav, 'storage?key=images/hero.wav'), 400],
    [up('audio/wav', new Uint8Array(2)), 415],
    [up('audio/wav', new Uint8Array([...wav, 0])), 415],
    [up('image/jpeg', PNG_1X1), 415],
    [new Request(`${origin}/admin/api/storage`, { method: 'POST' }), 415],
  ] as const)
    await err(routeStorage(r, env, human), s);
  await err(
    routeBumpers(up('audio/wav', new Uint8Array([...wav, 0]), 'bumpers?name=E&position=intro'), env, human),
    400,
  );
  const big = up();
  big.headers.set('Content-Length', String(26 * 1024 * 1024));
  await err(routeStorage(big, env, human), 413);

  const sw = gr('storage:write');
  const { object } = (await (await routeStorage(up(), env, sw)).json()) as {
    object: { key: string; version: string };
  };
  expect(object.key).toMatch(/^uploads\/[a-f0-9-]+\.wav$/);
  const { object: mp3 } = (await (await routeStorage(up('audio/mpeg', tinyMp3Bytes), env, sw)).json()) as {
    object: { key: string };
  };
  expect(mp3.key).toMatch(/^uploads\/[a-f0-9-]+\.mp3$/);

  const vk = 'reference/voices/elevenlabs-Bill.mp3';
  const enc = encodeURIComponent;
  for (const denied of [
    up('audio/mpeg', tinyMp3Bytes, `storage?key=${enc('uploads/evil.mp3')}`),
    up('audio/wav', wav, `storage?key=${enc(vk)}`),
    up('audio/mpeg', tinyMp3Bytes, `storage?key=${enc(vk)}&evil=1`),
    up('audio/mpeg', tinyMp3Bytes, `storage?key=${enc('reference/voices/../evil.mp3')}`),
  ])
    await expect(routeStorage(denied, env, sw)).rejects.toMatchObject({ status: expect.any(Number) });

  const v1 = (await (
    await routeStorage(up('audio/mpeg', tinyMp3Bytes, `storage?key=${enc(vk)}`), env, sw)
  ).json()) as { object: { key: string; version: string } };
  expect(v1.object.key).toBe(vk);
  expect(await env.MEDIA.head(vk)).toMatchObject({
    httpMetadata: { cacheControl: 'public, max-age=300, must-revalidate' },
  });
  const v2 = (await (
    await routeStorage(up('audio/mpeg', tinyMp3Bytes, `storage?key=${enc(vk)}`), env, sw)
  ).json()) as { object: { version: string } };
  expect(v2.object.version).not.toBe(v1.object.version);

  const delPath = `storage/object?key=${enc(object.key)}&version=${object.version}`;
  await err(routeStorage(req('DELETE', undefined, delPath), env, sw), 403);
  expect(
    await (await routeStorage(req('DELETE', undefined, delPath), env, gr('storage:delete'))).json(),
  ).toMatchObject({
    results: [{ status: 'skipped' }],
  });
  expect(
    await (await routeStorage(req('DELETE', undefined, delPath), agedEnv(env), gr('storage:delete'))).json(),
  ).toMatchObject({
    results: [{ status: 'deleted' }],
  });
  expect(await env.MEDIA.head(object.key)).toBeNull();

  const spy = vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001');
  try {
    const first = (await (await routeStorage(up('image/png', PNG_1X1), env, human)).json()) as {
      object: { key: string; version: string };
    };
    await err(routeStorage(up('image/png', PNG_1X1), env, human), 409);
    expect((await env.MEDIA.head(first.object.key))?.version).toBe(first.object.version);
    await routeBumpers(up('audio/wav', wav, 'bumpers?name=Orig&position=intro'), env, human);
    await err(routeBumpers(up('audio/wav', wav, 'bumpers?name=Dup&position=intro'), env, human), 409);
  } finally {
    spy.mockRestore();
  }

  const catObj = await env.MEDIA.put('uploads/cat-ref.webp', 'fixture');
  const speechObj = await env.MEDIA.put('uploads/speech-ref.wav', 'fixture');
  if (!catObj || !speechObj) throw new Error('Fixture upload failed');
  const refSlot = JSON.stringify([
    {
      id: 'editor',
      title: '编辑',
      body: `![R](/media/${catObj.key})`,
      order: 0,
      enabled: true,
      mode: 'override',
      version: 1,
      updatedAt: '2026-10-01T00:00:00Z',
      updatedBy: 'owner',
    },
  ]);
  await env.DB.prepare("UPDATE categories SET prompt_slots=? WHERE id='manager-notes'").bind(refSlot).run();
  await env.DB.prepare("INSERT INTO media_provenance VALUES ('ref',?)")
    .bind(JSON.stringify({ source: { key: speechObj.key } }))
    .run();
  try {
    const items = [catObj, speechObj].map(({ key, version }) => ({ key, version }));
    const res = await routeStorage(
      req('POST', { items }, 'storage/cleanup'),
      agedEnv(env),
      gr('storage:delete'),
    );
    expect(await res.json()).toMatchObject({ results: [{ status: 'skipped' }, { status: 'skipped' }] });
  } finally {
    await env.DB.prepare(
      "UPDATE categories SET prompt_slots=NULL, prompt_slots_version=0 WHERE id='manager-notes'",
    ).run();
  }
});
