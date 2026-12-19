import { readdirSync, readFileSync } from 'node:fs';
import type { Scope } from '@his-fm/contracts';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Miniflare, Response as MiniflareResponse } from 'miniflare';
import sharp from 'sharp';
import { vi } from 'bun:test';
import type { Episode, EpisodeInput } from '../../src/shared/episode';
import worker from '../../worker';
import { routeAgentTokens } from '../../worker/agent-tokens';
import { human } from './production-fixture';
import { r2FixtureWorker } from './r2-fixtures';

export const origin = 'https://hisfm.dev.hexly.ai';
export const issuer = 'https://nocoo.cloudflareaccess.com';
export const audience = '41ef6d396f8256e97999ba1d1f11e15f6e7e5e788fce46f54016fd1d9710f726';
export const PNG_1X1 = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
    'base64',
  ),
);

export const defaultEpisodeInput: EpisodeInput = {
  slug: 'leave-a-note',
  episodeNumber: 7,
  title: '给明天留一张纸条',
  summary: '记录今天停下来的位置。',
  transcript: '今天先到这里，明天从下一步开始。',
  lead: '',
  researchNote: '',
  credits: '',
  body: '',
  topics: [],
  coverUrl: '/images/episode-01.webp',
  category: 'manager-notes',
  tags: ['工作节奏'],
  durationSeconds: 600,
  audioUrl: null,
  status: 'published',
  featured: false,
  publishedAt: '2026-09-01T08:00:00.000Z',
  mentions: [{ name: 'his.fm', description: '这档播客的主站。', url: 'https://his.fm/' }],
  seo: {},
};

export type AssetOverride = {
  body: string | Uint8Array<ArrayBuffer>;
  status?: number;
  headers?: Record<string, string>;
};

export async function applyMigrations(db: D1Database) {
  const dir = new URL('../../migrations/', import.meta.url);
  for (const name of readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    await db.batch(
      readFileSync(new URL(name, dir), 'utf8')
        .split(';')
        .filter((sql) => sql.trim())
        .map((sql) => db.prepare(sql)),
    );
  }
}

export async function createTinyWebp() {
  return sharp({ create: { width: 16, height: 16, channels: 3, background: '#336655' } })
    .webp()
    .toBuffer();
}

export function makeMockJpeg(size = 1024) {
  const bytes = new Uint8Array(Math.max(4, size));
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[bytes.length - 2] = 0xff;
  bytes[bytes.length - 1] = 0xd9;
  return bytes;
}

export async function createTestMiniflare(
  name: string,
  options: {
    dbName?: string;
    migrate?: boolean;
    r2Fixture?: boolean;
    images?: boolean | 'stub';
    publicAssets?: boolean;
    environment?: 'local' | 'production';
    mediaBaseUrl?: string;
    shellHtml?: boolean;
  } = {},
) {
  const dbName = options.dbName ?? name;
  const assetOverrides = new Map<string, AssetOverride>();
  const assetReads: string[] = [];
  const tinyWebp = options.images === 'stub' ? await createTinyWebp() : undefined;
  const miniflare = new Miniflare({
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name,
          compatibilityDate: '2026-09-24',
          manifest: {
            mainModule: 'index.js',
            modules: {
              'index.js': {
                type: 'esm',
                contents: options.r2Fixture
                  ? r2FixtureWorker
                  : 'export default { fetch() { return new Response("asset"); } }',
              },
            },
          },
          env: {
            DB: { type: 'd1', name: dbName },
            MEDIA: { type: 'r2', name: dbName },
            ENVIRONMENT: { type: 'json', value: options.environment ?? 'local' },
            ...(options.mediaBaseUrl
              ? { MEDIA_BASE_URL: { type: 'json', value: options.mediaBaseUrl } }
              : {}),
            ...(options.images === true ? { IMAGES: { type: 'images', dev: { remote: false } } } : {}),
            ...(options.publicAssets
              ? {
                  ASSETS: {
                    type: 'fetcher',
                    handler: (input) => {
                      const path = new URL(input.url).pathname;
                      assetReads.push(path);
                      const override = assetOverrides.get(path);
                      if (override) return new MiniflareResponse(override.body, override);
                      try {
                        return new MiniflareResponse(
                          readFileSync(new URL(`../../public${path}`, import.meta.url)),
                        );
                      } catch {
                        return new MiniflareResponse('Not found', { status: 404 });
                      }
                    },
                  },
                }
              : options.shellHtml
                ? {
                    ASSETS: {
                      type: 'fetcher',
                      handler: () =>
                        new MiniflareResponse(
                          '<html><head><link rel="stylesheet" href="/assets/index-test.css" crossorigin></head><body><div id="root"></div></body></html>',
                          { headers: { 'Content-Type': 'text/html' } },
                        ),
                    },
                  }
                : {}),
          },
        },
      },
    ],
  });
  const env = await miniflare.getBindings<Env>();
  if (tinyWebp) {
    env.IMAGES = {
      input: (stream: ReadableStream<Uint8Array>) => ({
        transform: () => ({
          output: async () => {
            const b = new Uint8Array(await new Response(stream).arrayBuffer());
            const valid =
              (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) ||
              (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) ||
              (b[0] === 0xff && b[1] === 0xd8);
            if (!valid) throw new Error('Invalid image');
            return { response: () => new Response(tinyWebp) };
          },
        }),
      }),
    } as unknown as ImagesBinding;
  }
  if (options.migrate !== false) await applyMigrations(env.DB);
  return { miniflare, env, assetOverrides, assetReads };
}

