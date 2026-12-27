import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'bun:test';
import config from '../cloudflare.config';

vi.mock('../worker/entry', () => ({}));

describe('Cloudflare configuration', () => {
  it('uses one root version and only web and shared-contract workspaces', () => {
    const root = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
    const app = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(root.workspaces).toEqual(['apps/*', 'packages/*']);
    expect(root.scripts.build).toBe('bun run --cwd apps/web build');
    expect(root.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(app.version).toBeUndefined();
    expect(existsSync(new URL('../../../packages/contracts/package.json', import.meta.url))).toBe(true);
    expect(existsSync(new URL('../../../packages/agent/package.json', import.meta.url))).toBe(false);
    expect(root.scripts).not.toHaveProperty('agent');
    expect(root.scripts).not.toHaveProperty('dev:all');
  });

  it('checks the installed CLI before delegating deployment to the web workspace', () => {
    const temporary = mkdtempSync(join(tmpdir(), 'hisfm-deploy-test-'));
    try {
      writeFileSync(join(temporary, 'bun'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
      const result = spawnSync(
        process.execPath,
        [new URL('../../../scripts/deploy.mjs', import.meta.url).pathname],
        { encoding: 'utf8', env: { ...process.env, PATH: `${temporary}:${process.env.PATH}` } },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim().split('\n')).toEqual(['run', '--cwd', 'apps/web', 'deploy']);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  it('keeps the dependency tree free of Wrangler', () => {
    const lock = readFileSync(new URL('../../../bun.lock', import.meta.url), 'utf8');
    expect(lock).toContain('"cf": "1.4.0"');
    expect(lock).not.toMatch(/"wrangler":|"\/wrangler"/);
    expect(lock).not.toMatch(/frogie|pi-durable|packages\/agent/);
  });

  it('isolates local login, resources and domains from production', () => {
    const local = config({ mode: 'development', isPreview: false }).worker;
    const production = config({ mode: 'production', isPreview: false }).worker;
    expect(config({ mode: undefined, isPreview: false }).worker).toEqual(production);
    expect(local.env.ENVIRONMENT).toEqual({ type: 'text', value: 'local' });
    expect(production.env.ENVIRONMENT).toEqual({ type: 'text', value: 'production' });
    expect(local.domains).toEqual([]);
    expect(production.domains).toEqual(['his.fm', 'www.his.fm']);
    expect(local.cache).toEqual({ enabled: false, crossVersionCache: false });
    expect(production.cache).toEqual({ enabled: false, crossVersionCache: true });
    expect(local.observability).toEqual({ enabled: false });
    expect(production.observability).toEqual({
      enabled: true,
      headSamplingRate: 0.1,
      logs: { enabled: true, headSamplingRate: 0.1, invocationLogs: true, persist: true },
    });
    expect(local.exports).toEqual({
      PublicContent: { type: 'worker', cache: { enabled: false } },
    });
    expect(production.exports).toEqual({
      PublicContent: { type: 'worker', cache: { enabled: true } },
      AgentHub: { type: 'durable-object', state: 'deleted' },
    });
    expect(local.env.DB.id).toBe('00000000-0000-4000-8000-000000007056');
    expect(production.env.DB.id).toBe('66f7e201-22a8-450d-838d-ecbc382afbc6');
    expect(local.env.DB.dev).toEqual({ remote: false });
    expect(local.env.MEDIA.dev).toEqual({ remote: false });
    expect(local.env.IMAGES.dev).toEqual({ remote: false });
    expect(production.env.DB.dev).toEqual({ remote: true });
    expect(production.env.MEDIA.dev).toEqual({ remote: true });
    expect(production.env.IMAGES.dev).toEqual({ remote: true });
    for (const worker of [local, production]) {
      expect(worker.workersDev).toBe(false);
      expect(worker.previewUrls).toBe(false);
      expect(worker.env).not.toHaveProperty('AUDIO_WORKFLOW');
      expect(worker.env).not.toHaveProperty('AGENT_HUB');
      expect(worker.env).not.toHaveProperty('GEMINI_API_KEY');
      expect(worker.env.IMAGES.type).toBe('images');
      expect(worker.assets.runWorkerFirst).toBe(true);
      expect(worker.assets.notFoundHandling).toBe('none');
    }
  });
});
