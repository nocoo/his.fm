import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, expect, it } from 'bun:test';
import { assertCategoryIdAvailable } from '../../worker/categories';
import {
  assertEpisodeNumberAvailable,
  batchInsertWithEpisodeNumberClaim,
  deleteHolderEpisodeNumberClaims,
  insertEpisodeNumberClaim,
  nextEpisodeNumberInCategory,
  resolveEpisodePatchEpisodeNumber,
  resolveProductionPatchEpisodeNumber,
} from '../../worker/episode-numbering';
import { HttpError } from '../../worker/http';
import { createTestMiniflare } from './worker-fixture';

let mf: Miniflare;
let db: D1Database;

beforeAll(async () => {
  const ctx = await createTestMiniflare('episode-numbering-test', { dbName: 'episode-numbering' });
  mf = ctx.miniflare;
  db = ctx.env.DB;
});
beforeEach(async () => {
  await db.batch(
    ['episode_number_claims', 'episodes', 'productions'].map((t) => db.prepare(`DELETE FROM ${t}`)),
  );
});
afterAll(() => mf.dispose());

it('allocates, validates, resolves patches, batch-inserts claims and rejects alias collisions', async () => {
  await insertEpisodeNumberClaim(db, 'life', 1, 'production-1', 'production').run();
  await insertEpisodeNumberClaim(db, 'life', 2, 'second', 'episode').run();
  expect(await nextEpisodeNumberInCategory(db, 'life')).toBe(3);
  await expect(assertEpisodeNumberAvailable(db, 'life', 0)).rejects.toBeInstanceOf(HttpError);
  await expect(assertEpisodeNumberAvailable(db, 'life', 2)).rejects.toMatchObject({ status: 409 });
  await expect(assertEpisodeNumberAvailable(db, 'life', 2, { productionId: 'other' })).rejects.toMatchObject({
    status: 409,
  });
  await expect(assertEpisodeNumberAvailable(db, 'life', 2, { episodeId: 'second' })).resolves.toBeUndefined();
  await expect(
    assertEpisodeNumberAvailable(db, 'life', 2, { productionId: 'second' }),
  ).resolves.toBeUndefined();
  await deleteHolderEpisodeNumberClaims(db, 'episode', 'second').run();
  expect(await nextEpisodeNumberInCategory(db, 'life')).toBe(2);

  await insertEpisodeNumberClaim(db, 'life', 4, 'production-2', 'production').run();
  expect(
    await resolveProductionPatchEpisodeNumber(
      db,
      { id: 'production-2', category: 'life', episodeNumber: 4 },
      { category: 'learning' },
    ),
  ).toBe(1);
  expect(
    await resolveProductionPatchEpisodeNumber(
      db,
      { id: 'production-2', category: 'life', episodeNumber: 4 },
      {},
    ),
  ).toBe(4);
  expect(
    await resolveEpisodePatchEpisodeNumber(
      db,
      { id: 'episode-2', category: 'life', episodeNumber: 2 },
      { episodeNumber: 5 },
    ),
  ).toBe(5);
  expect(
    await resolveEpisodePatchEpisodeNumber(db, { id: 'episode-2', category: 'life', episodeNumber: 2 }, {}),
  ).toBe(2);

  const mk = (num: number) => ({ statement: db.prepare('SELECT 1'), value: num });
  expect(
    await batchInsertWithEpisodeNumberClaim(db, 'life', 'prod-a', mk, undefined, {
      holderKind: 'production',
    }),
  ).toBe(5);
  await expect(
    batchInsertWithEpisodeNumberClaim(db, 'life', 'prod-b', mk, 5, { holderKind: 'production' }),
  ).rejects.toMatchObject({ status: 409 });

  await db.prepare('INSERT INTO category_id_aliases VALUES (?,?)').bind('legacy-slot', 'life').run();
  await expect(assertCategoryIdAvailable(db, 'legacy-slot')).rejects.toMatchObject({ status: 409 });
  await expect(assertCategoryIdAvailable(db, 'life', 'life')).resolves.toBeUndefined();
});
