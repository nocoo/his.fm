import { readFileSync } from 'node:fs';
import { wavHeader } from '@his-fm/contracts';
import type { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'bun:test';
import { z } from 'zod';
import { tinyMp3Bytes } from '../../../../packages/contracts/src/mp3-fixtures.ts';
import type { Actor, Production } from '../../src/shared/production';
import { productionCapabilities } from '../../worker/agent-api';
import { authenticateAgent, routeAgentTokens } from '../../worker/agent-tokens';
import { readStoredProductionAudio, storeUploadedProductionAudio } from '../../worker/audio';
import {
  nextEpisodeNumberInCategory,
  publishSnapshotClaimSyncStatements,
} from '../../worker/episode-numbering';
import { HttpError, json, readBytes, readJson } from '../../worker/http';
import { publishProduction, routeProductions } from '../../worker/production';
import {
  getProduction,
  projectProduction,
  saveProduction,
  updateProduction,
} from '../../worker/production-store';
import { agent, brief, fixture, fullAgent, human, readyFixture } from './production-fixture';
import { createTestMiniflare, origin, PNG_1X1 } from './worker-fixture';

const assetAgent: Actor = { ...agent, scopes: [...(agent.scopes ?? []), 'storage:write'] };
const wav = new Uint8Array(48);
wav.set(wavHeader(4));
const pub = {
  version: 1,
  platform: 'wechat' as const,
  url: 'https://mp.weixin.qq.com/s/test',
  publishedAt: '2026-09-24T00:00:00.000Z',
};
let miniflare: Miniflare;
let env: Env;

function req(path: string, method = 'GET', data?: unknown, headers: Record<string, string> = {}) {
  const bin = data instanceof Uint8Array;
  return new Request(`${origin}${path}`, {
    method,
    headers: {
      Origin: origin,
      ...(bin
        ? {
            'Content-Type': path.includes('/audio') ? 'audio/wav' : 'image/png',
            'Content-Length': String(data.length),
          }
        : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(data === undefined ? {} : { body: bin ? Uint8Array.from(data) : JSON.stringify(data) }),
  });
}

async function call(
  path: string,
  method = 'GET',
  body?: unknown,
  actor: Actor = agent,
  bindings = env,
  headers?: Record<string, string>,
) {
  try {
    const r = req(path, method, body, headers);
    return (
      (await routeProductions(r, bindings, new URL(r.url).pathname, actor)) ??
      json({ error: 'Not found' }, 404)
    );
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    throw e;
  }
}

const st = async (...args: Parameters<typeof call>) => (await call(...args)).status;
async function ok(...args: Parameters<typeof call>) {
  const res = await call(...args);
  const body = (await res.json()) as { production: Production };
  expect(res.status, JSON.stringify(body)).toBeLessThan(300);
  return body.production;
}

async function insert(p: Production) {
  await env.DB.prepare(
    'INSERT INTO productions (id, version, stage, data, created_at, updated_at, write_id) VALUES (?,?,?,?,?,?,?)',
  )
    .bind(p.id, p.version, p.stage, JSON.stringify(p), p.createdAt, p.updatedAt, crypto.randomUUID())
    .run();
  return p;
}

const create = () => ok('/productions', 'POST', brief);
async function tok(path: string, method = 'GET', data?: unknown) {
  try {
    return await routeAgentTokens(req(path, method, data), env, path, human);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    throw e;
  }
}
const cov = (p: Production, bytes = PNG_1X1, mime = 'image/png', v = p.version) =>
  call(`/productions/${p.id}/assets/cover?version=${v}`, 'PUT', bytes, assetAgent, env, {
    'Content-Type': mime,
  });
const cdb = (db = env.DB) =>
  new Proxy(db, {
    get: (t, k, r) =>
      k === 'prepare'
        ? (s: string) => t.prepare(s.startsWith('UPDATE productions SET') ? `${s} AND version = -1` : s)
        : Reflect.get(t, k, r),
  });

beforeAll(async () => {
  ({ miniflare, env } = await createTestMiniflare('hisfm-production-test', { dbName: 'production-test' }));
  const bucket = env.MEDIA;
  env.MEDIA = new Proxy(bucket, {
    get: (t, prop) =>
      prop === 'put'
        ? async (k: string, v: ReadableStream | ArrayBuffer | Uint8Array | string, o: R2PutOptions) =>
            bucket.put(k, v instanceof ReadableStream ? await new Response(v).arrayBuffer() : v, o)
        : Reflect.get(t, prop),
  });
}, 30000);

beforeEach(async () => {
  await env.DB.batch(
    ['agent_tokens', 'episodes', 'productions', 'episode_number_claims', 'media_provenance'].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
  vi.stubGlobal(
    'FixedLengthStream',
    class extends TransformStream<Uint8Array, Uint8Array> {
      constructor(length: number) {
        let n = 0;
        super({
          transform(chunk, ctrl) {
            n += chunk.byteLength;
            if (n > length) throw new Error('Too many bytes');
            ctrl.enqueue(chunk);
          },
          flush() {
            if (n !== length) throw new Error('Missing bytes');
          },
        });
      }
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => miniflare?.dispose());

describe('production API, claims and optimistic updates', () => {
  it('hydrates legacy rows, manages claims and rejects races', async () => {
    const stored = { ...readyFixture() };
    delete (stored as { mentions?: Production['mentions'] }).mentions;
    await insert(stored as Production);
    expect(await getProduction(env.DB, stored.id)).toMatchObject({ mentions: [] });
    await env.DB.prepare('DELETE FROM productions').run();

    const claim = (cat: string, num: number, holder: string, kind: string) =>
      env.DB.prepare('INSERT INTO episode_number_claims VALUES (?,?,?,?)').bind(cat, num, holder, kind).run();
    const claims = async (id: string) =>
      (
        await env.DB.prepare(
          'SELECT category, episode_number AS episodeNumber, holder_kind AS holderKind FROM episode_number_claims WHERE holder_id=? ORDER BY holder_kind',
        )
          .bind(id)
          .all()
      ).results;

    await claim('life', brief.episodeNumber, 'blocked', 'episode');
    expect(await st('/productions', 'POST', brief)).toBe(409);
    const auto = await ok('/productions', 'POST', { ...brief, episodeNumber: undefined, slug: 'auto-num' });
    expect(auto.episodeNumber).toBe(9);
    const same = await saveProduction(env.DB, { ...auto, intent: '只改文案' }, auto.version);
    expect(same.intent).toBe('只改文案');
    await expect(saveProduction(env.DB, { ...auto, title: '旧' }, auto.version)).rejects.toMatchObject({
      status: 409,
    });

    const before = await claims(auto.id);
    await expect(saveProduction(env.DB, { ...auto, episodeNumber: 20 }, auto.version)).rejects.toMatchObject({
      status: 409,
    });
    expect(await claims(auto.id)).toEqual(before);

    await claim('life', 42, 'taken', 'episode');
    await expect(saveProduction(env.DB, { ...same, episodeNumber: 42 }, same.version)).rejects.toMatchObject({
      status: 409,
    });
    const moved = await saveProduction(
      env.DB,
      { ...same, category: 'learning', episodeNumber: 1 },
      same.version,
    );
    expect(await claims(moved.id)).toEqual([
      { category: 'learning', episodeNumber: 1, holderKind: 'production' },
    ]);
    expect(await st(`/productions/${moved.id}?version=${moved.version}`, 'DELETE', undefined, human)).toBe(
      204,
    );
    expect(await claims(moved.id)).toEqual([]);
    expect(
      await st('/productions', 'POST', { ...brief, category: 'learning', slug: 'rec', episodeNumber: 1 }),
    ).toBe(201);

    const pubP = await insert(readyFixture({ id: 'pub-claim', slug: 'pub-claim', episodeNumber: 15 }));
    const pp = `/productions/${pubP.id}`;
    await ok(
      `${pp}/publications`,
      'POST',
      { version: 1, platform: 'site', publishedAt: pub.publishedAt },
      human,
    );
    const cur = await getProduction(env.DB, pubP.id);
    await ok(pp, 'PUT', { version: cur.version, intent: '改简介', episodeNumber: cur.episodeNumber }, human);
    expect(await claims(pubP.id)).toEqual([{ category: 'life', episodeNumber: 15, holderKind: 'episode' }]);
    const b1 = await saveProduction(
      env.DB,
      { ...(await getProduction(env.DB, pubP.id)), episodeNumber: 19 },
      3,
    );
    const realigned = await saveProduction(env.DB, { ...b1, episodeNumber: 15 }, b1.version);
    expect(await claims(pubP.id)).toEqual([{ category: 'life', episodeNumber: 15, holderKind: 'episode' }]);
    expect(await nextEpisodeNumberInCategory(env.DB, 'life')).toBe(43);

    const b2 = await saveProduction(env.DB, { ...realigned, episodeNumber: 19 }, realigned.version);
    await env.DB.batch(publishSnapshotClaimSyncStatements(env.DB, pubP.id, b2.version, 'stale', 'life', 15));
    expect(await claims(pubP.id)).toEqual([
      { category: 'life', episodeNumber: 15, holderKind: 'episode' },
      { category: 'life', episodeNumber: 19, holderKind: 'production' },
    ]);
  });

  it('handles draft workflow, inline changes, owner revisions, locking and validation', async () => {
    let p = await create();
    const path = `/productions/${p.id}`;
    expect(p.events[0]).toMatchObject({ actor: agent, action: 'create' });
    expect(await (await call('/productions')).json()).toEqual({ productions: [p] });
    expect(await (await call(path)).json()).toMatchObject({
      production: p,
      categoryProfile: { id: p.category },
    });
    const badInline = { version: 1, action: 'approve_brief', changes: { intent: '' } };
    expect(await st(`${path}/actions`, 'POST', badInline, human)).toBe(400);
    expect((await getProduction(env.DB, p.id)).intent).toBe(p.intent);
    const subOnly: Actor = { ...agent, scopes: ['productions:submit'] };
    expect(
      await st(
        `${path}/actions`,
        'POST',
        { version: 1, action: 'submit_brief', changes: { intent: 'no' } },
        subOnly,
      ),
    ).toBe(403);

    p = await ok(path, 'PUT', { version: p.version, intent: '从今晚饭桌开始。' });
    for (const [action, actor] of [
      ['submit_brief', agent],
      ['revise_brief', human],
      ['submit_brief', agent],
      ['approve_brief', human],
    ] as const)
      p = await ok(
        `${path}/actions`,
        'POST',
        { version: p.version, action, feedback: '请讲具体场景' },
        actor,
      );
    expect(p.stage).toBe('scripting');
    p = await ok(path, 'PUT', { version: p.version, transcript: '今晚先把电脑合上。' });
    expect(p).toMatchObject({ sources: brief.sources, category: 'life', scriptVersion: 1 });
    expect(await st(path, 'PUT', { version: p.version, title: '绕过确认' })).toBe(409);
    expect(((await (await call(`${path}/prompts`)).json()) as { script: string }).script).toContain(
      '请讲具体场景',
    );

    const f = await ok('/productions', 'POST', { ...brief, slug: 'fresh', episodeNumber: 12 });
    const fp = `/productions/${f.id}`;
    for (const [body, s] of [
      [{ version: 88, title: '变化' }, 409],
      [{ version: 1, assets: { cover: { url: 'https://evil.example' } } }, 400],
      [{ version: 1, transcript: '早写' }, 409],
      [{ version: 1, id: 'replacement' }, 400],
    ] as const)
      expect(await st(fp, 'PUT', body)).toBe(s);
    for (const q of ['', '?version=0', '?version=-1', '?version=1.2', '?version=999999999999999999999'])
      expect(await st(`${fp}${q}`, 'DELETE', undefined, fullAgent)).toBe(400);
    expect(await st(`${fp}?version=2`, 'DELETE', undefined, fullAgent)).toBe(409);
    expect(await st(`${fp}?version=1`, 'DELETE', undefined, fullAgent)).toBe(204);
    expect(await st(fp)).toBe(404);

    const inl = await ok('/productions', 'POST', { ...brief, slug: 'inline', episodeNumber: 13 });
    const app = await ok(
      `/productions/${inl.id}/actions`,
      'POST',
      { version: 1, action: 'approve_brief', changes: { intent: '已确定' } },
      human,
    );
    expect(app).toMatchObject({ version: 2, stage: 'scripting', intent: '已确定' });

    let r = await insert(readyFixture({ id: 'ready-lock', slug: 'ready-lock', episodeNumber: 14 }));
    const rp = `/productions/${r.id}`;
    expect(await st(rp, 'PUT', { version: 1, summary: '偷改' })).toBe(409);
    expect(
      await st(`${rp}/actions`, 'POST', { version: 1, action: 'reopen_assets', feedback: '改' }, agent),
    ).toBe(403);
    r = await ok(`${rp}/actions`, 'POST', { version: 1, action: 'reopen_assets', feedback: '改' }, human);
    r = await ok(rp, 'PUT', {
      version: r.version,
      summary: '新摘要',
      lead: '导语',
      category: 'life',
      tags: ['日常'],
    });
    expect(await st(rp, 'PUT', { version: r.version, transcript: '禁改' })).toBe(409);
    r = await ok(rp, 'PUT', { version: r.version, transcript: '新完整文稿' }, human);
    expect(r).toMatchObject({
      stage: 'scripting',
      scriptVersion: 2,
      approvals: { script: null, final: null },
    });
    expect(await st(`${rp}/actions`, 'POST', { version: r.version, action: 'approve_script' }, agent)).toBe(
      403,
    );
    expect(
      (await ok(`${rp}/actions`, 'POST', { version: r.version, action: 'approve_script' }, human)).stage,
    ).toBe('production');
    for (const [u, m, s] of [
      ['/productions', 'PATCH', 405],
      [rp, 'PATCH', 405],
      [`${rp}/actions`, 'GET', 405],
      ['/unrelated', 'GET', 404],
    ] as const)
      expect(await st(u, m)).toBe(s);
  });

  it('retries parallel updates and surfaces conflicts and storage errors', async () => {
    const orig = await insert(fixture());
    const changed = await saveProduction(env.DB, { ...orig, lead: '新导语' }, 1);
    await expect(saveProduction(env.DB, orig, 1)).rejects.toMatchObject({ status: 409 });
    const [a, b] = await Promise.all([
      updateProduction(env.DB, orig.id, agent, 'cover_ready', (c) => ({ ...c, tags: [...c.tags, '封面'] })),
      updateProduction(env.DB, orig.id, agent, 'audio_ready', (c) => ({ ...c, tags: [...c.tags, '音频'] })),
    ]);
    const latest = await getProduction(env.DB, orig.id);
    expect(latest.tags).toEqual(expect.arrayContaining(['封面', '音频']));
    expect(latest).toMatchObject({ lead: changed.lead, version: Math.max(a.version, b.version) });
    expect(latest.events).toHaveLength(2);
    await expect(
      updateProduction(env.DB, orig.id, agent, 'bad', (c) => ({ ...c, id: 'x' })),
    ).rejects.toMatchObject({
      status: 409,
    });
    const dbC = cdb();
    await expect(updateProduction(dbC, orig.id, agent, 'race', (c) => c)).rejects.toThrow('正在更新');
    await expect(
      updateProduction(dbC, orig.id, agent, 'race', (c) => c, { expectedVersion: latest.version }),
    ).rejects.toThrow('已更新');
    const badDb = new Proxy(env.DB, {
      get: (t, k, r) =>
        k === 'prepare'
          ? (s: string) => {
              if (s.startsWith('UPDATE productions SET')) throw new Error('storage unavailable');
              return t.prepare(s);
            }
          : Reflect.get(t, k, r),
    });
    await expect(updateProduction(badDb, orig.id, agent, 'edit', (c) => c)).rejects.toThrow(
      'storage unavailable',
    );
  });
});

describe('scopes, capabilities, redaction and full agent workflow', () => {
  it.each(['final_review', 'ready'] as const)('reports reopen capabilities in %s', (stage) => {
    const p = readyFixture({ stage });
    const approver: Actor = {
      ...fullAgent,
      scopes: fullAgent.scopes?.filter((s) => s !== 'productions:reopen'),
    };
    const reopener: Actor = {
      ...fullAgent,
      scopes: fullAgent.scopes?.filter((s) => s !== 'productions:approve'),
    };
    const cap = productionCapabilities(p, approver, origin);
    expect(cap).toMatchObject({
      editableFields: [],
      canUploadCover: false,
      canUploadAudio: false,
      blockedActions: {
        reopen_brief: 'Missing scope: productions:reopen',
        reopen_script: 'Missing scope: productions:reopen',
        reopen_assets: 'Missing scope: productions:reopen',
        revise_assets: 'Missing scope: productions:reopen',
      },
    });
    if (stage === 'final_review') expect(cap.availableActions).toContain('approve_final');
    const reopen = productionCapabilities(p, reopener, origin);
    expect(reopen).toMatchObject({ canUploadCover: true, canUploadAudio: true });
    expect(reopen.editableFields).toEqual(expect.arrayContaining(['category', 'transcript', 'summary']));
    expect(reopen.blockedActions.approve_final).toBe('Missing scope: productions:approve');
    expect(reopen.availableActions).toEqual(
      expect.arrayContaining(['reopen_brief', 'reopen_script', 'reopen_assets']),
    );
    const prod = productionCapabilities({ ...p, stage: 'production' }, approver, origin);
    expect(prod.editableFields).toContain('summary');
    expect(prod.editableFields).not.toContain('category');
    expect(productionCapabilities(p, human, origin).canUploadAudio).toBe(true);
  });

  it('fails closed without grants and redacts private metadata', async () => {
    const p = await insert(readyFixture({ stage: 'production' }));
    const path = `/productions/${p.id}`;
    const unscoped: Actor = { kind: 'agent', name: 'Legacy' };
    const bindBody = { version: 1, key: 'uploads/00000000-0000-4000-8000-000000000001.wav' };
    for (const [u, m, b] of [
      ['/productions', 'GET', undefined],
      ['/productions', 'POST', brief],
      [path, 'GET', undefined],
      [path, 'PUT', { version: 1, summary: 'No' }],
      [`${path}?version=1`, 'DELETE', undefined],
      [`${path}/publications`, 'GET', undefined],
      [`${path}/publications`, 'POST', pub],
      [`${path}/publications/wechat`, 'PATCH', pub],
      [`${path}/publications/wechat?version=1`, 'DELETE', undefined],
      [`${path}/prompts`, 'GET', undefined],
      [`${path}/assets/cover?version=1`, 'PUT', PNG_1X1],
      [`${path}/assets/audio?version=1`, 'PUT', wav],
      [`${path}/assets/audio/bind`, 'POST', bindBody],
      [`${path}/assets/audio?version=1`, 'DELETE', undefined],
    ] as const)
      expect(await st(u, m, b, unscoped)).toBe(403);
    for (const scopes of [['prompts:read'], ['productions:read']] as const)
      expect(await st(`${path}/prompts`, 'GET', undefined, { ...agent, scopes: [...scopes] })).toBe(403);
    for (const action of ['approve_final', 'reopen_brief', 'revise_assets'])
      expect(await st(`${path}/actions`, 'POST', { version: 1, action, feedback: 'No' }, agent)).toBe(403);
    for (const [u, m, b] of [
      [path, 'PUT', { version: 1, category: 'manager-notes' }],
      [`${path}/assets/cover?version=1`, 'PUT', PNG_1X1],
      [`${path}/assets/audio?version=1`, 'PUT', wav],
      [`${path}/assets/audio/bind`, 'POST', bindBody],
      [`${path}/assets/audio?version=1`, 'DELETE', undefined],
    ] as const)
      expect(await st(u, m, b, agent)).toBe(403);
    expect((await getProduction(env.DB, p.id)).version).toBe(1);

    const ready = await publishProduction(
      env.DB,
      await insert(readyFixture({ id: 'redacted', slug: 'redacted', episodeNumber: 18 })),
      pub,
      fullAgent,
    );
    const rp = `/productions/${ready.id}`;
    const actor: Actor = {
      ...fullAgent,
      scopes: fullAgent.scopes?.filter((s) => !['prompts:read', 'publications:read'].includes(s)),
    };
    const detail = (await (await call(rp, 'GET', undefined, actor)).json()) as {
      production: Production;
      categoryProfile: Record<string, unknown>;
    };
    expect(detail.categoryProfile).not.toHaveProperty('prompt');
    expect(detail.production).toMatchObject({ publications: [], events: [] });
    const patched = await ok(rp, 'PUT', { version: ready.version, tags: ['New'] }, actor);
    expect(JSON.stringify(patched)).not.toContain(pub.url);
    const raw = await getProduction(env.DB, ready.id);
    expect(projectProduction(raw, fullAgent)).toBe(raw);
    expect(await (await call(`${rp}/publications`, 'GET', undefined, fullAgent)).json()).toEqual({
      publications: raw.publications,
    });
    expect(await (await call(`${rp}/prompts`, 'GET', undefined, agent)).text()).not.toContain(pub.url);
    const wd = await ok(`${rp}/publications/wechat?version=${raw.version}`, 'DELETE', undefined, actor);
    expect(JSON.stringify(wd)).not.toContain(pub.url);
  });

  it('runs an all-grant agent workflow with cover, audio and publication', async () => {
    let p = await ok('/productions', 'POST', brief, fullAgent);
    const path = `/productions/${p.id}`;
    const act = async (action: string, actor = fullAgent, extra: Record<string, unknown> = {}) => {
      p = await ok(`${path}/actions`, 'POST', { version: p.version, action, ...extra }, actor);
    };
    await act('submit_brief', agent, { changes: { intent: 'Saved brief' } });
    await act('approve_brief');
    p = await ok(path, 'PUT', { version: p.version, transcript: 'Reviewed script.' }, fullAgent);
    await act('submit_script');
    await act('approve_script');
    const topics = [1, 2, 3].map((i) => ({ title: `主题${i}`, detail: '说明。', sourceUrls: [] }));
    p = await ok(path, 'PUT', { version: p.version, summary: 'S', lead: 'L', topics }, fullAgent);
    p = await ok(`${path}/assets/cover?version=${p.version}`, 'PUT', PNG_1X1, fullAgent);
    p = await ok(`${path}/assets/audio?version=${p.version}`, 'PUT', wav, fullAgent);
    expect(p.assets.audio).toMatchObject({ source: 'upload', size: wav.length, durationSeconds: 4 / 48000 });
    await act('submit_final');
    await act('approve_final');
    p = await ok(`${path}/publications`, 'POST', { ...pub, version: p.version }, fullAgent);
    expect(p).toMatchObject({ stage: 'ready', approvals: { final: { by: fullAgent.name } } });
    expect(p.events.every((e) => e.actor.kind === 'agent')).toBe(true);
    expect(
      await env.DB.prepare('SELECT status, version, audio_url FROM episodes WHERE id=?').bind(p.id).first(),
    ).toEqual({
      status: 'published',
      version: 1,
      audio_url: p.assets.audio?.url,
    });
  });
});

describe('covers, audio uploads, binding and detach', () => {
  it('validates raster covers, prevents key reuse and cleans up on conflict', async () => {
    let p = await insert(readyFixture({ stage: 'production' }));
    const webp = Uint8Array.from(
      readFileSync(new URL('../../public/images/episode-01.webp', import.meta.url)),
    );
    const jpeg = new Uint8Array(32);
    jpeg.set([255, 216, 255, 224]);
    jpeg.set([255, 217], 30);

    const r1 = await cov(p);
    expect(r1.status).toBe(200);
    p = ((await r1.json()) as { production: Production }).production;
    expect(p.assets.cover).toMatchObject({ mimeType: 'image/png', size: PNG_1X1.length, scriptVersion: 1 });
    const stored = await env.MEDIA.get(p.assets.cover?.key ?? '');
    expect(stored?.httpMetadata?.cacheControl).toContain('immutable');
    if (!stored) throw new Error('Missing cover');
    expect(new Uint8Array(await stored.arrayBuffer())).toEqual(PNG_1X1);
    const p2 = ((await (await cov(p, webp, 'image/webp')).json()) as { production: Production }).production;
    expect(p2.assets.cover?.key).not.toBe(p.assets.cover?.key);
    expect(p2.assets.audio).toEqual(p.assets.audio);
    p = ((await (await cov(p2, jpeg, 'image/jpeg')).json()) as { production: Production }).production;

    for (const [src, mime, idxs] of [
      [PNG_1X1, 'image/png', [1, 4, 5, 6, 7, 12, PNG_1X1.length - 8]],
      [jpeg, 'image/jpeg', [1, 2, 30, 31]],
      [webp, 'image/webp', [4, 8, 12]],
    ] as const) {
      for (const i of idxs) {
        const broken = src.slice();
        broken[i] = 0;
        expect((await cov(p, broken, mime)).status).toBe(415);
      }
    }
    const fixedId = '00000000-0000-4000-8000-000000000000';
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(fixedId);
    await env.MEDIA.put(`productions/${p.id}/cover-1-${fixedId}.png`, PNG_1X1);
    expect((await cov(p)).status).toBe(409);
    vi.restoreAllMocks();

    const before = (await env.MEDIA.list()).objects.length;
    const path = `/productions/${p.id}/assets/cover?version=${p.version}`;
    expect(await st(path, 'PUT', PNG_1X1, assetAgent, { ...env, DB: cdb() })).toBe(409);
    expect((await env.MEDIA.list()).objects).toHaveLength(before);
    expect(await st(path, 'PUT', PNG_1X1, assetAgent, env, { 'Content-Type': '' })).toBe(415);
    expect((await cov(p, PNG_1X1, 'image/png', 99)).status).toBe(409);
    expect((await cov(p, PNG_1X1, 'image/jpeg')).status).toBe(415);
    expect((await cov(p, new TextEncoder().encode('<svg/>'), 'image/svg+xml')).status).toBe(415);
    expect((await cov(p, PNG_1X1.slice(0, 30), 'image/png')).status).toBe(415);
    expect(
      await st(path, 'PUT', PNG_1X1, assetAgent, env, { 'Content-Length': String(9 * 1024 * 1024) }),
    ).toBe(413);
    expect((await cov(await saveProduction(env.DB, { ...p, stage: 'ready' }, p.version))).status).toBe(409);
  });

  it.each([
    ['cover', 'PUT', PNG_1X1],
    ['audio', 'PUT', wav],
    ['cover', 'DELETE', undefined],
    ['audio', 'DELETE', undefined],
  ] as const)('requires reopen for %s %s after final approval', async (asset, method, body) => {
    const p = await insert(readyFixture());
    const path = `/productions/${p.id}/assets/${asset}?version=1`;
    const approver: Actor = {
      ...fullAgent,
      scopes: fullAgent.scopes?.filter((s) => s !== 'productions:reopen'),
    };
    const reopener: Actor = {
      ...fullAgent,
      scopes: fullAgent.scopes?.filter((s) => s !== 'productions:approve'),
    };
    expect(await st(path, method, body, approver)).toBe(409);
    const changed = await ok(path, method, body, reopener);
    expect(changed).toMatchObject({ stage: 'production', version: 2, approvals: { final: null } });
    if (method === 'DELETE') expect(changed.assets[asset]).toBeNull();
    else expect(await env.MEDIA.head(changed.assets[asset]?.key ?? '')).not.toBeNull();
  });

  it('uploads/binds WAV & MP3, retains detached bytes and fences audio errors', async () => {
    let p = await insert(
      readyFixture({ stage: 'production', assets: { cover: readyFixture().assets.cover, audio: null } }),
    );
    const path = `/productions/${p.id}`;
    const mp3H = { 'Content-Type': 'audio/mpeg' };
    p = await ok(`${path}/assets/audio?version=${p.version}`, 'PUT', tinyMp3Bytes, fullAgent, env, mp3H);
    expect(p.assets.audio).toMatchObject({ mimeType: 'audio/mpeg', key: expect.stringMatching(/\.mp3$/) });
    const mp3Key = p.assets.audio?.key ?? '';
    p = await ok(`${path}/assets/audio?version=${p.version}`, 'DELETE', undefined, fullAgent);
    expect(await env.MEDIA.head(mp3Key)).not.toBeNull();

    for (const [key, bytes, mime] of [
      ['uploads/00000000-0000-4000-8000-000000000030.mp3', tinyMp3Bytes, 'audio/mpeg'],
      ['uploads/00000000-0000-4000-8000-000000000010.wav', wav, 'audio/wav'],
    ] as const) {
      await env.MEDIA.put(key, bytes);
      p = await ok(`${path}/assets/audio/bind`, 'POST', { version: p.version, key }, fullAgent);
      expect(p.assets.audio?.mimeType).toBe(mime);
      expect(await env.MEDIA.head(key)).toBeNull();
    }
    const direct = `productions/${p.id}/audio-1-00000000-0000-4000-8000-000000000011.wav`;
    await env.MEDIA.put(direct, wav);
    p = await ok(`${path}/assets/audio/bind`, 'POST', { version: p.version, key: direct }, fullAgent);
    expect(p.assets.audio?.key).toBe(direct);
    for (const [key, s] of [
      [`productions/${p.id}/audio-99-00000000-0000-4000-8000-000000000012.wav`, 409],
      ['uploads/not-a-uuid.wav', 400],
      ['uploads/00000000-0000-4000-8000-000000000099.wav', 404],
    ] as const)
      expect(await st(`${path}/assets/audio/bind`, 'POST', { version: p.version, key }, fullAgent)).toBe(s);

    for (const [u, m, b, s] of [
      [`${path}/assets/audio/bind?version=1`, 'GET', undefined, 405],
      [`${path}/assets/audio/bind?version=1`, 'PUT', undefined, 405],
      [`${path}/assets/audio/bind?version=1`, 'DELETE', undefined, 405],
      [`${path}/assets/audio?version=99`, 'PUT', wav, 409],
      [`${path}/assets/audio?version=${p.version}`, 'PUT', new Uint8Array(44), 400],
      [`${path}/assets/audio?version=${p.version}`, 'PUT', {}, 415],
    ] as const)
      expect(await st(u, m, b, fullAgent)).toBe(s);

    const staging = 'uploads/00000000-0000-4000-8000-000000000020.wav';
    await env.MEDIA.put(staging, wav);
    const before = (await env.MEDIA.list()).objects.length;
    const cEnv = { ...env, DB: cdb() };
    for (const key of [staging, direct]) {
      expect(
        await st(`${path}/assets/audio/bind`, 'POST', { version: p.version, key }, fullAgent, cEnv),
      ).toBe(409);
      expect(await env.MEDIA.head(key)).not.toBeNull();
      expect((await env.MEDIA.list()).objects).toHaveLength(before);
    }
    expect(await st(`${path}/assets/audio?version=${p.version}`, 'PUT', wav, fullAgent, cEnv)).toBe(409);
    expect((await env.MEDIA.list()).objects).toHaveLength(before);

    const fixedId = '00000000-0000-4000-8000-000000000000';
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(fixedId);
    const collide = `productions/${p.id}/audio-1-${fixedId}.wav`;
    await env.MEDIA.put(collide, wav);
    expect(await st(`${path}/assets/audio?version=${p.version}`, 'PUT', wav, fullAgent)).toBe(400);
    expect(await env.MEDIA.head(collide)).not.toBeNull();
    vi.restoreAllMocks();

    const wo: Actor = {
      kind: 'agent',
      name: 'w',
      scopes: ['productions:write', 'storage:write', 'productions:reopen'],
    };
    const ready = await saveProduction(env.DB, { ...p, stage: 'ready' }, p.version);
    expect(
      await st(`${path}/assets/audio/bind`, 'POST', { version: ready.version, key: staging }, assetAgent),
    ).toBe(409);
    const bound = await call(
      `${path}/assets/audio/bind`,
      'POST',
      { version: ready.version, key: staging },
      wo,
    );
    expect(await bound.json()).toEqual({ production: { id: p.id, version: ready.version + 1 } });
    expect(await env.MEDIA.head(staging)).toBeNull();

    const unapp = await saveProduction(
      env.DB,
      { ...(await getProduction(env.DB, p.id)), approvals: { ...ready.approvals, script: null } },
      ready.version + 1,
    );
    const staging2 = 'uploads/00000000-0000-4000-8000-000000000022.wav';
    await env.MEDIA.put(staging2, wav);
    expect(await st(`${path}/assets/audio?version=${unapp.version}`, 'PUT', wav, fullAgent)).toBe(409);
    expect(
      await st(`${path}/assets/audio/bind`, 'POST', { version: unapp.version, key: staging2 }, fullAgent),
    ).toBe(409);

    const reapp = await saveProduction(
      env.DB,
      { ...unapp, approvals: { ...unapp.approvals, script: ready.approvals.script } },
      unapp.version,
    );
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const flakyMedia = new Proxy(env.MEDIA, {
      get: (t, prop, r) =>
        prop === 'delete'
          ? async (k: string | string[]) => {
              if (k === staging2) throw new Error('Transient');
              return t.delete(k);
            }
          : Reflect.get(t, prop, r),
    });
    const fEnv = { ...env, MEDIA: flakyMedia };
    expect(
      await st(`${path}/assets/audio/bind`, 'POST', { version: reapp.version, key: staging2 }, wo, fEnv),
    ).toBe(200);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('staging_audio_delete_failed'));
    await insert(fixture({ id: 'draft', episodeNumber: 29, slug: 'draft-audio' }));
    expect(await st('/productions/draft/assets/audio?version=1', 'PUT', wav, fullAgent)).toBe(409);
  });

  it('bounds streamed WAV uploads and cleans up invalid objects', async () => {
    const store = (r: Request, b: R2Bucket, k: string, max: number) =>
      storeUploadedProductionAudio(r, b, k, max, 'audio/wav');
    const wavReq = (len: string, body: Uint8Array<ArrayBuffer> = wav) =>
      new Request(origin, { method: 'PUT', headers: { 'Content-Length': len }, body });
    for (const s of ['0', '43', 'invalid', '172865537', '44.5'])
      await expect(store(wavReq(s), env.MEDIA, `bad-${s}.wav`, 1800)).rejects.toThrow('大小');
    await expect(store(new Request(origin), env.MEDIA, 'no-body.wav', 1800)).rejects.toThrow('大小');
    await expect(store(wavReq(String(wav.length)), env.MEDIA, 'long.wav', 0.000001)).rejects.toThrow('时长');
    expect(await env.MEDIA.head('long.wav')).toBeNull();
    const trailing = new Uint8Array(wav.length + 2);
    trailing.set(wav);
    await expect(store(wavReq(String(trailing.length), trailing), env.MEDIA, 'tr.wav', 1800)).rejects.toThrow(
      '数据大小',
    );
    expect(await env.MEDIA.head('tr.wav')).toBeNull();
    await expect(readStoredProductionAudio(env.MEDIA, 'missing.wav', 'audio/wav')).rejects.toThrow('不存在');
    const miss = new Proxy(env.MEDIA, {
      get: (t, p) => (p === 'get' ? async () => null : Reflect.get(t, p)),
    });
    await expect(store(wavReq(String(wav.length)), miss, 'gone.wav', 1800)).rejects.toThrow('不存在');
    expect(await env.MEDIA.head('gone.wav')).toBeNull();
    await expect(store(wavReq('44'), env.MEDIA, 'mismatch.wav', 1800)).rejects.toThrow('Too many bytes');
  });
});

describe('publication snapshots, SEO, anchoring and rollback', () => {
  it('manages SEO visibility, anchoring, correction, withdrawal and rollback', async () => {
    const initSeo = { title: '原始', ogImageUrl: '/media/uploads/init.png' };
    let p = await insert(readyFixture({ seo: initSeo }));
    const path = `/productions/${p.id}`;
    const snap = async () => {
      const row = await env.DB.prepare(
        'SELECT status, published_at, featured, version, seo, transcript FROM episodes WHERE source_production_id=?',
      )
        .bind(p.id)
        .first<{
          status: string;
          published_at: string | null;
          featured: number;
          version: number;
          seo: string;
          transcript: string;
        }>();
      if (!row) throw new Error('Missing snapshot');
      return row;
    };
    const reapprove = async () => {
      for (const action of ['submit_final', 'approve_final'])
        p = await ok(`${path}/actions`, 'POST', { version: p.version, action }, human);
    };

    expect(await st(`${path}/publications`, 'POST', pub, agent)).toBe(403);
    const sitePub = { platform: 'site' as const, publishedAt: '2026-01-10T00:00:00.000Z' };
    p = await ok(`${path}/publications`, 'POST', { version: p.version, ...sitePub }, human);
    expect(p.publications[0]).toMatchObject({ platform: 'site', url: '', confirmedBy: human.name });
    expect(JSON.parse((await snap()).seo)).toEqual(initSeo);
    expect((await snap()).published_at).toBe('2026-01-10T00:00:00.000Z');

    const nextSeo = { ogImageUrl: '/media/uploads/next.png' };
    expect(await st(path, 'PUT', { version: p.version, seo: nextSeo }, agent)).toBe(409);
    p = await ok(path, 'PUT', { version: p.version, seo: nextSeo }, human);
    expect(JSON.parse((await snap()).seo)).toEqual(initSeo);
    expect(await st(`${path}/publications/site`, 'PATCH', { version: p.version, ...sitePub }, human)).toBe(
      409,
    );
    await reapprove();
    p = await ok(`${path}/publications/site`, 'PATCH', { version: p.version, ...sitePub }, human);
    expect(JSON.parse((await snap()).seo)).toEqual(nextSeo);

    p = await ok(path, 'PUT', { version: p.version, seo: {} }, human);
    await reapprove();
    p = await ok(`${path}/publications/site`, 'PATCH', { version: p.version, ...sitePub }, human);
    expect(JSON.parse((await snap()).seo)).toEqual({});

    await env.DB.prepare('UPDATE episodes SET featured=1, version=version+1 WHERE id=?').bind(p.id).run();
    const xyz = {
      platform: 'xiaoyuzhou',
      url: 'https://www.xiaoyuzhoufm.com/episode/late',
      publishedAt: '2026-06-15T00:00:00.000Z',
    };
    p = await ok(`${path}/publications`, 'POST', { version: p.version, ...xyz }, fullAgent);
    p = await ok(
      `${path}/publications`,
      'POST',
      { ...pub, version: p.version, publishedAt: '2026-01-05T00:00:00.000Z' },
      fullAgent,
    );
    expect((await snap()).published_at).toBe('2026-01-10T00:00:00.000Z');
    expect(await st(`${path}/publications`, 'POST', { ...pub, version: p.version }, fullAgent)).toBe(409);
    expect(await st(`${path}/publications/wechat`, 'PATCH', pub, fullAgent)).toBe(409);
    expect(
      await st(`${path}/publications/xiaoyuzhou`, 'PATCH', { ...pub, version: p.version }, fullAgent),
    ).toBe(400);
    const fixW = {
      ...pub,
      version: p.version,
      url: 'https://mp.weixin.qq.com/s/fixed',
      publishedAt: '2026-01-05T00:00:00.000Z',
    };
    p = await ok(`${path}/publications/wechat`, 'PATCH', fixW, fullAgent);
    expect((await snap()).featured).toBe(1);
    expect(p.events.at(-1)).toMatchObject({
      action: 'correct_publication:wechat',
      feedback: expect.stringContaining(pub.url),
    });

    p = await ok(`${path}/publications/site?version=${p.version}`, 'DELETE', undefined, fullAgent);
    expect((await snap()).published_at).toBe('2026-01-05T00:00:00.000Z');
    p = await ok(
      `${path}/publications/xiaoyuzhou`,
      'PATCH',
      { ...xyz, version: p.version, publishedAt: '2026-07-01T00:00:00.000Z' },
      fullAgent,
    );
    expect((await snap()).published_at).toBe('2026-01-05T00:00:00.000Z');

    expect(
      await st(`${path}/publications/wechat?version=${p.version}`, 'DELETE', undefined, fullAgent, {
        ...env,
        DB: cdb(),
      }),
    ).toBe(409);
    p = await ok(path, 'PUT', { version: p.version, transcript: 'Unapproved' }, fullAgent);
    expect(await st(`${path}/publications/wechat`, 'PATCH', { ...pub, version: p.version }, fullAgent)).toBe(
      409,
    );
    expect(await st(`${path}/publications/wechat?version=1`, 'DELETE', undefined, fullAgent)).toBe(409);
    p = await ok(`${path}/publications/wechat?version=${p.version}`, 'DELETE', undefined, fullAgent);
    expect((await snap()).status).toBe('published');
    p = await ok(`${path}/publications/xiaoyuzhou?version=${p.version}`, 'DELETE', undefined, fullAgent);
    expect(await snap()).toMatchObject({
      status: 'draft',
      published_at: null,
      transcript: readyFixture().transcript,
    });
    expect(await st(`${path}?version=${p.version}`, 'DELETE', undefined, fullAgent)).toBe(409);
    expect(await st(`${path}/publications/wechat?version=${p.version}`, 'DELETE', undefined, fullAgent)).toBe(
      404,
    );
    expect(await st(`${path}/publications/wechat`, 'GET', undefined, fullAgent)).toBe(405);
    expect(await st(`${path}/events/anything`, 'DELETE', undefined, fullAgent)).toBe(404);
  });

  it('preserves omitted snapshot SEO, rejects invalid publications and rolls back collisions', async () => {
    let leg = await insert(readyFixture({ id: 'legacy-seo', slug: 'legacy-seo', episodeNumber: 21 }));
    expect(await st(`/productions/${leg.id}/publications/wechat`, 'PATCH', pub, fullAgent)).toBe(404);
    leg = await ok(`/productions/${leg.id}/publications`, 'POST', pub, human);
    const oldSeo = JSON.stringify({ ogImageUrl: '/media/uploads/existing.png' });
    await env.DB.prepare('UPDATE episodes SET seo=? WHERE source_production_id=?').bind(oldSeo, leg.id).run();
    await ok(
      `/productions/${leg.id}/publications`,
      'POST',
      { version: leg.version, platform: 'site', publishedAt: pub.publishedAt },
      human,
    );
    expect(
      await env.DB.prepare('SELECT seo FROM episodes WHERE source_production_id=?').bind(leg.id).first(),
    ).toEqual({ seo: oldSeo });

    const p = await insert(readyFixture({ id: 'bad-pub', slug: 'bad-pub', episodeNumber: 22 }));
    const pp = `/productions/${p.id}/publications`;
    for (const url of [
      'https://example.com/p',
      'https://mp.weixin.qq.com.evil.example/p',
      'https://mp.weixin.qq.com@evil.example/p',
    ])
      expect(await st(pp, 'POST', { ...pub, url }, human)).toBe(400);
    expect(await st(pp, 'POST', { ...pub, publishedAt: '2999-01-01T00:00:00.000Z' }, human)).toBe(400);
    await expect(
      publishProduction(env.DB, { ...p, approvals: { ...p.approvals, final: null } }, pub, human),
    ).rejects.toMatchObject({ status: 409 });
    await saveProduction(env.DB, { ...p, stage: 'scripting', approvals: { ...p.approvals, final: null } }, 1);
    await expect(publishProduction(env.DB, p, pub, human)).rejects.toMatchObject({ status: 409 });

    const dup = await insert(readyFixture({ id: 'dup-id', slug: 'legacy-seo', episodeNumber: 23 }));
    await expect(publishProduction(env.DB, dup, pub, human)).rejects.toMatchObject({ status: 409 });
    expect((await getProduction(env.DB, dup.id)).publications).toEqual([]);
    await env.DB.prepare('DELETE FROM episodes').run();
    await env.DB.prepare(
      "INSERT INTO episodes (id,slug,episode_number,title,summary,transcript,cover_url,category,tags,duration_seconds,status,featured,created_at,updated_at) VALUES (?,'manual',1,'Manual','S','','/images/episode-01.webp','manager-notes','[]',0,'draft',0,'','')",
    )
      .bind(dup.id)
      .run();
    await expect(publishProduction(env.DB, dup, pub, human)).rejects.toMatchObject({ status: 409 });
    expect(await env.DB.prepare('SELECT title FROM episodes WHERE id=?').bind(dup.id).first()).toEqual({
      title: 'Manual',
    });
  });
});

describe('agent tokens and bounded request parsing', () => {
  it('issues, authenticates, revokes and validates agent tokens', async () => {
    const res = await tok('/admin/api/agent-tokens', 'POST', {
      name: 'Hermes',
      expiresInDays: 30,
      scopes: ['productions:read'],
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { token: string; record: { id: string } };
    expect(created.token).toMatch(/^hisfm_[a-f0-9]{64}$/);
    const row = await env.DB.prepare('SELECT * FROM agent_tokens').first<{ token_hash: string }>();
    expect(row?.token_hash).toHaveLength(64);
    expect(JSON.stringify(row)).not.toContain(created.token);
    const authR = new Request(`${origin}/api/agent/productions`, {
      headers: { Authorization: `Bearer ${created.token}` },
    });
    expect(await authenticateAgent(authR, env)).toMatchObject({
      kind: 'agent',
      tokenId: created.record.id,
      scopes: ['productions:read'],
    });
    const list = (await (await tok('/admin/api/agent-tokens')).json()) as {
      tokens: { lastUsedAt: string }[];
    };
    expect(list.tokens[0].lastUsedAt).toBeTruthy();
    expect(JSON.stringify(list)).not.toContain('token_hash');
    expect((await tok(`/admin/api/agent-tokens/${created.record.id}/revoke`, 'POST')).status).toBe(204);
    await expect(authenticateAgent(authR, env)).rejects.toMatchObject({ status: 401 });
    expect((await tok(`/admin/api/agent-tokens/${created.record.id}/revoke`, 'POST')).status).toBe(204);

    const exp = (await (
      await tok('/admin/api/agent-tokens', 'POST', {
        name: 'E',
        expiresInDays: 1,
        scopes: ['productions:read'],
      })
    ).json()) as { token: string };
    await env.DB.prepare("UPDATE agent_tokens SET expires_at='2000-01-01T00:00:00.000Z'").run();
    for (const h of ['', 'Bearer invalid', `Bearer hisfm_${'f'.repeat(64)}`, `Bearer ${exp.token}`]) {
      const r = new Request(`${origin}/api/agent/productions`, { headers: { Authorization: h } });
      await expect(authenticateAgent(r, env)).rejects.toMatchObject({ status: 401 });
    }
    for (const [p, m, b, s] of [
      ['/admin/api/agent-tokens', 'POST', { name: '', expiresInDays: 366 }, 400],
      ['/admin/api/agent-tokens', 'PUT', undefined, 405],
      ['/admin/api/agent-tokens/missing', 'GET', undefined, 405],
      ['/admin/api/agent-tokens/missing', 'DELETE', undefined, 404],
      ['/other', 'GET', undefined, 404],
    ] as const)
      expect((await tok(p, m, b)).status).toBe(s);
    const unscoped: Actor = { kind: 'agent', name: 'Unscoped' };
    await expect(
      routeAgentTokens(req('/admin/api/agent-tokens', 'POST'), env, '/admin/api/agent-tokens', unscoped),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('bounds readJson and readBytes inputs', async () => {
    const jh = { 'Content-Type': 'application/json' };
    await expect(
      readJson(new Request(origin, { method: 'POST', body: '{}' }), z.object({})),
    ).rejects.toMatchObject({ status: 415 });
    await expect(
      readJson(new Request(origin, { method: 'POST', headers: jh, body: '{' }), z.object({})),
    ).rejects.toMatchObject({ status: 400 });
    await expect(readBytes(new Request(origin, { method: 'POST' }), 10)).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      readBytes(new Request(origin, { method: 'POST', body: 'too long' }), 2),
    ).rejects.toMatchObject({ status: 413 });
    const okReq = new Request(origin, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: '{"title":"ok"}',
    });
    expect(await readJson(okReq, z.object({ title: z.string() }))).toEqual({ title: 'ok' });
    const badReq = new Request(origin, { method: 'POST', headers: jh, body: '{"title":1}' });
    await expect(readJson(badReq, z.object({ title: z.string() }))).rejects.toMatchObject({ status: 400 });
  });
});
