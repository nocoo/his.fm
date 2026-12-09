import { readdirSync, readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

let mf: Miniflare;
let db: D1Database;

beforeAll(async () => {
  mf = new Miniflare({
    workers: [
      {
        config: {
          name: 'episode-numbering-test',
          compatibilityDate: '2026-09-24',
          manifest: {
            mainModule: 'index.js',
            modules: {
              'index.js': { type: 'esm', contents: 'export default {fetch(){return new Response("ok")}}' },
            },
          },
          env: {
            DB: { type: 'd1', name: 'episode-numbering' },
            ENVIRONMENT: { type: 'json', value: 'local' },
          },
        },
      },
    ],
  });
  db = (await mf.getBindings<Env>()).DB;
  for (const name of readdirSync(new URL('../../migrations/', import.meta.url)).sort()) {
    if (!name.endsWith('.sql')) continue;
    await db.batch(
      readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8')
        .split(';')
        .filter((sql) => sql.trim())
        .map((sql) => db.prepare(sql)),
    );
  }
});

beforeEach(async () => {
  await db.batch(
    ['episode_number_claims', 'episodes', 'productions'].map((table) => db.prepare(`DELETE FROM ${table}`)),
  );
});

afterAll(() => mf.dispose());

describe('episode_number_claims', () => {
  it('allocates next free numbers, rejects conflicts/invalid numbers and supports exclusions', async () => {
    await insertEpisodeNumberClaim(db, 'life', 1, 'production-1', 'production').run();
    await insertEpisodeNumberClaim(db, 'life', 2, 'second', 'episode').run();
    expect(await nextEpisodeNumberInCategory(db, 'life')).toBe(3);
    await expect(assertEpisodeNumberAvailable(db, 'life', 0)).rejects.toBeInstanceOf(HttpError);
    await expect(assertEpisodeNumberAvailable(db, 'life', 2)).rejects.toMatchObject({ status: 409 });
    await expect(
      assertEpisodeNumberAvailable(db, 'life', 2, { productionId: 'other' }),
    ).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      assertEpisodeNumberAvailable(db, 'life', 2, { episodeId: 'second' }),
    ).resolves.toBeUndefined();
    await expect(
      assertEpisodeNumberAvailable(db, 'life', 2, { productionId: 'second' }),
    ).resolves.toBeUndefined();
    await deleteHolderEpisodeNumberClaims(db, 'episode', 'second').run();
    expect(await nextEpisodeNumberInCategory(db, 'life')).toBe(2);
  });

  it('resolves patch numbers for category moves, explicit numbers and unchanged patches', async () => {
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
  });

  it('inserts claims atomically via batchInsertWithEpisodeNumberClaim for both holder kinds', async () => {
    await insertEpisodeNumberClaim(db, 'life', 1, 'other', 'episode').run();
    const assigned = await batchInsertWithEpisodeNumberClaim(
      db,
      'life',
      'prod-a',
      (num) => ({ statement: db.prepare('SELECT 1'), value: num }),
      undefined,
      { holderKind: 'production' },
    );
    expect(assigned).toBe(2);
    await expect(
      batchInsertWithEpisodeNumberClaim(
        db,
        'life',
        'prod-b',
        (num) => ({ statement: db.prepare('SELECT 1'), value: num }),
        2,
        { holderKind: 'production' },
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe('assertCategoryIdAvailable', () => {
  it('rejects ids reserved by legacy aliases for new identifiers', async () => {
    await db
      .prepare('INSERT INTO category_id_aliases (alias, category_id) VALUES (?, ?)')
      .bind('legacy-slot', 'life')
      .run();
    await expect(assertCategoryIdAvailable(db, 'legacy-slot')).rejects.toMatchObject({ status: 409 });
    await expect(assertCategoryIdAvailable(db, 'life', 'life')).resolves.toBeUndefined();
  });
});
