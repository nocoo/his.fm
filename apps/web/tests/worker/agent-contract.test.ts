import { readFileSync } from 'node:fs';
import { scopes } from '@his-fm/contracts';
import { describe, expect, it } from 'vitest';
import { themeIds } from '../../src/shared/appearance';
import {
  parseVoicePreviewStorageKey,
  voicePreviewEntries,
  voicePreviewStorageKeyMinLength,
  voicePreviewStorageKeyOpenApiPattern,
} from '../../src/shared/voice-samples';
import { agentOpenApi, promptSlotContractSummary } from '../../worker/agent-contract';

const doc = () => agentOpenApi('https://example.test');
const reqSchema = (
  contract: ReturnType<typeof agentOpenApi>,
  path: string,
  method: 'post' | 'put' | 'patch',
) => contract.paths[path][method]?.requestBody?.content['application/json'].schema;

describe('scoped OpenAPI contract', () => {
  it('keeps prompt slot and artwork diagnostic contracts aligned with docs', () => {
    const contract = doc();
    for (const path of ['/channel/prompt-slots', '/categories/{id}/prompt-slots'])
      expect(contract.paths[path].get?.description).toBe(promptSlotContractSummary);
    const onboarding = readFileSync(new URL('../../../../docs/api-onboarding.md', import.meta.url), 'utf8');
    const diagnostic = onboarding
      .split('\n')
      .find((line) => line.startsWith('Successful versioned artwork responses'));
    expect(diagnostic).toBeDefined();
    for (const phrase of [
      'x-hisfm-art: edge-hit | r2-hit | rendered',
      'r2-hit (pregenerated), not rendered (lazy fallback)',
      'same full versioned URL at the same edge',
      'after asynchronous cache fill, not globally guaranteed',
      'HEAD reads cached GET metadata without a body and cannot warm the edge',
      'cold HEAD/304 may use only R2 metadata without populating it',
      'same ETag and Last-Modified validators',
    ])
      expect(diagnostic).toContain(phrase);
    for (const file of ['README.md', 'docs/agent-api.md'])
      expect(readFileSync(new URL(`../../../../${file}`, import.meta.url), 'utf8')).toContain(diagnostic);
    expect(contract.paths['/productions/{id}/assets/cover'].put?.summary).toContain(diagnostic);
  });

  it('publishes theme-specific PNG downloads with matching read grant', () => {
    const contract = doc();
    for (const resource of ['productions', 'episodes'] as const) {
      const endpoint = contract.paths[`/${resource}/{id}/cover.png`];
      expect(Object.keys(endpoint)).toEqual(['parameters', 'get']);
      expect(endpoint.get?.['x-required-scopes']).toEqual([`${resource}:read`]);
      expect(endpoint.get?.summary).toContain('1600x1600 PNG');
      expect(endpoint.get?.parameters).toContainEqual(
        expect.objectContaining({
          name: 'theme',
          in: 'query',
          required: true,
          schema: expect.objectContaining({ enum: [...themeIds] }),
        }),
      );
      expect(endpoint.get?.parameters).toContainEqual(
        expect.objectContaining({ name: 'version', required: false }),
      );
      expect(endpoint.get?.responses['200'].content).toEqual({
        'image/png': { schema: { type: 'string', format: 'binary' } },
      });
      expect(endpoint.get?.responses).toHaveProperty('422');
      expect(endpoint.get?.responses['200'].headers).toHaveProperty('X-Cover-Theme');
      expect(endpoint.get?.responses['200'].headers).toHaveProperty('X-Resource-Version');
    }
  });

  it('declares valid grants for protected operations and excludes retired runtime routes', () => {
    const contract = doc();
    for (const [path, item] of Object.entries(contract.paths)) {
      expect(path).not.toMatch(/runtime|tasks|ai-settings|production-settings/);
      for (const [method, operation] of Object.entries(item)) {
        if (!['get', 'head', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
        const op = operation as { security?: unknown[]; 'x-required-scopes'?: string[] };
        if (Array.isArray(op.security) && !op.security.length) continue;
        expect(op['x-required-scopes']).toBeInstanceOf(Array);
        for (const scope of op['x-required-scopes'] ?? []) expect(scopes).toContain(scope);
      }
    }
    expect(contract.paths['/productions'].post?.['x-required-scopes']).toEqual(['productions:write']);
    expect(contract.paths['/productions/{id}/assets/cover'].put?.['x-required-scopes']).toEqual([
      'productions:write',
      'storage:write',
    ]);
    expect(contract.paths['/productions/{id}/assets/audio'].put?.['x-required-scopes']).toEqual([
      'productions:write',
      'storage:write',
    ]);
    expect(contract.paths['/productions/{id}/assets/audio/bind'].post?.['x-required-scopes']).toEqual([
      'productions:write',
      'storage:write',
    ]);
    expect(reqSchema(contract, '/productions/{id}/assets/audio/bind', 'post')?.required).toEqual([
      'version',
      'key',
    ]);
    expect(contract.paths['/agent-tokens/{id}/revoke'].post?.['x-required-scopes']).toEqual([
      'tokens:revoke',
    ]);
    expect(contract.paths['/agent-tokens/{id}'].delete?.['x-required-scopes']).toEqual(['tokens:delete']);
    expect(contract.paths['/agent-tokens/{id}'].delete?.summary).toContain('409');
    expect(contract.info.description).not.toContain('runtime_required');
  });

  it('derives token input, read projections, versioned mutations and slot/publication/voice contracts', () => {
    const contract = doc();
    const token = reqSchema(contract, '/agent-tokens', 'post');
    expect(token?.required).toEqual(['name', 'expiresInDays', 'scopes']);
    expect(token?.additionalProperties).toBe(false);
    expect(token?.properties?.scopes).toMatchObject({
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: { enum: [...scopes] },
    });
    expect(JSON.stringify(contract.paths['/agent-tokens'].get?.responses)).not.toContain('token_hash');
    expect(contract.paths['/categories'].get?.summary).toContain('prompt-slots');
    expect(contract.paths['/productions/{id}'].get?.summary).toContain('version');
    expect(Object.keys(contract.paths['/channel'])).toEqual(['get']);
    expect(contract.paths['/channel'].get?.summary).toContain('editorial priority');
    expect(contract.components.schemas.ServiceCapabilities.properties).toHaveProperty('scopes');
    expect(contract.components.schemas.ServiceCapabilities.properties).not.toHaveProperty('humanOnly');
    expect(contract.components.schemas.ServiceManifest.properties).toHaveProperty('approvalScopes');
    expect(contract.components.schemas.ServiceManifest.properties).not.toHaveProperty('humanReview');
    for (const [responses, status, resource] of [
      [contract.paths['/productions'].post?.responses, '201', 'production'],
      [contract.paths['/episodes/{id}'].patch?.responses, '200', 'episode'],
      [contract.paths['/bumpers'].post?.responses, '201', 'bumper'],
      [contract.paths['/bumpers/{id}'].put?.responses, '200', 'bumper'],
    ] as const) {
      expect(responses).toMatchObject({
        [status]: {
          content: {
            'application/json': {
              schema: {
                anyOf: expect.arrayContaining([
                  expect.objectContaining({
                    properties: {
                      [resource]: expect.objectContaining({
                        required: ['id', 'version'],
                        additionalProperties: false,
                      }),
                    },
                  }),
                ]),
              },
            },
          },
        },
      });
    }
    expect(contract.paths['/bumpers'].post?.summary).toContain('Without bumpers:read');
    expect(contract.paths['/bumpers/{id}'].put?.summary).toContain('Without bumpers:read');
    expect(contract.components.schemas.ProductionCapabilities.properties?.availableActions).toMatchObject({
      items: { enum: expect.arrayContaining(['approve_brief', 'reopen_assets']) },
    });
    expect(contract.paths['/productions/{id}/publications/{platform}']).toMatchObject({
      parameters: expect.arrayContaining([
        {
          name: 'platform',
          in: 'path',
          required: true,
          schema: { type: 'string', enum: ['wechat', 'xiaoyuzhou', 'site'] },
        },
      ]),
      patch: expect.any(Object),
      delete: expect.any(Object),
    });
    expect(reqSchema(contract, '/episodes/{id}', 'patch')?.required).toEqual(['version', 'featured']);
    expect(contract.paths['/storage/cleanup'].post?.['x-required-scopes']).toEqual(['storage:delete']);
    expect(contract.paths['/storage'].post?.requestBody?.content).toHaveProperty('audio/mpeg');
    expect(contract.paths['/storage'].post?.summary).toContain('reference/voices/');
    expect(reqSchema(contract, '/bumpers/{id}', 'put')?.required).toEqual(['name', 'position', 'version']);

    for (const base of ['/channel/prompt-slots', '/categories/{id}/prompt-slots']) {
      const table = contract.paths[base];
      expect(table.get?.['x-required-scopes']).toEqual(['prompts:read']);
      expect(table.put?.['x-required-scopes']).toEqual(['prompts:write']);
      expect(table.post?.['x-required-scopes']).toEqual(['prompts:write']);
      expect(reqSchema(contract, base, 'put')?.required).toEqual(['version', 'slots']);
      expect(table.get?.parameters).toContainEqual(expect.objectContaining({ name: 'slot', in: 'query' }));
      expect(JSON.stringify(table.get?.responses).match(/"maxLength":120000/g)).toHaveLength(1);
      expect(JSON.stringify(table.put?.requestBody)).toContain('"maxLength":120000');
      const item = contract.paths[`${base}/{slotId}`];
      expect(item.patch?.['x-required-scopes']).toEqual(['prompts:write']);
      expect(item.delete?.['x-required-scopes']).toEqual(['prompts:write']);
      expect(item.patch?.summary).toContain('collection version');
      expect(item.delete?.parameters).toContainEqual(
        expect.objectContaining({ name: 'version', required: true }),
      );
      expect(Object.hasOwn(contract.paths, `${base}/migration/dry-run`)).toBe(false);
      expect(table.put?.summary).toContain('Without prompts:read returns only version');
      expect(table.get?.description).toContain('first save');
    }

    const grants = contract.paths['/productions/{id}/actions'].post?.['x-required-scopes-by-action'];
    for (const action of ['approve_brief', 'approve_script', 'approve_final'])
      expect(grants?.[action]).toEqual(['productions:approve']);
    for (const action of [
      'revise_brief',
      'revise_script',
      'revise_assets',
      'reopen_brief',
      'reopen_script',
      'reopen_assets',
    ])
      expect(grants?.[action]).toEqual(['productions:reopen']);

    const keyParam = contract.paths['/storage'].post?.parameters?.find((p) => p.name === 'key');
    expect(keyParam?.schema).toMatchObject({
      minLength: voicePreviewStorageKeyMinLength,
      pattern: voicePreviewStorageKeyOpenApiPattern,
    });
    const pattern = new RegExp(String(keyParam?.schema.pattern));
    expect(parseVoicePreviewStorageKey('reference/voices/a.mp3')).toBe('reference/voices/a.mp3');
    expect(pattern.test('reference/voices/a.mp3')).toBe(true);
    expect(parseVoicePreviewStorageKey('reference/voices/a..b.mp3')).toBeNull();
    expect(pattern.test('reference/voices/a..b.mp3')).toBe(false);
    for (const entry of voicePreviewEntries) {
      expect(parseVoicePreviewStorageKey(entry.objectKey)).toBe(entry.objectKey);
      expect(pattern.test(entry.objectKey)).toBe(true);
    }
  });
});
