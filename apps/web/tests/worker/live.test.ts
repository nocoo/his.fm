import { describe, expect, it, vi } from 'bun:test';

import { version } from '../../../../package.json';
import { handleLive } from '../../worker/live';

function expectLiveHeaders(response: Response): void {
  expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('X-Robots-Tag')).toBe('noindex');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
}

describe('handleLive', () => {
  it('returns 200 ok with required headers and no success logging', async () => {
    const first = vi.fn().mockResolvedValue({ ok: 1 });
    const prepare = vi.fn(() => ({ first }));
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await handleLive({ DB: { prepare } } as unknown as Pick<Env, 'DB'>);
      expect(response.status).toBe(200);
      expectLiveHeaders(response);
      expect(prepare).toHaveBeenCalledWith('SELECT 1 AS ok');
      const text = await response.text();
      expect(text.length).toBeLessThanOrEqual(4096);
      expect(JSON.parse(text)).toEqual({
        status: 'ok',
        service: 'his.fm',
        version,
        revision: 'test-revision',
        checks: { db: 'ok' },
      });
      expect(logSpy).not.toHaveBeenCalled();
      expect(infoSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      infoSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('returns 503 down when DB binding is missing', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await handleLive({} as unknown as Pick<Env, 'DB'>);
      expect(response.status).toBe(503);
      expectLiveHeaders(response);
      expect(await response.json()).toEqual({
        status: 'down',
        service: 'his.fm',
        version,
        revision: 'test-revision',
        checks: { db: 'error' },
      });
      expect(errorSpy).toHaveBeenCalledWith('live_check_missing_binding', 'DB');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('returns sanitized 503 down on DB error, unexpected result, or deadline timeout', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failed = await handleLive({
        DB: {
          prepare: vi.fn(() => ({
            first: vi.fn().mockRejectedValue(new Error('secret d1 failure')),
          })),
        },
      } as unknown as Pick<Env, 'DB'>);
      expect(failed.status).toBe(503);
      expectLiveHeaders(failed);
      const text = await failed.text();
      expect(text).not.toContain('secret d1 failure');
      expect(JSON.parse(text)).toEqual({
        status: 'down',
        service: 'his.fm',
        version,
        revision: 'test-revision',
        checks: { db: 'error' },
      });

      const badRow = await handleLive({
        DB: { prepare: vi.fn(() => ({ first: vi.fn().mockResolvedValue({ ok: 0 }) })) },
      } as unknown as Pick<Env, 'DB'>);
      expect(badRow.status).toBe(503);

      const never = new Promise<never>(() => {});
      const timedOut = await handleLive(
        {
          DB: { prepare: vi.fn(() => ({ first: vi.fn(() => never) })) },
        } as unknown as Pick<Env, 'DB'>,
        15,
      );
      expect(timedOut.status).toBe(503);
      expectLiveHeaders(timedOut);
      expect(await timedOut.json()).toEqual({
        status: 'down',
        service: 'his.fm',
        version,
        revision: 'test-revision',
        checks: { db: 'error' },
      });
      expect(errorSpy).toHaveBeenCalledWith('live_check_db_failed', 'live_timeout');
    } finally {
      errorSpy.mockRestore();
    }
  });
});
