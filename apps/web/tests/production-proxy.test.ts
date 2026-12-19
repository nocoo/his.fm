import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as nodeSetTimeout } from 'node:timers';
import type { Connect, ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
const { run, remoteFetch } = vi.hoisted(() => ({ run: vi.fn(), remoteFetch: vi.fn<FetchFn>() }));
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util');
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: run }) };
});

import { productionProxy } from '../scripts/production-proxy';
import { productionAudioMaxBytes } from '../src/shared/production';

function deferred<T>() {
  let resolve!: (v: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

let server: Server;
let origin: string;
let port: number;
type Res = { status: number; headers: IncomingHttpHeaders; body: string };

function send(
  path: string,
  opts: {
    method?: string;
    headers?: Record<string, string | undefined>;
    body?: Buffer | string;
    partial?: boolean;
  } = {},
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const headers = Object.fromEntries(
      Object.entries({ 'X-Hisfm-Remote': '1', Origin: origin, ...opts.headers }).filter(
        (e): e is [string, string] => e[1] !== undefined,
      ),
    );
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: opts.method ?? 'GET',
        headers,
        setHost: !Object.hasOwn(opts.headers ?? {}, 'Host'),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          if (opts.partial) req.destroy();
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
          });
        });
      },
    );
    req.on('error', reject);
    if (opts.partial) req.write(opts.body);
    else req.end(opts.body);
  });
}

