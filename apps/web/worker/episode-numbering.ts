import { HttpError, isUniqueConflict } from './http';

type ExcludeIds = { productionId?: string; episodeId?: string };
export type HolderKind = 'episode' | 'production';

const fenceSql: Record<HolderKind, string> = {
  production: 'EXISTS (SELECT 1 FROM productions WHERE id = ? AND version = ? AND write_id = ?)',
  episode:
    'EXISTS (SELECT 1 FROM episodes WHERE id = ? AND version = ? AND write_id = ? AND source_production_id IS NULL)',
};

function fencedDelete(
  db: D1Database,
  claimKind: HolderKind,
  fenceKind: HolderKind,
  id: string,
  version: number,
  writeId: string,
) {
  return db
    .prepare(
      `DELETE FROM episode_number_claims WHERE holder_kind = ? AND holder_id = ? AND ${fenceSql[fenceKind]}`,
    )
    .bind(claimKind, id, id, version, writeId);
}

function fencedInsert(
  db: D1Database,
  claimKind: HolderKind,
  fenceKind: HolderKind,
  id: string,
  version: number,
  writeId: string,
  category: string,
  episodeNumber: number,
) {
  return db
    .prepare(
      `INSERT INTO episode_number_claims (category, episode_number, holder_id, holder_kind)
       SELECT ?, ?, ?, ? WHERE ${fenceSql[fenceKind]}`,
    )
    .bind(category, episodeNumber, id, claimKind, id, version, writeId);
}

export const productionClaimReleaseStatement = (
  db: D1Database,
  id: string,
  version: number,
  writeId: string,
) => fencedDelete(db, 'production', 'production', id, version, writeId);

export const productionClaimReplaceStatements = (
  db: D1Database,
  id: string,
  version: number,
  writeId: string,
  category: string,
  episodeNumber: number,
) => [
  fencedDelete(db, 'production', 'production', id, version, writeId),
  fencedInsert(db, 'production', 'production', id, version, writeId, category, episodeNumber),
];

export const episodeClaimReplaceStatements = (
  db: D1Database,
  id: string,
  version: number,
  writeId: string,
  category: string,
  episodeNumber: number,
) => [
  fencedDelete(db, 'episode', 'episode', id, version, writeId),
  fencedInsert(db, 'episode', 'episode', id, version, writeId, category, episodeNumber),
];

export const publishSnapshotClaimSyncStatements = (
  db: D1Database,
  id: string,
  version: number,
  writeId: string,
  category: string,
  episodeNumber: number,
) => [
  fencedDelete(db, 'production', 'production', id, version, writeId),
  fencedDelete(db, 'episode', 'production', id, version, writeId),
  fencedInsert(db, 'episode', 'production', id, version, writeId, category, episodeNumber),
];

export function insertEpisodeNumberClaim(
  db: D1Database,
  category: string,
  episodeNumber: number,
  holderId: string,
  holderKind: HolderKind,
) {
  return db
    .prepare(
      'INSERT INTO episode_number_claims (category, episode_number, holder_id, holder_kind) VALUES (?, ?, ?, ?)',
    )
    .bind(category, episodeNumber, holderId, holderKind);
}

export function deleteHolderEpisodeNumberClaims(db: D1Database, holderKind: HolderKind, holderId: string) {
  return db
    .prepare('DELETE FROM episode_number_claims WHERE holder_kind = ? AND holder_id = ?')
    .bind(holderKind, holderId);
}

async function episodeNumberTaken(
  db: D1Database,
  category: string,
  episodeNumber: number,
  exclude: ExcludeIds = {},
): Promise<boolean> {
  const row = await db
    .prepare(
      'SELECT holder_kind, holder_id FROM episode_number_claims WHERE category = ? AND episode_number = ?',
    )
    .bind(category, episodeNumber)
    .first<{ holder_kind: HolderKind; holder_id: string }>();
  if (!row) return false;
  if (exclude.productionId && row.holder_id === exclude.productionId) return false;
  if (exclude.episodeId && row.holder_kind === 'episode' && row.holder_id === exclude.episodeId) return false;
  return true;
}

