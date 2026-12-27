import { readFileSync } from 'node:fs';
import { scopes } from '@his-fm/contracts';
import { describe, expect, it } from 'bun:test';
import { themeIds } from '../../src/shared/appearance';
import {
  parseVoicePreviewStorageKey,
  voicePreviewEntries,
  voicePreviewStorageKeyMinLength,
  voicePreviewStorageKeyOpenApiPattern,
} from '../../src/shared/voice-samples';
import { agentOpenApi, promptSlotContractSummary } from '../../worker/agent-contract';

const doc = () => agentOpenApi('https://example.test');
const reqSchema = (c: ReturnType<typeof agentOpenApi>, path: string, m: 'post' | 'put' | 'patch') =>
  c.paths[path][m]?.requestBody?.content['application/json'].schema;

describe('scoped OpenAPI contract', () => {
  it('aligns docs, cover downloads, scopes, schemas, prompt slots and voice keys', () => {
    const c = doc();
    for (const p of ['/channel/prompt-slots', '/categories/{id}/prompt-slots'])
      expect(c.paths[p].get?.description).toBe(promptSlotContractSummary);
    const onboarding = readFileSync(new URL('../../../../docs/api-onboarding.md', import.meta.url), 'utf8');
    const diag = onboarding.split('\n').find((l) => l.startsWith('Successful versioned artwork responses'));
    expect(diag).toBeDefined();
    if (!diag) throw new Error('Missing artwork diagnostic line in docs/api-onboarding.md');
    for (const phrase of [
      'x-hisfm-art: edge-hit | r2-hit | rendered',
      'r2-hit (pregenerated), not rendered (lazy fallback)',
      'same full versioned URL at the same edge',
      'HEAD reads cached GET metadata without a body and cannot warm the edge',
      'same ETag and Last-Modified validators',
    ])
      expect(diag).toContain(phrase);
    for (const f of ['README.md', 'docs/agent-api.md'])
      expect(readFileSync(new URL(`../../../../${f}`, import.meta.url), 'utf8')).toContain(diag);
    expect(c.paths['/productions/{id}/assets/cover'].put?.summary).toContain(diag);
    expect(c.paths['/productions/{id}/publications'].post?.summary).toContain(diag);
    expect(c.paths['/cache/purge'].post?.['x-required-scopes']).toEqual(['publications:write']);
    expect(reqSchema(c, '/cache/purge', 'post')?.properties).toHaveProperty('scope');
    expect(reqSchema(c, '/cache/purge', 'post')?.properties).toHaveProperty('episodeIds');

    for (const r of ['productions', 'episodes'] as const) {
      const ep = c.paths[`/${r}/{id}/cover.png`];
      expect(Object.keys(ep)).toEqual(['parameters', 'get']);
      expect(ep.get?.['x-required-scopes']).toEqual([`${r}:read`]);
      expect(ep.get?.parameters).toContainEqual(
        expect.objectContaining({
          name: 'theme',
          required: true,
          schema: expect.objectContaining({ enum: [...themeIds] }),
        }),
      );
      expect(ep.get?.responses['200'].headers).toHaveProperty('X-Cover-Theme');
      expect(ep.get?.responses).toHaveProperty('422');
    }

    for (const [path, item] of Object.entries(c.paths)) {
      expect(path).not.toMatch(/runtime|tasks|ai-settings|production-settings/);
      for (const [m, op] of Object.entries(item)) {
        if (!['get', 'head', 'post', 'put', 'patch', 'delete'].includes(m)) continue;
        const o = op as { security?: unknown[]; 'x-required-scopes'?: string[] };
        if (Array.isArray(o.security) && !o.security.length) continue;
        for (const s of o['x-required-scopes'] ?? []) expect<readonly string[]>(scopes).toContain(s);
      }
    }
    expect(c.paths['/productions'].post?.['x-required-scopes']).toEqual(['productions:write']);
    for (const [p, m] of [
      ['/productions/{id}/assets/cover', 'put'],
      ['/productions/{id}/assets/audio', 'put'],
      ['/productions/{id}/assets/audio/bind', 'post'],
    ] as const)
      expect(c.paths[p][m]?.['x-required-scopes']).toEqual(['productions:write', 'storage:write']);
    expect(reqSchema(c, '/productions/{id}/assets/audio/bind', 'post')?.required).toEqual(['version', 'key']);
    expect(c.paths['/agent-tokens/{id}/revoke'].post?.['x-required-scopes']).toEqual(['tokens:revoke']);
    expect(c.paths['/agent-tokens/{id}'].delete?.['x-required-scopes']).toEqual(['tokens:delete']);
    expect(reqSchema(c, '/agent-tokens', 'post')?.required).toEqual(['name', 'expiresInDays', 'scopes']);
    expect(JSON.stringify(c.paths['/agent-tokens'].get?.responses)).not.toContain('token_hash');
    expect(Object.keys(c.paths['/channel'])).toEqual(['get']);
    expect(c.components.schemas.ServiceCapabilities.properties).toHaveProperty('scopes');
    expect(c.components.schemas.ServiceManifest.properties).toHaveProperty('approvalScopes');
    expect(reqSchema(c, '/episodes/{id}', 'patch')?.required).toEqual(['version', 'featured']);
    expect(reqSchema(c, '/bumpers/{id}', 'put')?.required).toEqual(['name', 'position', 'version']);
    expect(c.paths['/storage/cleanup'].post?.['x-required-scopes']).toEqual(['storage:delete']);
    expect(c.paths['/storage'].post?.requestBody?.content).toHaveProperty('audio/mpeg');
    expect(c.paths['/productions/{id}/publications/{platform}']).toMatchObject({
      patch: expect.any(Object),
      delete: expect.any(Object),
    });

    for (const [res, code, key] of [
      [c.paths['/productions'].post?.responses, '201', 'production'],
      [c.paths['/episodes/{id}'].patch?.responses, '200', 'episode'],
      [c.paths['/bumpers'].post?.responses, '201', 'bumper'],
      [c.paths['/bumpers/{id}'].put?.responses, '200', 'bumper'],
    ] as const)
      expect(JSON.stringify(res?.[code])).toContain(`"${key}"`);

    for (const base of ['/channel/prompt-slots', '/categories/{id}/prompt-slots']) {
      expect(c.paths[base].get?.['x-required-scopes']).toEqual(['prompts:read']);
      expect(c.paths[base].put?.['x-required-scopes']).toEqual(['prompts:write']);
      expect(c.paths[base].post?.['x-required-scopes']).toEqual(['prompts:write']);
      expect(c.paths[`${base}/{slotId}`].patch?.['x-required-scopes']).toEqual(['prompts:write']);
      expect(c.paths[`${base}/{slotId}`].delete?.['x-required-scopes']).toEqual(['prompts:write']);
      expect(Object.hasOwn(c.paths, `${base}/migration/dry-run`)).toBe(false);
    }

    const grants = c.paths['/productions/{id}/actions'].post?.['x-required-scopes-by-action'];
    for (const a of ['approve_brief', 'approve_script', 'approve_final'])
      expect(grants?.[a]).toEqual(['productions:approve']);
    for (const a of [
      'revise_brief',
      'revise_script',
      'revise_assets',
      'reopen_brief',
      'reopen_script',
      'reopen_assets',
    ])
      expect(grants?.[a]).toEqual(['productions:reopen']);

    const keyParam = c.paths['/storage'].post?.parameters?.find((p) => p.name === 'key');
    expect(keyParam?.schema).toMatchObject({
      minLength: voicePreviewStorageKeyMinLength,
      pattern: voicePreviewStorageKeyOpenApiPattern,
    });
    const re = new RegExp(String(keyParam?.schema.pattern));
    expect(parseVoicePreviewStorageKey('reference/voices/a.mp3')).toBe('reference/voices/a.mp3');
    expect(re.test('reference/voices/a..b.mp3')).toBe(false);
    for (const e of voicePreviewEntries) {
      expect(parseVoicePreviewStorageKey(e.objectKey)).toBe(e.objectKey);
      expect(re.test(e.objectKey)).toBe(true);
    }
  });
});