beforeEach(async () => {
  run.mockReset().mockResolvedValue({ stdout: 'test.payload.signature\n', stderr: '' });
  remoteFetch
    .mockReset()
    .mockImplementation(
      async () => new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } }),
    );
  vi.stubGlobal('fetch', remoteFetch);
  let handler: Connect.NextHandleFunction | undefined;
  const plugin = productionProxy();
  if (typeof plugin.configureServer !== 'function') throw new Error('Missing hook');
  Reflect.apply(plugin.configureServer, undefined, [
    {
      middlewares: {
        use: (m: Connect.NextHandleFunction) => {
          handler = m;
        },
      },
    } as unknown as ViteDevServer,
  ]);
  server = createServer((req, res) =>
    handler?.(req, res, () => {
      res.statusCode = 404;
      res.end('next');
    }),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  origin = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

describe('local production proxy', () => {
  it('proxies remote APIs securely, forwards bodies/ranges/validators and strips upstream cookies/redirects', async () => {
    expect(productionProxy().apply).toBe('serve');
    expect(await send('/admin/api/session', { headers: { 'X-Hisfm-Remote': undefined } })).toMatchObject({
      status: 404,
      body: 'next',
    });

    remoteFetch.mockResolvedValueOnce(
      new Response('result', {
        status: 201,
        headers: {
          'Content-Type': 'application/custom',
          'Set-Cookie': 'p=1',
          Location: 'https://evil.example',
          'Access-Control-Allow-Origin': '*',
        },
      }),
    );
    const res = await send('/admin/remote-api/episodes?q=one%20two', {
      headers: { Cookie: 'b=1', Authorization: 'Bearer b', 'CF-Access-Jwt-Assertion': 'b' },
    });
    expect(res).toMatchObject({
      status: 201,
      body: 'result',
      headers: { 'content-type': 'application/custom', 'cache-control': 'no-store' },
    });
    expect(
      res.headers['set-cookie'] ?? res.headers.location ?? res.headers['access-control-allow-origin'],
    ).toBeUndefined();
    const [url, init] = remoteFetch.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://his.fm/admin/api/episodes?q=one%20two');
    expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
      accept: 'application/json',
      cookie: 'CF_Authorization=test.payload.signature',
      origin: 'https://his.fm',
    });

    await send('/admin/remote-api/episodes/ex', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{"title":"x"}',
    });
    expect(Buffer.from(remoteFetch.mock.calls[1]?.[1]?.body as Uint8Array).toString()).toBe('{"title":"x"}');

    remoteFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await send('/admin/remote-api/episodes/ex', { method: 'DELETE' })).toMatchObject({
      status: 204,
      body: '',
    });
    remoteFetch.mockResolvedValueOnce(new Response('{"error":"C"}', { status: 409 }));
    expect(await send('/admin/remote-api/episodes/ex', { method: 'PUT' })).toMatchObject({
      status: 409,
      body: '{"error":"C"}',
    });

    remoteFetch.mockResolvedValueOnce(
      new Response('wav', {
        status: 206,
        headers: {
          'Content-Type': 'audio/wav',
          'Content-Length': '3',
          'Content-Range': 'bytes 44-46/100',
          'Accept-Ranges': 'bytes',
          ETag: '"v"',
          'Last-Modified': 'Wed, 14 Oct 2026 00:00:00 GMT',
          'Content-Disposition': 'inline',
          'Set-Cookie': 's=1',
        },
      }),
    );
    const rng = await send('/admin/remote-api/storage/object?key=a.wav', {
      headers: { Range: 'bytes=44-46', 'If-Range': '"v"' },
    });
    expect(rng).toMatchObject({
      status: 206,
      body: 'wav',
      headers: { 'content-range': 'bytes 44-46/100', etag: '"v"' },
    });
    expect(rng.headers['set-cookie']).toBeUndefined();
    remoteFetch.mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: '"v"' } }));
    expect(
      (await send('/admin/remote-api/storage/object?key=a.wav', { headers: { 'If-None-Match': '"v"' } }))
        .status,
    ).toBe(304);

    remoteFetch.mockResolvedValueOnce(
      new Response('decoded', { headers: { 'Content-Encoding': 'gzip', 'Content-Length': '40' } }),
    );
    const dec = await send('/admin/remote-api/storage/object?key=t.txt');
    expect(dec.body).toBe('decoded');
    expect(dec.headers['content-length']).toBeUndefined();

    remoteFetch.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: 'https://access.example?token=priv' } }),
    );
    const red = await send('/admin/remote-api/session');
    expect(red.status).toBe(401);
    expect(red.body).not.toContain('priv');
  });

  it('enforces Host, Origin, remote header, path traversal, size bounds and token/login errors', async () => {
    for (const host of [
      'evil.example',
      'hisfm.dev.hexly.ai.evil.example',
      'localhost@evil.example',
      'localhost:7000/p',
      'localhost.',
      '',
      '[bad',
    ])
      expect((await send('/admin/remote-api/session', { headers: { Host: host } })).status).toBe(403);
    for (const host of ['localhost:7056', '127.0.0.1:27056', '[::1]:7056', 'hisfm.dev.hexly.ai'])
      expect(
        (await send('/admin/remote-api/session', { headers: { Host: host, Origin: undefined } })).status,
      ).toBe(200);

    expect(
      (await send('/admin/remote-api/session', { headers: { 'X-Hisfm-Remote': undefined } })).status,
    ).toBe(403);
    expect((await send('/admin/remote-api/session', { headers: { 'X-Hisfm-Remote': '0' } })).status).toBe(
      403,
    );
    expect((await send('/admin/remote-api/session', { method: 'OPTIONS' })).status).toBe(405);
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(
        (await send('/admin/remote-api/episodes', { method: m, headers: { Origin: undefined } })).status,
      ).toBe(403);
      expect(
        (await send('/admin/remote-api/episodes', { method: m, headers: { Origin: 'https://evil.example' } }))
          .status,
      ).toBe(403);
    }
    expect((await send('/admin/remote-api/session', { headers: { Origin: 'null' } })).status).toBe(403);
    expect(
      (
        await send('/admin/remote-api/session', {
          method: 'POST',
          headers: { Host: 'hisfm.dev.hexly.ai', Origin: 'http://hisfm.dev.hexly.ai' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await send('/admin/remote-api/session', {
          method: 'POST',
          headers: { Host: 'hisfm.dev.hexly.ai', Origin: 'https://hisfm.dev.hexly.ai' },
        })
      ).status,
    ).toBe(200);

    for (const seg of [
      '..',
      '.',
      '%2e%2e',
      '%2F%2Fevil.example',
      '%5c..',
      '%252e%252e',
      '%00',
      '%1f',
      '%7f',
      '%invalid',
      '..\\out',
      'session#f',
    ])
      expect((await send(`/admin/remote-api/${seg}`)).status).toBe(400);

    const limit = 9 * 1024 * 1024;
    expect(
      (
        await send('/admin/remote-api/upload', {
          method: 'POST',
          headers: { 'Content-Length': String(limit + 1), Connection: 'close' },
        })
      ).status,
    ).toBe(413);
    expect(
      (await send('/admin/remote-api/upload', { method: 'POST', body: Buffer.alloc(limit + 1) })).status,
    ).toBe(413);
    expect(
      (await send('/admin/remote-api/upload', { method: 'POST', body: Buffer.alloc(limit) })).status,
    ).toBe(200);

    for (const [p, m, max] of [
      ['/productions/example/assets/audio?version=2', 'PUT', productionAudioMaxBytes],
      ['/storage', 'POST', 25 * 1024 * 1024],
    ] as const) {
      expect(
        (
          await send(`/admin/remote-api${p}`, {
            method: m,
            headers: { 'Content-Length': String(max + 1), Connection: 'close' },
          })
        ).status,
      ).toBe(413);
      expect(
        (
          await send(`/admin/remote-api${p}`, {
            method: m,
            headers: { 'Content-Type': 'audio/wav' },
            body: Buffer.alloc(10 * 1024 * 1024),
          })
        ).status,
      ).toBe(200);
    }
    for (const [p, m] of [
      ['/productions/ex/assets/audio/extra', 'PUT'],
      ['/productions/ex/assets/audio', 'POST'],
      ['/storage/cleanup', 'POST'],
      ['/storage', 'PUT'],
    ])
      expect(
        (
          await send(`/admin/remote-api${p}`, {
            method: m,
            headers: { 'Content-Length': String(limit + 1), Connection: 'close' },
          })
        ).status,
      ).toBe(413);

    for (const badTok of ['', 'not-a-jwt', 'a.b.c; evil=1', 'a'.repeat(16385)]) {
      run.mockResolvedValueOnce({ stdout: badTok, stderr: 'sensitive' });
      const r = await send('/admin/remote-api/session');
      expect(r.status).toBe(401);
      expect(r.body).not.toContain('sensitive');
    }
    run.mockRejectedValueOnce(new Error('secret'));
    expect((await send('/admin/remote-api/session')).status).toBe(401);
    remoteFetch.mockRejectedValueOnce(new Error('sensitive'));
    expect((await send('/admin/remote-api/session')).status).toBe(502);

    run.mockResolvedValueOnce({ stdout: 'secret', stderr: 'secret' });
    expect(await send('/admin/remote-connect', { method: 'POST' })).toMatchObject({
      status: 200,
      body: '{"connected":true}',
    });
    expect((await send('/admin/remote-connect')).status).toBe(405);
    expect(
      (
        await send('/admin/remote-connect', {
          method: 'POST',
          headers: { 'Content-Length': String(limit + 1), Connection: 'close' },
        })
      ).status,
    ).toBe(413);
    run.mockRejectedValueOnce(new Error('secret'));
    expect((await send('/admin/remote-connect', { method: 'POST' })).status).toBe(401);
    expect((await send('/admin/remote-connect', { method: 'POST' })).status).toBe(200);
  });

  it('deduplicates logins, enforces timeouts, cancels on disconnect and handles stream failures', async () => {
    const login = deferred<{ stdout: string; stderr: string }>();
    run.mockReturnValueOnce(login.promise);
    let seen = 0;
    server.on('request', () => {
      seen += 1;
    });
    const [p1, p2] = [
      send('/admin/remote-connect', { method: 'POST' }),
      send('/admin/remote-connect', { method: 'POST' }),
    ];
    await vi.waitFor(() => expect(seen).toBe(2));
    expect(run).toHaveBeenCalledTimes(1);
    login.resolve({ stdout: 'ok', stderr: '' });
    expect((await p1).status).toBe(200);
    expect((await p2).status).toBe(200);
    expect((await send('/admin/remote-connect', { method: 'POST' })).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(2);

    const timer = vi.spyOn(globalThis, 'setTimeout');
    expect(
      (
        await send('/admin/remote-api/productions/ex/assets/audio?version=1', {
          method: 'PUT',
          headers: { 'Content-Type': 'audio/wav' },
          body: 'wav',
        })
      ).status,
    ).toBe(200);
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 120000);
    timer.mockImplementation(((cb: Parameters<typeof nodeSetTimeout>[0], d?: number, ...a: unknown[]) =>
      nodeSetTimeout(cb, d === 30000 ? 25 : d, ...a)) as typeof setTimeout);
    remoteFetch.mockImplementationOnce(
      (_u, i) => new Promise((_r, rej) => i?.signal?.addEventListener('abort', () => rej(new Error('d')))),
    );
    expect((await send('/admin/remote-api/session')).status).toBe(504);
    expect(
      (
        await send('/admin/remote-api/upload', {
          method: 'POST',
          headers: { 'Content-Length': '10' },
          body: 'a',
          partial: true,
        })
      ).status,
    ).toBe(504);
    timer.mockRestore();

    remoteFetch.mockClear();
    const cancelled = deferred<void>();
    remoteFetch.mockImplementationOnce(
      (_u, i) =>
        new Promise((_r, rej) =>
          i?.signal?.addEventListener('abort', () => {
            cancelled.resolve();
            rej(new Error('c'));
          }),
        ),
    );
    const req1 = httpRequest({
      host: '127.0.0.1',
      port,
      path: '/admin/remote-api/session',
      headers: { 'X-Hisfm-Remote': '1' },
    });
    req1.on('error', () => {});
    req1.end();
    await vi.waitFor(() => expect(remoteFetch).toHaveBeenCalledTimes(1));
    req1.destroy();
    await cancelled.promise;

    const interrupted = deferred<void>();
    const req2 = httpRequest({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/admin/remote-api/upload',
      headers: { 'X-Hisfm-Remote': '1', Origin: origin, 'Content-Length': '10' },
    });
    req2.on('error', () => {});
    server.once('request', (inc) => {
      inc.once('error', () => interrupted.resolve());
      queueMicrotask(() => req2.destroy());
    });
    req2.write('a');
    await interrupted.promise;

    remoteFetch.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('x'));
            nodeSetTimeout(() => c.error(new Error('err')), 20);
          },
        }),
      ),
    );
    await expect(send('/admin/remote-api/session')).rejects.toThrow();
  });
});
