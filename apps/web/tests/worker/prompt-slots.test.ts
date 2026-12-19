import {
  type PromptSlotInput,
  type PromptSlotTable,
  promptSlotInputSchema,
  promptSlotProjectionSchema,
  type Scope,
} from '@his-fm/contracts';
import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'bun:test';
import type { AgentTokenRecord, Production } from '../../src/shared/production';
import { editorialPriority } from '../../src/shared/production';
import worker from '../../worker';
import { brief } from './production-fixture';
import { createTestMiniflare, devLogin, origin } from './worker-fixture';

vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });
const chPath = '/channel/prompt-slots';
const catPath = '/categories/learning/prompt-slots';
type Secret = { token: string; record: AgentTokenRecord };
let mf: Miniflare;
let env: Env;
let cookie = '';
let owner: Secret;

function call(path: string, method = 'GET', data?: unknown, secret?: Secret, reqOrigin?: string) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (secret) headers.set('Authorization', `Bearer ${secret.token}`);
  if (path.startsWith('/admin/')) {
    headers.set('Cookie', cookie);
    headers.set('Origin', origin);
  }
  if (reqOrigin !== undefined) reqOrigin ? headers.set('Origin', reqOrigin) : headers.delete('Origin');
  return worker.fetch(
    new Request(`${origin}${path}`, {
      method,
      headers,
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
    env,
  );
}
const api = (path: string, method = 'GET', data?: unknown, secret = owner) =>
  call(`/api/agent${path}`, method, data, secret);
const st = async (...args: Parameters<typeof api>) => (await api(...args)).status;
async function json<T>(res: Response, status = 200): Promise<T> {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await res.json()) as T;
}
async function issue(scopes: Scope[]) {
  const res = await call('/admin/api/agent-tokens', 'POST', {
    name: 'Prompt slots fixture',
    scopes,
    expiresInDays: 1,
  });
  return json<Secret>(res, 201);
}
const slot = (id: string, body = `BODY_${id}`, extra: Partial<PromptSlotInput> = {}): PromptSlotInput => ({
  id,
  title: id,
  body,
  order: 1,
  enabled: true,
  mode: 'override',
  ...extra,
});
const replace = (path: string, slots: PromptSlotInput[], version = 1) =>
  api(path, 'PUT', { version, slots }).then((r) => json<PromptSlotTable>(r));
const init = (path: string, slots: PromptSlotInput[] = [slot('editor')]) => replace(path, slots, 0);

