import type { PromptSlotInput, PromptSlotTable, Scope } from '@his-fm/contracts';
import type { Appearance, AppearanceUpdate, ThemeId } from '../shared/appearance';
import type { Category, CategoryInput, PublicCategory } from '../shared/category';
import type { Episode, EpisodeInput } from '../shared/episode';
import type {
  AgentTokenRecord,
  Production,
  ProductionAction,
  ProductionBrief,
  Publication,
} from '../shared/production';
import type { SiteSeoRecord, SiteSeoUpdate } from '../shared/seo';
import type { StorageCleanupInput, StorageCleanupResult, StoragePage } from '../shared/storage';
import { type AdminEnvironment, getEnvironment } from './environment';
import { type LibraryEntry, programLibrary } from './model';

export type Session = {
  user: { email: string; name: string | null; avatar: string | null };
  mode: 'local' | 'access';
};

export type SiteSeoUpdateInput = SiteSeoUpdate;
export type CoverPreviewSource = Pick<LibraryEntry, 'id' | 'title' | 'episodeNumber'> & {
  coverUrl: string;
  categoryName: string;
};

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const enc = encodeURIComponent;
const jsonBody = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

async function requestResponse(
  path: string,
  init: RequestInit = {},
  target: 'selected' | 'local' | 'production' = 'selected',
): Promise<Response> {
  const remote =
    import.meta.env.DEV &&
    target !== 'local' &&
    (target === 'production' || getEnvironment() === 'production');
  const response = await fetch(`${remote ? '/admin/remote-api' : '/admin/api'}${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(remote ? { 'X-Hisfm-Remote': '1' } : {}),
      ...init.headers,
    },
  });
  if (!response.ok) {
    let message = response.status === 401 ? '登录已失效，请重新登录' : '暂时无法完成操作，请稍后重试';
    try {
      const body: { error?: unknown } = await response.json();
      if (typeof body.error === 'string') message = body.error;
    } catch {
      // Fall back to the default HTTP status message for non-JSON error responses.
    }
    throw new ApiError(message, response.status);
  }
  return response;
}

export async function request<T>(
  path: string,
  init: RequestInit = {},
  target: 'selected' | 'local' | 'production' = 'selected',
): Promise<T> {
  const response = await requestResponse(path, init, target);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function downloadCover(
  resource: 'productions' | 'episodes',
  id: string,
  version: number,
  theme: ThemeId,
): Promise<Blob> {
  const response = await requestResponse(
    `/${resource}/${enc(id)}/cover.png?theme=${theme}&version=${version}`,
    { headers: { Accept: 'image/png' } },
  );
  if (response.headers.get('Content-Type') !== 'image/png') {
    throw new ApiError('服务器未返回封面图片，请重新登录后重试', response.status);
  }
  return response.blob();
}

export async function connectProduction(): Promise<void> {
  try {
    await request<Session>('/session', {}, 'production');
    return;
  } catch (cause) {
    if (!(cause instanceof ApiError) || cause.status !== 401) throw cause;
  }
  const response = await fetch('/admin/remote-connect', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'X-Hisfm-Remote': '1' },
  });
  if (!response.ok) throw new ApiError('生产登录未完成，请重试', response.status);
  await request<Session>('/session', {}, 'production');
}

export const adminService = {
  session: (signal?: AbortSignal) => request<Session>('/session', { signal }, 'local'),
  login: () => request<Session>('/dev-login', { method: 'POST' }, 'local'),
  logout: () => request<void>('/logout', { method: 'POST' }, 'local'),
  list: (signal?: AbortSignal) => request<{ episodes: Episode[] }>('/episodes', { signal }),
  get: (id: string, signal?: AbortSignal) =>
    request<{ episode: Episode }>(`/episodes/${enc(id)}`, { signal }),
  create: (input: EpisodeInput) => request<{ episode: Episode }>('/episodes', jsonBody('POST', input)),
  update: (id: string, input: EpisodeInput, version: number) =>
    request<{ episode: Episode }>(`/episodes/${enc(id)}`, jsonBody('PUT', { ...input, version })),
  remove: (id: string, version: number) =>
    request<void>(`/episodes/${enc(id)}?version=${version}`, { method: 'DELETE' }),
};

const prodPath = (id: string) => `/productions/${enc(id)}`;
type ProdResult = { production: Production };

export const productionService = {
  list: (signal?: AbortSignal) => request<{ productions: Production[] }>('/productions', { signal }),
  get: (id: string, signal?: AbortSignal) => request<ProdResult>(prodPath(id), { signal }),
  create: (brief: ProductionBrief) => request<ProdResult>('/productions', jsonBody('POST', brief)),
  update: (
    id: string,
    version: number,
    fields: Partial<ProductionBrief> & { transcript?: string; summary?: string; description?: string },
  ) => request<ProdResult>(prodPath(id), jsonBody('PUT', { ...fields, version })),
  action: (id: string, action: ProductionAction) =>
    request<ProdResult>(`${prodPath(id)}/actions`, jsonBody('POST', action)),
  remove: (id: string, version: number) =>
    request<void>(`${prodPath(id)}?version=${version}`, { method: 'DELETE' }),
  cover: (id: string, version: number, file: File) =>
    request<ProdResult>(`${prodPath(id)}/assets/cover?version=${version}`, {
      method: 'PUT',
      body: file,
      headers: { 'Content-Type': file.type },
    }),
  audio: (id: string, version: number, file: File) =>
    request<ProdResult>(`${prodPath(id)}/assets/audio?version=${version}`, {
      method: 'PUT',
      body: file,
      headers: {
        'Content-Type':
          file.type === 'audio/mpeg' || file.name.toLowerCase().endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav',
      },
    }),
  detach: (id: string, version: number, asset: 'audio' | 'cover') =>
    request<ProdResult>(`${prodPath(id)}/assets/${asset}?version=${version}`, { method: 'DELETE' }),
  publish: (
    id: string,
    version: number,
    publication: Pick<Publication, 'platform' | 'publishedAt'> & { url?: string },
  ) => request<ProdResult>(`${prodPath(id)}/publications`, jsonBody('POST', { ...publication, version })),
  tokens: (signal?: AbortSignal) => request<{ tokens: AgentTokenRecord[] }>('/agent-tokens', { signal }),
  createToken: (name: string, expiresInDays: number, scopes: Scope[]) =>
    request<{ token: string; record: AgentTokenRecord }>(
      '/agent-tokens',
      jsonBody('POST', { name, expiresInDays, scopes }),
    ),
  revokeToken: (id: string) => request<void>(`/agent-tokens/${enc(id)}/revoke`, { method: 'POST' }),
  deleteToken: (id: string) => request<void>(`/agent-tokens/${enc(id)}`, { method: 'DELETE' }),
};

export const categoryService = {
  list: (signal?: AbortSignal) => request<{ categories: PublicCategory[] }>('/categories', { signal }),
  get: (id: string, signal?: AbortSignal) =>
    request<{ category: Category }>(`/categories/${enc(id)}`, { signal }),
  save: (value: Omit<CategoryInput, 'prompt'>, id?: string, version?: number, nextId?: string) =>
    request<{ category: Category }>(
      id ? `/categories/${enc(id)}` : '/categories',
      jsonBody(
        id ? 'PUT' : 'POST',
        id ? { ...value, version, ...(nextId && nextId !== id ? { nextId } : {}) } : value,
      ),
    ),
  remove: (id: string, version: number) =>
    request<void>(`/categories/${enc(id)}?version=${version}`, { method: 'DELETE' }),
};

export const promptSlotsPath = (categoryId: string | null) =>
  `${categoryId === null ? '/channel' : `/categories/${enc(categoryId)}`}/prompt-slots`;

export const promptSlotsService = {
  get: (categoryId: string | null, signal?: AbortSignal) =>
    request<PromptSlotTable>(promptSlotsPath(categoryId), { signal }),
  save: (categoryId: string | null, version: number, slots: PromptSlotInput[]) =>
    request<PromptSlotTable>(promptSlotsPath(categoryId), jsonBody('PUT', { version, slots })),
};

export const siteSeoService = {
  read: (signal?: AbortSignal) => request<{ seo: SiteSeoRecord }>('/seo', { signal }),
  save: (input: SiteSeoUpdateInput) => request<{ seo: SiteSeoRecord }>('/seo', jsonBody('PUT', input)),
};

export const storageService = {
  scan: (cursor: string | null, signal?: AbortSignal, environment: AdminEnvironment = getEnvironment()) =>
    request<StoragePage>(`/storage${cursor ? `?cursor=${enc(cursor)}` : ''}`, { signal }, environment),
  cleanup: (items: StorageCleanupInput['items'], environment: AdminEnvironment = getEnvironment()) =>
    request<StorageCleanupResult>('/storage/cleanup', jsonBody('POST', { items }), environment),
};

export function storageMediaUrl(key: string) {
  if (import.meta.env.DEV && getEnvironment() === 'production')
    return `https://f.no.mt/${key.split('/').map(enc).join('/')}`;
  return `/admin/api/storage/object?key=${enc(key)}`;
}

export const appearanceService = {
  read: (signal?: AbortSignal) => request<{ appearance: Appearance }>('/appearance', { signal }),
  save: (input: AppearanceUpdate) =>
    request<{ appearance: Appearance }>('/appearance', jsonBody('PUT', input)),
  coverSources: async (signal?: AbortSignal): Promise<CoverPreviewSource[]> => {
    const [{ productions }, { episodes }, { categories }] = await Promise.all([
      productionService.list(signal),
      adminService.list(signal),
      categoryService.list(signal),
    ]);
    return programLibrary(productions, episodes)
      .filter((row): row is LibraryEntry & { coverUrl: string } => Boolean(row.coverUrl))
      .slice(0, 4)
      .map(({ id, title, episodeNumber, coverUrl, category }) => ({
        id,
        title,
        episodeNumber,
        coverUrl,
        categoryName: categories.find((item) => item.id === category)?.name ?? category,
      }));
  },
};
