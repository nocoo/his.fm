import { beforeEach, describe, expect, it, vi } from 'bun:test';
import { PublicContent } from '../../worker/entry';

const mocks = vi.hoisted(() => ({ response: vi.fn() }));
vi.mock('../../worker/public-cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../worker/public-cache')>()),
  publicContentResponse: mocks.response,
}));
vi.mock('../../worker/index', () => ({ default: {} }));
vi.mock('cloudflare:workers', () => ({
  WorkerEntrypoint: class {
    constructor(
      public ctx: ExecutionContext,
      public env: Env,
    ) {}
  },
}));

beforeEach(() => vi.resetAllMocks());

describe('PublicContent entrypoint', () => {
  it('delegates fetch, skips empty tag purges, batches tags, and retries transient failures', async () => {
    const env = {} as Env;
    const req = new Request('https://his.fm/');
    const res = new Response('ok');
    mocks.response.mockResolvedValueOnce(res);
    const purge = vi
      .fn()
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, errors: [{ message: 'Transient' }] })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValue({ success: false, errors: [{ message: 'Rate limited' }] });
    const entry = new PublicContent({ cache: { purge } } as unknown as ExecutionContext, env);
    expect(await entry.fetch(req)).toBe(res);

    // Empty tags list must be a no-op without calling ctx.cache.purge
    await expect(entry.invalidate([])).resolves.toBeUndefined();
    expect(purge).not.toHaveBeenCalled();

    // 25 tags split across 2 batches (20 + 5)
    const many = Array.from({ length: 25 }, (_, i) => `tag-${i}`);
    await expect(entry.invalidate(many)).resolves.toBeUndefined();
    expect(purge).toHaveBeenCalledTimes(2);
    expect(purge).toHaveBeenNthCalledWith(1, { tags: many.slice(0, 20) });
    expect(purge).toHaveBeenNthCalledWith(2, { tags: many.slice(20) });

    // Succeeds on retry attempt 2
    await expect(entry.invalidate(['public-html', 'public-feed'])).resolves.toBeUndefined();
    expect(purge).toHaveBeenCalledTimes(4);

    // Exhausts all 3 retry attempts and throws
    await expect(entry.invalidate(['public-html'])).rejects.toThrow('Rate limited');
    expect(purge).toHaveBeenCalledTimes(7);

    await expect(new PublicContent({} as ExecutionContext, env).invalidate(['public-html'])).rejects.toThrow(
      'unavailable',
    );
  });
});