export async function createWorkerEnv(workerName: string, dbName: string) {
  const { miniflare, env } = await createTestMiniflare(workerName, { dbName, shellHtml: true });
  const keyPair = await generateKeyPair('RS256', { extractable: true });
  const publicJwk = await exportJWK(keyPair.publicKey);
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ keys: [{ ...publicJwk, kid: 'test-key', alg: 'RS256', use: 'sig' }] }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
    ),
  );
  return { miniflare, env, privateKey: keyPair.privateKey };
}

export async function devLogin(env: Env, base = origin) {
  const response = await worker.fetch(
    new Request(`${base}/admin/api/dev-login`, { method: 'POST', headers: { Origin: base } }),
    env,
  );
  if (response.status !== 200) throw new Error(`Unexpected dev-login status ${response.status}`);
  return response.headers.get('Set-Cookie')?.split(';')[0] ?? '';
}

export async function clearBucket(bucket: R2Bucket, prefix?: string) {
  let cursor: string | undefined;
  const keys: string[] = [];
  do {
    const page = await bucket.list({ limit: 1000, cursor, prefix });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  if (keys.length) await bucket.delete(keys);
}

export async function resetWorkerEnv(env: Env) {
  await env.DB.batch(
    ['episodes', 'local_sessions', 'productions', 'episode_number_claims', 'agent_tokens'].map((table) =>
      env.DB.prepare(`DELETE FROM ${table}`),
    ),
  );
  return devLogin(env);
}

export function buildWorkerRequest(path: string, cookie: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  if (cookie && !headers.has('Cookie')) headers.set('Cookie', cookie);
  if (options.method && options.method !== 'GET') headers.set('Origin', origin);
  return new Request(`${origin}${path}`, { ...options, headers });
}

export function jsonBody(data: unknown) {
  return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
}

export async function createWorkerEpisode(
  env: Env,
  cookie: string,
  changes: Partial<EpisodeInput> = {},
): Promise<Episode> {
  const response = await worker.fetch(
    buildWorkerRequest('/admin/api/episodes', cookie, {
      method: 'POST',
      ...jsonBody({ ...defaultEpisodeInput, ...changes }),
    }),
    env,
  );
  if (response.status !== 201) throw new Error(`Unexpected create status ${response.status}`);
  return ((await response.json()) as { episode: Episode }).episode;
}

export async function mintAgentToken(env: Env, scopes: Scope[], name = 'Test token') {
  const response = await routeAgentTokens(
    new Request(`${origin}/admin/api/agent-tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, scopes, expiresInDays: 1 }),
    }),
    env,
    '/agent-tokens',
    human,
  );
  return ((await response.json()) as { token: string }).token;
}

export function agedEnv(bindings: Env, date = new Date('2020-01-01')): Env {
  const old = (object: R2Object) => ({ ...object, uploaded: date });
  return {
    ...bindings,
    MEDIA: {
      head: async (key: string) => {
        const object = await bindings.MEDIA.head(key);
        return object ? old(object) : null;
      },
      list: async (options?: R2ListOptions) => {
        const page = await bindings.MEDIA.list(options);
        return { ...page, objects: page.objects.map(old) };
      },
      delete: (key: string | string[]) => bindings.MEDIA.delete(key),
    } as R2Bucket,
  };
}

export async function signAccessToken(privateKey: CryptoKey, claims: Record<string, unknown> = {}) {
  return new SignJWT({
    email: 'editor@example.com',
    sub: 'editor-1',
    exp: Math.floor(Date.now() / 1000) + 300,
    ...claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(issuer)
    .setAudience(audience)
    .sign(privateKey);
}