export async function nextEpisodeNumberInCategory(
  db: D1Database,
  category: string,
  exclude: ExcludeIds = {},
): Promise<number> {
  const row = await db
    .prepare('SELECT MAX(episode_number) AS max_num FROM episode_number_claims WHERE category = ?')
    .bind(category)
    .first<{ max_num: number | null }>();
  let next = (row?.max_num ?? 0) + 1;
  while (await episodeNumberTaken(db, category, next, exclude)) next += 1;
  return next;
}

export async function assertEpisodeNumberAvailable(
  db: D1Database,
  category: string,
  episodeNumber: number,
  exclude: ExcludeIds = {},
): Promise<void> {
  if (!Number.isInteger(episodeNumber) || episodeNumber < 1)
    throw new HttpError(400, '期数必须是大于 0 的整数');
  if (await episodeNumberTaken(db, category, episodeNumber, exclude))
    throw new HttpError(409, '该栏目下已有相同期数');
}

async function resolveScopedEpisodeNumber(
  db: D1Database,
  current: { id: string; category: string; episodeNumber: number },
  fields: { category?: string; episodeNumber?: number },
  exclude: ExcludeIds,
): Promise<number> {
  const category = fields.category ?? current.category;
  if (fields.episodeNumber !== undefined) {
    await assertEpisodeNumberAvailable(db, category, fields.episodeNumber, exclude);
    return fields.episodeNumber;
  }
  return fields.category !== undefined && fields.category !== current.category
    ? nextEpisodeNumberInCategory(db, category, exclude)
    : current.episodeNumber;
}

export const resolveProductionPatchEpisodeNumber = (
  db: D1Database,
  current: { id: string; category: string; episodeNumber: number },
  fields: { category?: string; episodeNumber?: number },
) => resolveScopedEpisodeNumber(db, current, fields, { productionId: current.id });

export const resolveEpisodePatchEpisodeNumber = (
  db: D1Database,
  current: { id: string; category: string; episodeNumber: number },
  fields: { category?: string; episodeNumber?: number },
) => resolveScopedEpisodeNumber(db, current, fields, { episodeId: current.id });

export async function publishedSnapshotMatchesProduction(
  db: D1Database,
  productionId: string,
  category: string,
  episodeNumber: number,
): Promise<boolean> {
  const snapshot = await db
    .prepare('SELECT category, episode_number AS episodeNumber FROM episodes WHERE source_production_id = ?')
    .bind(productionId)
    .first<{ category: string; episodeNumber: number }>();
  return Boolean(snapshot && snapshot.category === category && snapshot.episodeNumber === episodeNumber);
}

export async function batchInsertWithEpisodeNumberClaim<T>(
  db: D1Database,
  category: string,
  holderId: string,
  insertRow: (episodeNumber: number) => { statement: D1PreparedStatement; value?: T },
  explicitEpisodeNumber?: number,
  options: { holderKind?: HolderKind; prefix?: D1PreparedStatement[] } = {},
): Promise<T> {
  const holderKind = options.holderKind ?? 'episode';
  const exclude: ExcludeIds =
    holderKind === 'production' ? { productionId: holderId } : { episodeId: holderId };
  const conflictMessage =
    holderKind === 'production' ? '该栏目下已有相同期数' : '该栏目下已有相同期数或链接名称';
  const prefix = options.prefix ?? [];
  const maxAttempts = explicitEpisodeNumber === undefined ? 16 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const episodeNumber = explicitEpisodeNumber ?? (await nextEpisodeNumberInCategory(db, category, exclude));
    if (explicitEpisodeNumber !== undefined)
      await assertEpisodeNumberAvailable(db, category, episodeNumber, exclude);
    const { statement, value } = insertRow(episodeNumber);
    try {
      const results = await db.batch([
        ...prefix,
        insertEpisodeNumberClaim(db, category, episodeNumber, holderId, holderKind),
        statement,
      ]);
      if (value !== undefined) return value;
      const row = results[prefix.length + 1]?.results?.[0] as T | undefined;
      if (!row) throw new HttpError(503, '节目暂时无法创建，请重试');
      return row;
    } catch (error) {
      const unique = isUniqueConflict(error);
      if (explicitEpisodeNumber !== undefined) {
        if (unique) throw new HttpError(409, conflictMessage);
        throw error;
      }
      if (!unique) throw error;
      if (error instanceof Error && /episodes\.category/.test(error.message))
        throw new HttpError(409, conflictMessage);
    }
  }
  /* v8 ignore next */
  throw new HttpError(503, '栏目期数暂时无法分配，请稍后重试');
}
