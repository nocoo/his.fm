import assert from 'node:assert/strict';
import { mergePromptSlots, type Scope } from '@his-fm/contracts';
import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'bun:test';
import { categoryInputSchema } from '../../src/shared/category';
import {
  assertCategoryIdAvailable,
  getCategory,
  listCategories,
  renameCategoryId,
  routeCategories,
} from '../../worker/categories';
import { getEpisode, listAllEpisodes, resolveCategoryAlias } from '../../worker/episodes';
import worker from '../../worker/index';
import { routeProductions } from '../../worker/production';
import { applyPatch, productionPrompts } from '../../worker/production-model';
import { getProduction, saveProduction } from '../../worker/production-store';
import { agent, brief, type fixture, human, readyFixture } from './production-fixture';
import { createTestMiniflare, devLogin, origin } from './worker-fixture';

vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });
let mf: Miniflare;
let env: Env;
const reader = { ...agent, scopes: ['categories:read', 'productions:read', 'prompts:read'] as Scope[] };
const input = { name: '研究笔记', icon: 'book-open' as const, color: 'teal' as const };
const guidance = '# 内部风格\n先讲结论，再交代证据边界。';

const req = (method = 'GET', data?: unknown, path = '/admin/api/categories') =>
  new Request(origin + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
const cat = (m = 'GET', data?: unknown, id?: string, actor = human, path = '/admin/api/categories') =>
  routeCategories(req(m, data, path), env, actor, id);
const del = (id: string, q = '', actor = human) =>
  cat('DELETE', undefined, id, actor, `/admin/api/categories/${id}${q}`);
const slotJson = (id: string, body: string) =>
  JSON.stringify([
    {
      id,
      title: id,
      body,
      order: 0,
      enabled: true,
      mode: 'override',
      version: 1,
      updatedAt: '2026-10-01T00:00:00Z',
      updatedBy: 'owner',
    },
  ]);

async function create() {
  const { category } = (await (await cat('POST', input)).json()) as { category: { id: string } };
  await env.DB.prepare('UPDATE categories SET prompt_slots=?, prompt_slots_version=1 WHERE id=?')
    .bind(slotJson('editor', guidance), category.id)
    .run();
  return getCategory(env.DB, category.id);
}

const addEp = (id: string, slug: string, category: string) =>
  env.DB.prepare(
    "INSERT INTO episodes (id,slug,episode_number,title,summary,transcript,cover_url,category,tags,duration_seconds,status,featured,created_at,updated_at) VALUES (?,?,1,'迁移','摘要','','/images/episode-01.webp',?,'[]',0,'draft',0,'2026-09-25T00:00:00.000Z','2026-09-25T00:00:00.000Z')",
  )
    .bind(id, slug, category)
    .run();

beforeAll(async () => {
  ({ miniflare: mf, env } = await createTestMiniflare('category-test', { dbName: 'categories' }));
});
afterAll(() => mf.dispose());
beforeEach(async () => {
  await env.DB.batch(
    [
      'DELETE FROM productions',
      'DELETE FROM episodes',
      'DELETE FROM episode_number_claims',
      'DELETE FROM category_id_aliases',
      "DELETE FROM categories WHERE id NOT IN ('manager-notes','learning','life','conversations')",
    ].map((sql) => env.DB.prepare(sql)),
  );
});

it('handles CRUD, validation, scope redaction, legacy ids and ordered prompts', async () => {
  expect((await listCategories(env.DB)).map((c) => c.id)).toEqual([
    'manager-notes',
    'learning',
    'life',
    'conversations',
  ]);
  expect(await getCategory(env.DB, 'manager-notes')).toMatchObject({ name: '主理人手札', version: 1 });
  expect(await getCategory(env.DB, 'learning')).toMatchObject({ name: '每日手冲', version: 1 });

  const c = await create();
  expect(c).toMatchObject({ ...input, version: 1 });
  const pubText = JSON.stringify(
    await (await worker.fetch(new Request(`${origin}/api/categories`), env)).json(),
  );
  expect(pubText).not.toContain(guidance);
  expect(pubText).not.toContain('updatedBy');
  expect((await worker.fetch(new Request(`${origin}/api/categories`, { method: 'POST' }), env)).status).toBe(
    405,
  );

  for (const patch of [
    { name: '' },
    { icon: 'bad' },
    { color: '#000' },
    { prompt: 'x'.repeat(30001) },
    { private: 'x' },
  ])
    expect(categoryInputSchema.safeParse({ ...input, ...patch }).success).toBe(false);

  await expect(cat('POST', input, undefined, { ...agent, scopes: [] })).rejects.toMatchObject({
    status: 403,
  });
  await expect(getCategory(env.DB, 'missing')).rejects.toMatchObject({ status: 404 });
  await expect(listAllEpisodes(env.DB)).rejects.toMatchObject({ status: 403 });
  await expect(getEpisode(env.DB, 'missing', true)).rejects.toMatchObject({ status: 404 });
  await expect(assertCategoryIdAvailable(env.DB, 'learning')).rejects.toMatchObject({ status: 409 });
  await expect(assertCategoryIdAvailable(env.DB, 'learning', 'learning')).resolves.toBeUndefined();

  expect(
    (await cat('GET', undefined, undefined, { kind: 'agent', name: 'c', scopes: ['categories:read'] }))
      .status,
  ).toBe(200);
  const single = (await (await cat('GET', undefined, c.id, reader)).json()) as {
    category: Record<string, unknown>;
  };
  expect(single.category).not.toHaveProperty('prompt');
  const writer = { kind: 'agent' as const, name: 'w', scopes: ['categories:write'] as Scope[] };
  expect((await cat('POST', { name: '无提示', icon: 'mic', color: 'blue' }, undefined, writer)).status).toBe(
    201,
  );
  const pw = { ...writer, scopes: ['categories:write', 'prompts:write'] as Scope[] };
  await expect(cat('POST', { ...input, prompt: guidance }, undefined, pw)).rejects.toMatchObject({
    status: 400,
  });

  expect(await (await cat('PUT', { ...input, name: '新版栏目', version: 1 }, c.id)).json()).toMatchObject({
    category: { id: c.id, name: '新版栏目', version: 2 },
  });
  await expect(cat('PUT', { ...input, version: 1 }, c.id)).rejects.toMatchObject({ status: 409 });
  await expect(cat('PATCH', input, c.id)).rejects.toMatchObject({ status: 405 });
  await expect(del(c.id)).rejects.toMatchObject({ status: 400 });

  const prodRes = await routeProductions(
    req('POST', { ...brief, category: c.id }),
    env,
    '/productions',
    human,
  );
  assert(prodRes);
  const { production } = (await prodRes.json()) as { production: ReturnType<typeof fixture> };
  expect(
    await (await routeProductions(req(), env, `/productions/${production.id}`, reader))?.json(),
  ).toMatchObject({
    categoryProfile: { id: c.id, name: '新版栏目' },
  });
  await expect(del(c.id, '?version=2')).rejects.toMatchObject({ status: 409 });
  await expect(
    routeProductions(req('POST', { ...brief, category: 'missing' }), env, '/productions', human),
  ).rejects.toMatchObject({ status: 404 });

  await env.DB.prepare('UPDATE channel_profile SET prompt_slots=?, prompt_slots_version=1 WHERE id=1')
    .bind(slotJson('positioning', 'GLOBAL-PROMPT'))
    .run();
  const cSlots = JSON.parse(
    (await env.DB.prepare('SELECT prompt_slots FROM channel_profile WHERE id=1').first<string>(
      'prompt_slots',
    )) ?? '[]',
  );
  const kSlots = JSON.parse(
    (await env.DB.prepare('SELECT prompt_slots FROM categories WHERE id=?')
      .bind(c.id)
      .first<string>('prompt_slots')) ?? '[]',
  );
  for (const prompt of Object.values(productionPrompts(production, mergePromptSlots(cSlots, kSlots))))
    expect(prompt.indexOf('GLOBAL-PROMPT')).toBeLessThan(prompt.indexOf(guidance.split('\n')[0]));
  expect(applyPatch(readyFixture(), { category: c.id }, human)).toMatchObject({
    stage: 'draft',
    approvals: { brief: null, script: null, final: null },
  });

  await env.DB.prepare("UPDATE categories SET id='work', name='工作' WHERE id='manager-notes'").run();
  try {
    expect(
      (await routeProductions(req('POST', { ...brief, category: 'work' }), env, '/productions', human))
        ?.status,
    ).toBe(201);
  } finally {
    await env.DB.prepare("UPDATE categories SET id='manager-notes', name='主理人手札' WHERE id='work'").run();
  }
});

it('renames ids, preserves alias chains, migrates references and enforces races/deletes', async () => {
  const c = await create();
  const prodRes = await routeProductions(
    req('POST', { ...brief, category: c.id }),
    env,
    '/productions',
    human,
  );
  assert(prodRes);
  const { production } = (await prodRes.json()) as { production: ReturnType<typeof fixture> };
  await addEp('ep-rename', 'cat-rename', c.id);
  await env.DB.prepare('INSERT INTO episode_number_claims VALUES (?,9,?,?)')
    .bind(c.id, 'claim-h', 'episode')
    .run();

  for (const nextId of ['new', 'all'])
    await expect(cat('PUT', { version: 1, nextId }, c.id)).rejects.toMatchObject({ status: 400 });
  await expect(cat('PUT', { version: 1, nextId: 'learning' }, c.id)).rejects.toMatchObject({ status: 409 });

  const nextId = 'renamed-cat';
  expect(await (await cat('PUT', { version: 1, nextId, name: '迁移后' }, c.id)).json()).toMatchObject({
    category: { id: nextId, name: '迁移后', version: 2 },
  });
  await expect(getCategory(env.DB, c.id)).rejects.toMatchObject({ status: 404 });
  expect(await resolveCategoryAlias(env.DB, c.id)).toBe(nextId);
  expect(await env.DB.prepare('SELECT category FROM episodes WHERE id=?').bind('ep-rename').first()).toEqual({
    category: nextId,
  });
  expect(
    await env.DB.prepare('SELECT category FROM episode_number_claims WHERE holder_id=?')
      .bind('claim-h')
      .first(),
  ).toEqual({ category: nextId });
  const cur = await getProduction(env.DB, production.id);
  expect(cur.category).toBe(nextId);
  expect((await saveProduction(env.DB, { ...cur, intent: '迁移后可保存' }, cur.version)).version).toBe(
    cur.version + 1,
  );

  await expect(cat('PUT', { version: 1, nextId: c.id, name: 'stale' }, nextId)).rejects.toMatchObject({
    status: 409,
  });
  expect(await resolveCategoryAlias(env.DB, c.id)).toBe(nextId);
  expect((await cat('PUT', { version: 2, nextId: 'step-c', name: 'C' }, nextId)).status).toBe(200);
  expect(await resolveCategoryAlias(env.DB, c.id)).toBe('step-c');
  expect(await resolveCategoryAlias(env.DB, nextId)).toBe('step-c');

  const other = await create();
  await env.DB.prepare('INSERT INTO category_id_aliases VALUES (?,?)').bind('legacy-slot', other.id).run();
  await expect(assertCategoryIdAvailable(env.DB, 'legacy-slot')).rejects.toMatchObject({ status: 409 });
  const rec = await create();
  await cat('PUT', { version: 1, nextId: 'legacy-slot', name: '回收' }, rec.id);
  expect(await getCategory(env.DB, 'legacy-slot')).toMatchObject({ name: '回收' });
  expect(
    await env.DB.prepare('SELECT 1 FROM category_id_aliases WHERE alias=?').bind('legacy-slot').first(),
  ).toBeNull();

  const raced = await create();
  await cat('PUT', { version: 1, name: '已改名' }, raced.id);
  await addEp('ep-race', 'race', raced.id);
  await expect(
    cat('PUT', { version: 1, nextId: 'stale-target', name: 'no' }, raced.id),
  ).rejects.toMatchObject({ status: 409 });
  const meta = { name: raced.name, icon: raced.icon, color: raced.color, seo: raced.seo };
  await expect(renameCategoryId(env.DB, human, raced.id, 'learning', 1, meta)).rejects.toMatchObject({
    status: 409,
  });
  await expect(renameCategoryId(env.DB, human, raced.id, 'manager-notes', 2, meta)).rejects.toMatchObject({
    status: 409,
  });
  expect(await env.DB.prepare('SELECT category FROM episodes WHERE id=?').bind('ep-race').first()).toEqual({
    category: raced.id,
  });

  const d = await create();
  await env.DB.prepare('INSERT INTO category_id_aliases VALUES (?,?)').bind('del-alias', d.id).run();
  await expect(del(d.id, '?version=99')).rejects.toMatchObject({ status: 409 });
  expect(await resolveCategoryAlias(env.DB, 'del-alias')).toBe(d.id);
  expect((await del(d.id, '?version=1')).status).toBe(204);
  await expect(del(d.id, '?version=1')).rejects.toMatchObject({ status: 409 });
});

it('protects owner category writes with auth and same-origin checks', async () => {
  expect((await worker.fetch(req(), env)).status).toBe(401);
  const cookie = await devLogin(env);
  const okReq = req('POST', input);
  okReq.headers.set('Cookie', cookie);
  expect((await worker.fetch(okReq, env)).status).toBe(201);
  const bad = req('POST', input);
  bad.headers.set('Cookie', cookie);
  bad.headers.set('Origin', 'https://evil.example');
  expect((await worker.fetch(bad, env)).status).toBe(403);
});