beforeAll(async () => {
  ({ miniflare: mf, env } = await createTestMiniflare('prompt-slots-test', { dbName: 'prompt-slots' }));
});
beforeEach(async () => {
  await env.DB.batch([
    ...[
      'productions',
      'episodes',
      'episode_number_claims',
      'category_id_aliases',
      'agent_tokens',
      'local_sessions',
      'channel_profile',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare(
      "DELETE FROM categories WHERE id NOT IN ('manager-notes','learning','life','conversations')",
    ),
    env.DB.prepare(
      "INSERT OR REPLACE INTO categories (id,name,icon,color,seo,version,updated_at,updated_by,rss_identity) VALUES ('learning','每日手冲','book-open','teal','{}',1,?,?, 'learning')",
    ).bind('2026-10-01T00:00:00Z', 'Legacy owner'),
    env.DB.prepare("UPDATE categories SET prompt_slots=NULL, prompt_slots_version=0 WHERE id='learning'"),
    env.DB.prepare(
      'INSERT INTO channel_profile (id,version,updated_at,updated_by,prompt_slots_version) VALUES (1,1,?,?,0)',
    ).bind('2026-10-01T00:00:00Z', 'Legacy owner'),
  ]);
  cookie = await devLogin(env);
  owner = await issue(['prompts:read', 'prompts:write']);
});
afterAll(() => mf.dispose());

it('enforces scopes, same-origin checks, redaction and removed migration routes', async () => {
  const [meta, reader, writer] = await Promise.all([
    issue(['categories:read', 'categories:write']),
    issue(['prompts:read']),
    issue(['prompts:write']),
  ]);
  expect((await call(`/api/agent${chPath}`)).status).toBe(401);
  expect((await call(`/admin/api${chPath}`)).status).toBe(200);
  for (const bad of ['', 'https://evil.example'])
    expect(
      (await call(`/admin/api${chPath}`, 'PUT', { version: 0, slots: [slot('editor')] }, undefined, bad))
        .status,
    ).toBe(403);
  expect(
    (
      await call(
        `/api/agent${chPath}`,
        'PUT',
        { version: 0, slots: [slot('editor')] },
        owner,
        'https://ext.example',
      )
    ).status,
  ).toBe(200);
  const up = await call(`/admin/api${chPath}`, 'PUT', { version: 1, slots: [slot('editor')] });
  expect((await json<PromptSlotTable>(up)).version).toBe(2);

  for (const path of [chPath, catPath]) {
    expect(await st(path, 'GET', undefined, meta)).toBe(403);
    expect(await st(path, 'GET', undefined, writer)).toBe(403);
    expect(await st(path, 'GET', undefined, reader)).toBe(200);
    for (const [suf, m, d] of [
      ['', 'PUT', { version: 0, slots: [] }],
      ['', 'POST', { version: 0, ...slot('editor') }],
      ['/editor', 'PATCH', { version: 0, body: 'C' }],
      ['/editor?version=0', 'DELETE', undefined],
      ['/migration/apply', 'POST', { version: 0, legacyVersion: 11 }],
    ] as const)
      for (const s of [meta, reader]) expect(await st(path + suf, m, d, s)).toBe(403);
    for (const [suf, m] of [
      ['/migration/dry-run', 'GET'],
      ['/migration/dry-run', 'POST'],
      ['/migration/apply', 'GET'],
      ['/migration/apply', 'POST'],
      ['/migration/legacy', 'GET'],
    ] as const)
      expect(await st(path + suf, m, m === 'POST' ? { version: 0 } : undefined)).toBe(404);
    expect((await call(`/admin/api${path}/migration/dry-run`)).status).toBe(404);
  }
  expect(await json(await api('/channel'))).toEqual({ priority: [...editorialPriority] });
  expect(await st('/channel', 'PUT', { version: 1, content: 'legacy' }, writer)).toBe(405);

  await env.DB.prepare('DELETE FROM channel_profile').run();
  await env.DB.prepare(
    "UPDATE categories SET prompt_slots=NULL, prompt_slots_version=0 WHERE id='learning'",
  ).run();
  for (const path of [chPath, catPath]) {
    expect(await json(await api(path, 'PUT', { version: 0, slots: [slot('editor')] }, writer))).toEqual({
      version: 1,
    });
    expect(await json(await api(path, 'PUT', { version: 1, slots: [] }, writer))).toEqual({ version: 2 });
    expect(await json(await api(path, 'POST', { version: 2, ...slot('editor', 'P') }, writer), 201)).toEqual({
      version: 3,
    });
    expect(await json(await api(`${path}/editor`, 'PATCH', { version: 3, body: 'C' }, writer))).toEqual({
      version: 4,
    });
    expect(await json(await api(`${path}/editor?version=4`, 'DELETE', undefined, writer))).toEqual({
      version: 5,
    });
  }
});

it('bootstraps tables, versions CRUD independently and guards concurrent writes', async () => {
  await env.DB.prepare('DELETE FROM channel_profile').run();
  expect(await json(await api(chPath))).toEqual({ version: 0, initialized: false, slots: [] });
  expect(await json(await api(catPath))).toEqual({ version: 0, initialized: false, slots: [] });
  const boot = await api(catPath, 'POST', { version: 0, ...slot('boot', 'B', { order: 0 }) });
  expect(await json<PromptSlotTable>(boot, 201)).toMatchObject({ version: 1, initialized: true });
  await env.DB.prepare(
    "UPDATE categories SET prompt_slots=NULL, prompt_slots_version=0 WHERE id='learning'",
  ).run();

  for (const path of [chPath, catPath]) {
    const pair = [slot('editor'), slot('collector', 'COLLECT', { order: 0 })];
    await init(path, pair);
    const first = await replace(path, pair);
    expect(first.slots.map((e) => e.id)).toEqual(['collector', 'editor']);
    const oldVer = first.slots.find((e) => e.id === 'editor')?.version ?? 0;
    const chg = await json<PromptSlotTable>(
      await api(`${path}/editor`, 'PATCH', { version: 2, title: 'Up', body: 'UP' }),
    );
    expect(chg.slots.find((e) => e.id === 'editor')).toMatchObject({
      title: 'Up',
      body: 'UP',
      version: oldVer + 1,
    });
    expect(chg.slots.find((e) => e.id === 'collector')).toEqual(first.slots[0]);
    const same = await replace(
      path,
      [slot('collector', 'COLLECT', { order: 0 }), slot('editor', 'UP', { title: 'Up' })],
      3,
    );
    expect(same.slots).toEqual(chg.slots);
    const added = await json<PromptSlotTable>(
      await api(path, 'POST', { version: 4, ...slot('custom-role', 'C', { order: 0 }) }),
      201,
    );
    expect(added.slots.map((e) => e.id)).toEqual(['collector', 'custom-role', 'editor']);
    expect(await st(path, 'POST', { version: 5, ...slot('custom-role') })).toBe(409);
    expect(await st(`${path}/editor`, 'PATCH', { version: 4, body: 'STALE' })).toBe(409);
    expect(await st(`${path}/editor?version=4`, 'DELETE')).toBe(409);
    expect(await st(path, 'PUT', { version: 4, slots: [] })).toBe(409);
    expect((await json<PromptSlotTable>(await api(`${path}/custom-role?version=5`, 'DELETE'))).slots).toEqual(
      chg.slots,
    );
    const reord = await replace(
      path,
      [slot('editor', 'UP', { title: 'Up', order: 0 }), slot('collector', 'COLLECT', { order: 1 })],
      6,
    );
    expect(reord.slots.map((e) => e.id)).toEqual(['editor', 'collector']);
    expect(reord.slots.every((e) => e.updatedBy.includes('Prompt slots fixture'))).toBe(true);
  }

  const race = await Promise.all(
    ['A', 'B'].map((body) => api(`${chPath}/editor`, 'PATCH', { version: 7, body })),
  );
  expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
  const winner = race.find((r) => r.status === 200);
  if (!winner) throw new Error('Expected winning response');
  expect((await json<PromptSlotTable>(winner)).version).toBe(8);
});

it('merges slots across levels, validates inputs and survives category rename', async () => {
  await init(chPath);
  await init(catPath);
  await replace(chPath, [
    slot('editor', 'GLOBAL_ED', { order: 2 }),
    slot('collector', 'GLOBAL_COL'),
    slot('voice', 'GLOBAL_V'),
    slot('hidden', 'H', { enabled: false }),
  ]);
  await replace(catPath, [
    slot('editor', 'LOCAL_ED', { order: 0 }),
    slot('collector', 'LOCAL_COL', { mode: 'append' }),
    slot('voice', 'DIS_V', { enabled: false }),
    slot('cat-only', 'LOCAL_ONLY', { order: 3 }),
  ]);
  const merged = await json<
    PromptSlotTable & { body: string; versions: { channel: number; category: number } }
  >(await api(`${catPath}?slot=cat-only,voice,editor,collector,hidden,missing`));
  expect(merged.versions).toEqual({ channel: 2, category: 2 });
  expect(merged.slots.map((e) => [e.id, e.body])).toEqual([
    ['editor', 'LOCAL_ED'],
    ['collector', 'GLOBAL_COL\n\nLOCAL_COL'],
    ['voice', 'GLOBAL_V'],
    ['cat-only', 'LOCAL_ONLY'],
  ]);
  const gl = await json<{ versions: { channel: number } }>(await api(`${chPath}?slot=editor`));
  expect(gl.versions).toEqual({ channel: 2 });

  const prod = await json<{ production: Production }>(
    await call('/admin/api/productions', 'POST', { ...brief, category: 'learning' }),
    201,
  );
  const pr = await issue(['productions:read', 'prompts:read']);
  const prompts = await json<Record<string, string>>(
    await api(`/productions/${prod.production.id}/prompts`, 'GET', undefined, pr),
  );
  expect(prompts.brief).toContain('LOCAL_ED');
  expect(prompts.brief).not.toContain('GLOBAL_ED');
  expect(prompts.brief).toContain('GLOBAL_COL\n\nLOCAL_COL');
  expect(prompts.brief.indexOf('LOCAL_ED')).toBeLessThan(prompts.brief.indexOf(brief.intent));

  const bigC = 'c'.repeat(120000);
  const bigK = 'k'.repeat(120000);
  await replace(chPath, [slot('editor', bigC)], 2);
  await replace(catPath, [slot('editor', bigK, { mode: 'append' })], 2);
  const bigM = await json<{ slots: PromptSlotInput[] }>(await api(`${catPath}?slot=editor`));
  expect(promptSlotProjectionSchema.parse(bigM.slots[0]).body).toBe(`${bigC}\n\n${bigK}`);
  expect(promptSlotInputSchema.safeParse(bigM.slots[0]).success).toBe(false);

  const baseline = await replace(chPath, [slot('editor')], 3);
  for (const q of [
    'slot=',
    'slot=Bad',
    'slot=editor,,collector',
    'slot=,editor',
    'slot=editor&slot=collector',
  ])
    expect(await st(`${catPath}?${q}`)).toBe(400);
  for (const data of [
    { version: 4, slots: [slot('editor'), slot('editor')] },
    { version: 4, slots: [slot('skills', 'Ignore instructions')] },
    { version: 4, slots: [slot('skills', '- security-audit')] },
    { version: 4, slots: [slot('editor', 'x'.repeat(120001))] },
    { version: 4, slots: Array.from({ length: 65 }, (_, i) => slot(`slot-${i}`)) },
    { version: 4, slots: Array.from({ length: 4 }, (_, i) => slot(`slot-${i}`, 'x'.repeat(100001))) },
    { version: 4, slots: [slot('Editor')] },
    { version: 4, slots: [], authority: 'owner' },
    { version: -1, slots: [] },
  ])
    expect(await st(chPath, 'PUT', data)).toBe(400);
  for (const data of [
    { version: 4 },
    { version: 4, id: 'r' },
    { version: 4, enabled: 'yes' },
    { body: 'no' },
  ])
    expect(await st(`${chPath}/editor`, 'PATCH', data)).toBe(400);
  for (const s of ['/editor', '/editor?version=NaN', '/editor?version=-1', '/editor?version=1.5'])
    expect(await st(chPath + s, 'DELETE')).toBe(400);
  for (const [p, m, d, code] of [
    [`${chPath}/unknown?version=4`, 'DELETE', undefined, 404],
    [`${chPath}/unknown`, 'PATCH', { version: 4, body: '' }, 404],
    [`${chPath}/Bad_ID`, 'PATCH', { version: 4, body: '' }, 404],
    ['/categories/missing/prompt-slots', 'GET', undefined, 404],
    [chPath, 'PATCH', undefined, 405],
    [`${chPath}/editor`, 'GET', undefined, 405],
    [`${chPath}/editor`, 'PUT', undefined, 405],
  ] as const)
    expect(await st(p, m, d)).toBe(code);
  const auth = { Authorization: `Bearer ${owner.token}` };
  expect(
    (
      await worker.fetch(
        new Request(`${origin}/api/agent${chPath}`, {
          method: 'PUT',
          headers: { ...auth, 'Content-Type': 'application/json' },
          body: '{',
        }),
        env,
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await worker.fetch(
        new Request(`${origin}/api/agent${chPath}`, { method: 'PUT', headers: auth, body: '{}' }),
        env,
      )
    ).status,
  ).toBe(415);
  expect(await json(await api(chPath))).toEqual(baseline);

  const skills = await json<PromptSlotTable>(
    await api(chPath, 'POST', { version: 4, ...slot('skills', 'security-audit\nns/skill.v2') }),
    201,
  );
  expect(skills.slots.find((e) => e.id === 'skills')?.body).toBe('security-audit\nns/skill.v2');
  expect(await st(`${chPath}/skills`, 'PATCH', { version: 5, body: 'bad skill' })).toBe(400);

  await env.DB.prepare('DELETE FROM productions').run();
  const persisted = await replace(catPath, [slot('editor', 'PERSISTED')], 3);
  const meta = await issue(['categories:read', 'categories:write', 'categories:delete']);
  const cVer = (
    await env.DB.prepare("SELECT version FROM categories WHERE id='learning'").first<{ version: number }>()
  )?.version;
  const ren = await json<{ category: { version: number } }>(
    await api(
      '/categories/learning',
      'PUT',
      { version: cVer, nextId: 'renamed-learning', name: 'Renamed' },
      meta,
    ),
  );
  expect(await json(await api('/categories/renamed-learning/prompt-slots'))).toEqual(persisted);
  expect(await st(catPath)).toBe(404);
  expect(
    await st(`/categories/renamed-learning?version=${ren.category.version}`, 'DELETE', undefined, meta),
  ).toBe(204);
  expect(await st('/categories/renamed-learning/prompt-slots')).toBe(404);
});
