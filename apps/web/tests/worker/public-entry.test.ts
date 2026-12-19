import { beforeEach, describe, expect, it, vi } from 'bun:test';
import { PublicContent } from '../../worker/entry';

const mocks = vi.hoisted(() => ({ response: vi.fn() }));
vi.mock('../../worker/public-cache', () => ({ publicContentResponse: mocks.response }));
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
  it('delegates fetch and checks Workers Cache purge results', async () => {
    const env = {} as Env;
    const req = new Request('https://his.fm/');
    const res = new Response('ok');
    mocks.response.mockResolvedValueOnce(res);
    const purge = vi
      .fn()
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, errors: [{ message: 'Rate limited' }] });
    const entry = new PublicContent({ cache: { purge } } as unknown as ExecutionContext, env);
    expect(await entry.fetch(req)).toBe(res);
    await expect(entry.invalidate()).resolves.toBeUndefined();
    expect(purge).toHaveBeenCalledWith({ purgeEverything: true });
    await expect(entry.invalidate()).rejects.toThrow('Rate limited');
    await expect(new PublicContent({} as ExecutionContext, env).invalidate()).rejects.toThrow('unavailable');
  });
});
