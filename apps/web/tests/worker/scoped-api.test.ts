import type { Principal, Scope } from '@his-fm/contracts';
import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'bun:test';
import type { AgentTokenRecord, Production } from '../../src/shared/production';
import worker from '../../worker';
import { routeAgentTokens } from '../../worker/agent-tokens';
import { brief } from './production-fixture';
import { createTestMiniflare, defaultEpisodeInput, devLogin, origin } from './worker-fixture';

vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });
let mf: Miniflare;
let env: Env;
let cookie = '';
type Secret = { token: string; record: AgentTokenRecord };

function call(path: string, secret?: Secret, method = 'GET', data?: unknown) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (secret) headers.set('Authorization', `Bearer ${secret.token}`);
  if (path.startsWith('/admin/')) {
    headers.set('Cookie', cookie);
    headers.set('Origin', origin);
  }
  return worker.fetch(
    new Request(`${origin}${path}`, {
      method,
      headers,
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
    env,
  );
}
const api = (path: string, secret: Secret, method = 'GET', data?: unknown) =>
  call(`/api/agent${path}`, secret, method, data);
const st = async (...args: Parameters<typeof api>) => (await api(...args)).status;
const cst = async (...args: Parameters<typeof call>) => (await call(...args)).status;
const aj = async <T>(...args: Parameters<typeof api>) => (await (await api(...args)).json()) as T;

async function issue(scopes: Scope[], expiresInDays = 7, issuer?: Secret) {
  const res = issuer
    ? await api('/agent-tokens', issuer, 'POST', { name: 'Delegated', scopes, expiresInDays })
    : await call('/admin/api/agent-tokens', undefined, 'POST', { name: 'Scoped', scopes, expiresInDays });
  expect(res.status, await res.clone().text()).toBe(201);
  return (await res.json()) as Secret;
}
const principal = async (s: Secret) => (await aj<{ actor: Principal }>('/me', s)).actor;

beforeAll(async () => {
  ({ miniflare: mf, env } = await createTestMiniflare('scoped-api-test', { dbName: 'scoped-api' }));
});
beforeEach(async () => {
  await env.DB.batch(
    [
      'agent_tokens',
      'productions',
      'episodes',
      'episode_number_claims',
      'local_sessions',
      'channel_profile',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
  await env.DB.prepare("UPDATE categories SET name='Life' WHERE id='life'").run();
  cookie = await devLogin(env);
});
afterAll(() => mf.dispose());

describe('token authority and delegation', () => {
  it('validates issuance, enforces delegation ceilings, cascades revocations and separates deletion', async () => {
    for (const bad of [
      {},
      { scopes: [] },
      { scopes: ['unknown:grant'] },
      { scopes: ['episodes:read', 'episodes:read'] },
      { scopes: ['episodes:read'], expiresInDays: 0 },
      { scopes: ['episodes:read'], expiresInDays: 366 },
      { scopes: ['episodes:read'], expiresInDays: 1.5 },
    ])
      expect(
        await cst('/admin/api/agent-tokens', undefined, 'POST', { name: 'Bad', expiresInDays: 1, ...bad }),
      ).toBe(400);

    const secret = await issue(['episodes:read'], 365);
    expect(await principal(secret)).toMatchObject({
      kind: 'agent',
      tokenId: secret.record.id,
      scopes: ['episodes:read'],
      expiresAt: Date.parse(secret.record.expiresAt),
    });
    const listText = await (await api('/agent-tokens', await issue(['tokens:read']))).text();
    expect(listText).toContain(secret.record.id);
    expect(listText).not.toContain(secret.token);
    expect(listText).not.toContain('token_hash');
    expect(await st('/agent-tokens', secret)).toBe(403);

    const parent = await issue(['tokens:issue', 'tokens:revoke', 'episodes:read'], 10);
    const child = await issue(['tokens:issue', 'episodes:read'], 5, parent);
    const leaf = await issue(['episodes:read'], 1, child);
    expect(
      await env.DB.prepare('SELECT parent_id FROM agent_tokens WHERE id=?').bind(leaf.record.id).first(),
    ).toEqual({
      parent_id: child.record.id,
    });
    for (const [iss, scopes, expiresInDays] of [
      [parent, ['episodes:write'], 1],
      [parent, ['episodes:read'], 11],
      [child, ['tokens:revoke'], 1],
      [leaf, ['episodes:read'], 1],
    ] as [Secret, Scope[], number][])
      expect(await st('/agent-tokens', iss, 'POST', { name: 'Esc', scopes, expiresInDays })).toBe(403);
    expect(await st(`/agent-tokens/${parent.record.id}/revoke`, leaf, 'POST')).toBe(403);
    expect(await st(`/agent-tokens/${leaf.record.id}/revoke`, await issue(['tokens:revoke']), 'POST')).toBe(
      403,
    );
    expect(await st(`/agent-tokens/${leaf.record.id}/revoke`, parent, 'POST')).toBe(204);
    expect(await st('/me', leaf)).toBe(401);
    expect(await st('/me', child)).toBe(200);

    const grandchild = await issue(['episodes:read'], 1, child);
    expect(await cst(`/admin/api/agent-tokens/${parent.record.id}/revoke`, undefined, 'POST')).toBe(204);
    for (const s of [parent, child, grandchild]) expect(await st('/me', s)).toBe(401);
    expect(await st('/me', secret)).toBe(200);

    const delT = await issue(['episodes:read']);
    const delP = `/admin/api/agent-tokens/${delT.record.id}`;
    expect(await cst(delP, undefined, 'DELETE')).toBe(409);
    await env.DB.prepare("UPDATE agent_tokens SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?")
      .bind(delT.record.id)
      .run();
    expect(await cst(delP, undefined, 'DELETE')).toBe(409);
    expect(await cst(`${delP}/revoke`, undefined, 'DELETE')).toBe(405);
    expect(await cst(`${delP}/revoke`, undefined, 'POST')).toBe(204);
    expect(await cst(delP, undefined, 'DELETE')).toBe(204);
    const firstDel = await env.DB.prepare('SELECT deleted_at FROM agent_tokens WHERE id=?')
      .bind(delT.record.id)
      .first();
    expect(await cst(delP, undefined, 'DELETE')).toBe(204);
    expect(
      await env.DB.prepare('SELECT deleted_at FROM agent_tokens WHERE id=?').bind(delT.record.id).first(),
    ).toEqual(firstDel);

    const t2 = await issue(['episodes:read']);
    const revoker = await issue(['tokens:revoke', 'episodes:read']);
    const deleter = await issue(['tokens:delete', 'tokens:read', 'episodes:read']);
    const p2 = `/agent-tokens/${t2.record.id}`;
    expect(await st(`${p2}/revoke`, deleter, 'POST')).toBe(403);
    expect(await st(`${p2}/revoke`, revoker, 'POST')).toBe(204);
    expect(await st(p2, revoker, 'DELETE')).toBe(403);
    expect(await st(p2, await issue(['tokens:delete']), 'DELETE')).toBe(403);
    expect(await st(p2, deleter, 'DELETE')).toBe(204);
    expect(await st('/agent-tokens/missing', deleter, 'DELETE')).toBe(404);
    const ids = (await aj<{ tokens: AgentTokenRecord[] }>('/agent-tokens', deleter)).tokens.map((r) => r.id);
    expect(ids).not.toContain(t2.record.id);
    expect(ids).toContain(revoker.record.id);
  });

  it.each(['revoked', 'issue-grant', 'child-grant', 'expiry', 'deleted'])(
    'rechecks live issuer on %s',
    async (change) => {
      const parent = await issue(['tokens:issue', 'episodes:read'], 10);
      const actor = await principal(parent);
      if (change === 'revoked')
        await call(`/admin/api/agent-tokens/${parent.record.id}/revoke`, undefined, 'POST');
      else if (change === 'deleted')
        await env.DB.prepare('DELETE FROM agent_tokens WHERE id=?').bind(parent.record.id).run();
      else if (change === 'expiry')
        await env.DB.prepare('UPDATE agent_tokens SET expires_at=? WHERE id=?')
          .bind(new Date(Date.now() + 3600000).toISOString(), parent.record.id)
          .run();
      else
        await env.DB.prepare('UPDATE agent_tokens SET scopes=? WHERE id=?')
          .bind(
            JSON.stringify([change === 'issue-grant' ? 'episodes:read' : 'tokens:issue']),
            parent.record.id,
          )
          .run();
      const childReq = new Request(`${origin}/api/agent/agent-tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Raced', expiresInDays: 1, scopes: ['episodes:read'] }),
      });
      await expect(routeAgentTokens(childReq, env, '/agent-tokens', actor)).rejects.toMatchObject({
        status: 403,
      });
      expect(
        await env.DB.prepare('SELECT COUNT(*) AS n FROM agent_tokens WHERE parent_id=?')
          .bind(parent.record.id)
          .first('n'),
      ).toBe(0);
    },
  );

  it('rejects malformed tokens and leaves invalid token removal to owner', async () => {
    for (const p of ['/api/agent/me', '/api/agent/productions', '/admin/api/episodes'])
      expect((await worker.fetch(new Request(`${origin}${p}`), env)).status).toBe(401);
    const [inv, mal, okT, empty, badEl] = await Promise.all(
      [1, 2, 3, 4, 5].map(() => issue(['episodes:read'])),
    );
    const mgr = await issue(['tokens:read', 'tokens:revoke', 'tokens:delete', 'episodes:read']);
    await env.DB.batch([
      env.DB.prepare('UPDATE agent_tokens SET scopes=? WHERE id=?').bind(
        JSON.stringify(['episodes:read', 'unknown:grant']),
        inv.record.id,
      ),
      env.DB.prepare('UPDATE agent_tokens SET scopes=? WHERE id=?').bind(
        JSON.stringify({ unknown: true }),
        mal.record.id,
      ),
      env.DB.prepare("UPDATE agent_tokens SET scopes='[]' WHERE id=?").bind(empty.record.id),
      env.DB.prepare('UPDATE agent_tokens SET scopes=? WHERE id=?').bind(
        JSON.stringify([{ toString: null }, null, true, 1]),
        badEl.record.id,
      ),
    ]);
    for (const s of [inv, empty, badEl]) expect(await st('/me', s)).toBe(401);
    const { tokens } = (await (await call('/admin/api/agent-tokens')).json()) as {
      tokens: AgentTokenRecord[];
    };
    const byId = (id: string) => tokens.find((t) => t.id === id);
    expect(byId(inv.record.id)).toMatchObject({
      scopes: [],
      invalidScopes: ['episodes:read', 'unknown:grant'],
    });
    expect(byId(mal.record.id)).toMatchObject({ scopes: [], invalidScopes: ['{"unknown":true}'] });
    expect(byId(okT.record.id)).toMatchObject({ scopes: ['episodes:read'] });
    expect(byId(empty.record.id)).toMatchObject({ scopes: [] });
    expect(byId(badEl.record.id)).toMatchObject({
      scopes: [],
      invalidScopes: ['{"toString":null}', 'null', 'true', '1'],
    });
    expect(await st(`/agent-tokens/${inv.record.id}/revoke`, mgr, 'POST')).toBe(403);
    expect(await cst(`/admin/api/agent-tokens/${inv.record.id}/revoke`, undefined, 'POST')).toBe(204);
    expect(await st(`/agent-tokens/${inv.record.id}`, mgr, 'DELETE')).toBe(403);
    expect(await cst(`/admin/api/agent-tokens/${inv.record.id}`, undefined, 'DELETE')).toBe(204);
    expect(await st('/me', okT)).toBe(200);
  });
});

describe('grant-specific capabilities, prompt isolation and write-only responses', () => {
  it('advertises scoped capabilities and enforces workflow action grants', async () => {
    const { production } = (await (
      await call('/admin/api/productions', undefined, 'POST', brief)
    ).json()) as { production: Production };
    const reader = await issue(['productions:read']);
    const editor = await issue(['productions:read', 'productions:write', 'productions:submit']);
    expect(await aj('/capabilities', reader)).toMatchObject({
      scopes: ['productions:read'],
      editableFields: {},
      agentActions: [],
    });
    expect(await aj(`/productions/${production.id}/capabilities`, reader)).toMatchObject({
      editableFields: [],
      availableActions: [],
      canDelete: false,
      canUploadCover: false,
      canUploadAudio: false,
    });
    expect(await aj(`/productions/${production.id}/capabilities`, editor)).toMatchObject({
      editableFields: expect.arrayContaining(['intent']),
      availableActions: ['submit_brief'],
    });
    const rev = (
      await aj<{ production: Production }>(`/productions/${production.id}/actions`, editor, 'POST', {
        version: 1,
        action: 'submit_brief',
      })
    ).production;
    expect(
      await st(`/productions/${production.id}/actions`, editor, 'POST', {
        version: rev.version,
        action: 'approve_brief',
      }),
    ).toBe(403);
    const approver = await issue(['productions:read', 'productions:approve']);
    const reopener = await issue(['productions:read', 'productions:reopen']);
    expect(await aj(`/productions/${production.id}/capabilities`, approver)).toMatchObject({
      availableActions: ['approve_brief'],
      editableFields: [],
    });
    expect(await aj(`/productions/${production.id}/capabilities`, reopener)).toMatchObject({
      availableActions: ['revise_brief', 'reopen_brief'],
    });
    const app = (
      await aj<{ production: Production }>(`/productions/${production.id}/actions`, approver, 'POST', {
        version: rev.version,
        action: 'approve_brief',
      })
    ).production;
    expect(app.events.at(-1)?.actor).toMatchObject({ kind: 'agent', tokenId: approver.record.id });
  });

  it('isolates private prompts and returns minimal write-only responses', async () => {
    const sentinel = 'PRIVATE_SCOPED_PROMPT_SENTINEL';
    const slot = JSON.stringify([
      {
        id: 'positioning',
        title: '定位',
        body: sentinel,
        order: 0,
        enabled: true,
        mode: 'override',
        version: 1,
        updatedAt: '2026-01-01T00:00:00Z',
        updatedBy: 't',
      },
    ]);
    await env.DB.prepare("UPDATE categories SET prompt_slots=?, prompt_slots_version=1 WHERE id='life'")
      .bind(slot)
      .run();
    const { production } = (await (
      await call('/admin/api/productions', undefined, 'POST', brief)
    ).json()) as { production: Production };
    const meta = await issue(['productions:read', 'categories:read', 'categories:write']);
    const pReader = await issue(['productions:read', 'categories:read', 'prompts:read']);
    const { category } = await aj<{ category: { version: number } }>('/categories/life', meta);
    for (const p of ['/categories', '/categories/life', `/productions/${production.id}`])
      expect(await (await api(p, meta)).text()).not.toContain(sentinel);
    expect(await (await api('/categories/life/prompt-slots', pReader)).text()).toContain(sentinel);
    expect(await st('/channel', meta)).toBe(403);
    expect(await st(`/productions/${production.id}/prompts`, meta)).toBe(403);
    expect(await (await api(`/productions/${production.id}/prompts`, pReader)).text()).toContain(sentinel);
    expect(await st('/categories/life', meta, 'PUT', { version: category.version, prompt: 'no' })).toBe(403);
    expect(
      await (await api('/categories/life', meta, 'PUT', { version: category.version, name: 'Ren' })).text(),
    ).not.toContain(sentinel);
    for (const p of [
      '/api/agent',
      '/api/agent/openapi.json',
      '/api/agent/instructions',
      '/.well-known/api-catalog',
      '/llms.txt',
      '/api/categories',
      '/api/episodes',
    ])
      expect(await (await call(p)).text()).not.toContain(sentinel);

    const writer = await issue(['productions:write', 'productions:submit', 'episodes:write']);
    const pRes = await aj<{ production: { id: string; version: number } }>('/productions', writer, 'POST', {
      ...brief,
      slug: 'wo',
      episodeNumber: 15,
    });
    expect(pRes).toEqual({ production: { id: expect.any(String), version: 1 } });
    expect(
      await aj(`/productions/${pRes.production.id}`, writer, 'PUT', { version: 1, intent: 'W' }),
    ).toEqual({ production: { id: pRes.production.id, version: 2 } });
    expect(
      await aj(`/productions/${pRes.production.id}/actions`, writer, 'POST', {
        version: 2,
        action: 'submit_brief',
      }),
    ).toEqual({ production: { id: pRes.production.id, version: 3 } });
    expect(await st(`/productions/${pRes.production.id}`, writer)).toBe(403);

    const epIn = {
      ...defaultEpisodeInput,
      slug: 'wo-ep',
      episodeNumber: 9,
      category: 'life',
      status: 'draft' as const,
      publishedAt: null,
      mentions: [],
    };
    const { episode } = await aj<{ episode: { id: string; version: number } }>(
      '/episodes',
      writer,
      'POST',
      epIn,
    );
    expect(episode).toEqual({ id: expect.any(String), version: 1 });
    expect(await aj(`/episodes/${episode.id}`, writer, 'PUT', { ...epIn, version: 1, title: 'Up' })).toEqual({
      episode: { id: episode.id, version: 2 },
    });
    expect(await aj(`/episodes/${episode.id}`, writer, 'PATCH', { version: 2, featured: true })).toEqual({
      episode: { id: episode.id, version: 3 },
    });
    expect(await st(`/episodes/${episode.id}`, writer)).toBe(403);
  });
});
