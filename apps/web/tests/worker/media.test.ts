import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, expect, it, vi } from 'bun:test';
import worker from '../../worker';
import { byteRange, streamMedia } from '../../worker/media';
import { createTestMiniflare } from './worker-fixture';

let mf: Miniflare;
let env: Env;
const bytes = '0123456789';
const key = 'productions/example/audio.wav';
const call = (headers: Record<string, string | undefined> = {}, method = 'GET') =>
  worker.fetch(
    new Request(`https://his.fm/media/${key}`, {
      method,
      headers: Object.entries(headers).flatMap(([k, v]) => (v === undefined ? [] : [[k, v]])),
    }),
    env,
  );

beforeAll(async () => {
  ({ miniflare: mf, env } = await createTestMiniflare('media-test', { migrate: false }));
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: 'audio/wav' } });
});
afterAll(() => mf.dispose());

it('streams GET/HEAD with validators, byte ranges, 416 errors and etag fencing', async () => {
  const res = await call();
  expect(res.status).toBe(200);
  expect(res.headers.get('Content-Length')).toBe('10');
  expect(res.headers.get('Accept-Ranges')).toBe('bytes');
  expect(await res.text()).toBe(bytes);
  const etag = res.headers.get('ETag') ?? '';
  const date = res.headers.get('Last-Modified') ?? '';
  const head = await call({ Range: 'bytes=0-1' }, 'HEAD');
  expect(head.headers.has('Content-Range')).toBe(false);
  expect(await head.text()).toBe('');

  for (const h of [
    { 'If-None-Match': etag },
    { 'If-None-Match': `W/${etag}` },
    { 'If-None-Match': '*' },
    { 'If-None-Match': `"other", ${etag}` },
    { 'If-Modified-Since': date },
  ])
    for (const m of ['GET', 'HEAD']) {
      const r = await call(h, m);
      expect(r.status).toBe(304);
      expect(r.headers.has('Content-Length')).toBe(false);
    }
  for (const h of [
    { 'If-None-Match': '"other"', 'If-Modified-Since': date },
    { 'If-Modified-Since': 'Thu, 01 Jan 1970 00:00:00 GMT' },
    { 'If-Modified-Since': 'invalid' },
    { 'If-Match': etag },
    { 'If-Match': '*' },
    { 'If-Match': `W/"other", ${etag}` },
    { 'If-Match': etag, 'If-Unmodified-Since': 'Thu, 01 Jan 1970 00:00:00 GMT' },
    { 'If-Unmodified-Since': date },
  ])
    expect(await (await call(h)).text()).toBe(bytes);
  for (const h of [
    { 'If-Match': '"other"' },
    { 'If-Match': `W/${etag}` },
    { 'If-Unmodified-Since': 'Thu, 01 Jan 1970 00:00:00 GMT' },
  ])
    expect((await call(h)).status).toBe(412);

  const obj = await env.MEDIA.head(key);
  if (!obj) throw new Error('Missing fixture');
  for (const [range, exp, cr] of [
    ['bytes=2-5', '2345', 'bytes 2-5/10'],
    ['bytes=7-', '789', 'bytes 7-9/10'],
    ['bytes=-3', '789', 'bytes 7-9/10'],
    ['bytes=0-999', bytes, 'bytes 0-9/10'],
    ['bytes=-999', bytes, 'bytes 0-9/10'],
  ]) {
    const r = await call({ Range: range });
    expect(r.status).toBe(206);
    expect(r.headers.get('Content-Range')).toBe(cr);
    expect(await r.text()).toBe(exp);
  }
  for (const v of [obj.httpEtag, obj.uploaded.toUTCString()])
    expect((await call({ Range: 'bytes=2-5', 'If-Range': v })).status).toBe(206);
  for (const v of ['"different"', `W/${obj.httpEtag}`, 'Thu, 01 Jan 1970 00:00:00 GMT', 'invalid'])
    expect((await call({ Range: 'bytes=2-5', 'If-Range': v })).status).toBe(200);
  expect((await call({ Range: 'bytes=2-5', 'If-None-Match': obj.httpEtag })).status).toBe(304);

  for (const range of [
    'bytes=99-',
    'bytes=5-2',
    'bytes=-0',
    'bytes=-',
    'bytes=1-2,4-5',
    'items=0-1',
    'bytes=99999999999999999-',
  ]) {
    const r = await call({ Range: range });
    expect(r.status).toBe(416);
    expect(r.headers.get('Content-Range')).toBe('bytes */10');
  }
  expect(byteRange('bytes=0-', 0)).toBeNull();
  expect(byteRange('bytes=0-0', 10)).toEqual({ offset: 0, length: 1 });
  expect((await call(undefined, 'POST')).status).toBe(405);
  expect((await worker.fetch(new Request('https://his.fm/media/missing.wav'), env)).status).toBe(404);

  const req = new Request(`https://his.fm/media/${key}`, { headers: { Range: 'bytes=0-2' } });
  const get = vi.fn(async () => null);
  await expect(streamMedia(req, { get } as unknown as R2Bucket, obj, new Headers())).rejects.toMatchObject({
    status: 409,
  });
  get.mockResolvedValueOnce(obj as never);
  await expect(streamMedia(req, { get } as unknown as R2Bucket, obj, new Headers())).rejects.toMatchObject({
    status: 409,
  });
  expect(get).toHaveBeenCalledWith(key, {
    range: { offset: 0, length: 3 },
    onlyIf: { etagMatches: obj.etag },
  });
});
