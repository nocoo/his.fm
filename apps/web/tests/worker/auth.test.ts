import { describe, expect, it } from 'bun:test';
import {
  AUTHOR_PROFILE_ENDPOINT,
  enrichSession,
  fetchAuthorProfile,
  hashEmail,
  normalizeEmail,
} from '../../worker/auth';

const EMAIL = 'owner@example.com';
const HASH = 'c8cd3c6427301eaf6665bccacd65ddb614527acc843a15463e3faba57124c351';

describe('worker/auth profile & session enrichment', () => {
  it('normalizes and hashes email and fetches profile with manual redirect and timeout', async () => {
    expect(normalizeEmail('  Owner@Example.com  ')).toBe(EMAIL);
    expect(await hashEmail('  OWNER@EXAMPLE.COM\n')).toBe(HASH);
    await expect(fetchAuthorProfile('   ')).resolves.toEqual({ name: null, avatar: null });
    let init: RequestInit | undefined;
    const fetchFn = async (input: RequestInfo | URL, requestInit?: RequestInit) => {
      init = requestInit;
      expect(String(input)).toBe(`${AUTHOR_PROFILE_ENDPOINT}?hash=${HASH}`);
      return new Response(JSON.stringify({ name: 'Zheng Li', avatar: 'https://img.example/a.png' }));
    };
    await expect(enrichSession({ user: { email: EMAIL }, mode: 'access' }, fetchFn)).resolves.toEqual({
      user: { email: EMAIL, name: 'Zheng Li', avatar: 'https://img.example/a.png' },
      mode: 'access',
    });
    expect(init?.redirect).toBe('manual');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('rejects insecure avatars, oversized bodies and fails soft on HTTP/parse errors', async () => {
    await expect(
      fetchAuthorProfile(
        EMAIL,
        async () => new Response(JSON.stringify({ name: 'Z', avatar: 'http://bad/a.png' })),
      ),
    ).resolves.toEqual({ name: 'Z', avatar: null });
    for (const res of [
      new Response('missing', { status: 404 }),
      new Response('not-json'),
      new Response('[]'),
      new Response('{"name":"A"}', { headers: { 'Content-Length': '100000' } }),
    ])
      await expect(fetchAuthorProfile(EMAIL, async () => res)).resolves.toEqual({ name: null, avatar: null });
  });
});
