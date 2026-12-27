import { WorkerEntrypoint } from 'cloudflare:workers';
import {
  PUBLIC_CACHE_PURGE_BATCH_SIZE,
  PUBLIC_CACHE_TAG_FEED,
  PUBLIC_CACHE_TAG_HTML,
  publicContentResponse,
} from './public-cache';

const RETRY_DELAYS_MS = [150, 450];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class PublicContent extends WorkerEntrypoint<Env> {
  fetch(request: Request): Promise<Response> {
    return publicContentResponse(request, this.env);
  }

  async invalidate(
    tags: string[] = [PUBLIC_CACHE_TAG_HTML, PUBLIC_CACHE_TAG_FEED],
    retryDelaysMs: number[] = RETRY_DELAYS_MS,
  ): Promise<void> {
    const unique = [...new Set(tags.filter(Boolean))];
    if (!unique.length) return;
    if (!this.ctx.cache) throw new Error('Workers Cache is unavailable');
    for (let start = 0; start < unique.length; start += PUBLIC_CACHE_PURGE_BATCH_SIZE) {
      const batch = unique.slice(start, start + PUBLIC_CACHE_PURGE_BATCH_SIZE);
      let lastError: Error | null = null;
      for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
        try {
          const result = await this.ctx.cache.purge({ tags: batch });
          if (result.success) {
            lastError = null;
            break;
          }
          lastError = new Error(`Public cache purge failed: ${JSON.stringify(result.errors)}`);
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
        }
        if (attempt < retryDelaysMs.length && retryDelaysMs[attempt] > 0) await wait(retryDelaysMs[attempt]);
      }
      if (lastError) throw lastError;
    }
  }
}

export { default } from './index';
