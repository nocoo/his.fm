# Cloudflare Resource & Cache Optimization Design — 2026-12-27

## 1. Background & Verified Production Baseline

Read-only telemetry collected on `2026-12-27` via the pinned `cf` CLI (`cf sql query`, `cf d1 query`, `cf d1 insights`, `cf r2 objects list`, `cf workers get`) against production (`his-fm`, D1 `66f7e201-22a8-450d-838d-ecbc382afbc6`, R2 `his-fm`, 100 published episodes at snapshot time) established the following baseline:

- **Worker CPU (account #1 hotspot in 12/10–12/27)**: `his-fm` consumed `2.29M ms` CPU over `127.7k` requests (`17.93 ms/req`, `18.1%` of account CPU). In the 7-day `logs.workersLogs` breakdown (`912k ms` total):
  - `HTML?_hisfm_r`: `397.2k ms` (`43.6%`, `7,220` origin renders; episode detail avg `62.8 ms`).
  - `/feed.xml?_hisfm_r`: `356.5k ms` (`39.1%`, `5,020` origin builds, avg `71.0 ms` CPU / `4.41 s` wall time).
  - `/api/agent/*`: `34.8k ms` (`3.8%`, `PUT .../assets/cover` avg `1,016 ms` CPU / peak `1,819 ms` / `6.46 s` total invocation wall time including `ctx.waitUntil` WASM pregeneration; client HTTP response finishes before `waitUntil` completes, but `waitUntil` work counts fully toward Worker CPU and billed wall time).
  - `thumbnail?_hisfm_r`: `26.9k ms` (`2.9%`, `1,529` origin transforms, avg `17.6 ms` CPU / `740 ms` wall time).
- **R2 Class B `HEAD` loop in `/feed.xml`**: `enclosureForEpisode()` in `apps/web/worker/feed.ts` invokes `env.MEDIA.head(key)` for every published episode (`100` calls per feed rebuild). Over 12/10–12/27, true R2 operations (`COUNT(*)`, already weight-adjusted by Cloudflare SQL API) were `952.3k` (`930.4k` zero-byte MP3 `HEAD`, `97.7%`; 12/01–12/27 total `1.27M` — below the 10M free tier, after correcting an earlier ad-hoc `SUM(sampleInterval)` query that double-weighted adaptive sampling by ~14x). The loop still drives `4.41 s` feed wall time, caused client disconnects (`25` HTTP `0` events on 12/26), triggered R2 `10058` concurrent-read throttling on 12/23, and will breach Cloudflare Workers Paid's `1,000` subrequests/request limit as the catalogue scales. At snapshot time, all `100/100` published episodes have exact `$.assets.audio.size` and `$.assets.audio.mimeType` in `productions.data`.
- **`PublicContent` Workers Cache hit ratio is only `21.0%`**: Over 7 days (`events.workersCacheRequests`, `19,932` lookups), statuses were: `hit` `4,188` (`21.0%`), `miss` `7,235` (`36.3%`), `updating` `4,372` (`21.9%`, SWR background revalidation), `expired` `4,063` (`20.4%`), and `bypass` `74` (`0.4%`) — `79.0%` non-hit (`78.6%` triggering sync or async origin work). Four compounding defects cause this:
  1. **`304 + Cache-Control: no-store` revalidation bug (inner + outer)**: `publicContentResponse()` copies Cloudflare Cache's revalidation `If-None-Match` into `feedResponse()`, receives `304 Not Modified`, and line 95 (`if (response.status !== 200) response.headers.set('Cache-Control', 'no-store')`) overwrites `Cache-Control` with `no-store`, preventing freshness renewal (`2,310/5,020` feed origin runs returned `304` after 4.55 s of full rebuild). Separately, the outer gateway wrapper in `apps/web/worker/index.ts:258` (`response.status >= 300 && response.status < 400`) also overwrites client `304` responses (RSS, `art.jpg`, `share.jpg`, `/media/*`) with `Cache-Control: no-store`.
  2. **Over-broad `purgeEverything`**: `invalidatesPublicContent()` matches all writes under `/productions` and `/categories`, firing `ctx.cache.purge({ purgeEverything: true })` ~150 times in 7 days for draft edits, cover/audio uploads, workflow actions, and prompt-slot tweaks (vs. only `12` actual publication mutations), wiping HTML, RSS, and `immutable` thumbnails.
  3. **Short edge TTL + version-scoped cache**: `s-maxage=300` (HTML) and `max-age=300` (RSS) expire every 5 minutes under Apple `iTMS` (`6,152` req/7d) and AI crawler sweeps. Furthermore, Cloudflare Workers Cache defaults to `crossVersionCache: false`, and thumbnails also carry `_hisfm_r=<rev>`, invalidating all cached thumbnails on every deploy.
  4. **Cloudflare Images Binding waste**: `3,884` raw binding calls in Dec 1–27 (`97.7%` from 6 thumbnail widths `[160, 240, 320, 480, 640, 960]`). Per Cloudflare's 2026-07-01 changelog, Images Binding bills per unique `(source, params)` per calendar month (~700–900 unique combinations currently vs. 5,000 free cap), but cache churn forces redundant R2 PNG reads and WebP re-encoding, and 6 widths shrink long-term catalogue headroom.
- **D1 reads (`75.7M` rows in 12/10–12/27, `25.7M` in 7d)**: `90.6%` comes from `feed.ts`'s `episode_mentions JOIN episodes` query (`4,925` runs in 7d). `EXPLAIN QUERY PLAN` confirms both `episodes_public` and `sqlite_autoindex_episode_mentions_1` are already used; the read volume is driven by feed cache churn, not missing indexes.
- **Observability logs**: `head_sampling_rate = 1` generates `164.2 MB` (`53.8k` events) per 7 days, `68%` from routine public HTML/RSS hits.
- **Live `art.jpg` HTTP `422` defect**: `103` failures in 7 days (`封面字体资源超出限制，请缩短标题或分类`). Two published episodes (`#15 the-future-is-proactive`, `#19 henry-fan-2134917101525799331`) require `2.18–2.19 MiB` of Noto Serif SC font shards under `stillwood`, `soft-landing`, and `alpine-bloom`, exceeding `maxFontBytes = 2 MiB` in `apps/web/worker/cover-fonts.ts`.

---

## 2. Approved Scope

The owner approved the following optimization bundle (no future scheduled publishing is used; owner authorized full local testing and production deployment of `his.fm` after 3 review rounds):

| ID | Change | Target |
| --- | --- | --- |
| **1A** | Persist `(audio_size_bytes, audio_mime_type, audio_meta_url)` on `episodes`; eliminate `/feed.xml` and `/api/card` R2 `HEAD` loops safely across migration/rollback and optimistic-lock conflicts | D1 migration `0031`, `production.ts`, `episodes.ts`, `feed.ts`, `card.ts` |
| **2A** | Validate original GET/HEAD method first, strip internal `_hisfm_r`/`_hisfm_t` params before canonical URL validation, strip conditional headers inside `PublicContent`, and preserve `Cache-Control` on `304` in both inner `PublicContent` and outer gateway `index.ts` | `public-cache.ts`, `index.ts`, `feed-response.ts` |
| **2B** | Narrow `invalidatesPublicContent()` to public-affecting mutations only; switch to deterministic `Cache-Tag` scoped purge (`public-html`, `public-feed`, `ep-*` thumbnail tags on delete/withdraw/edit); add bounded retry + generation-fenced D1 pending-purge queue + strictly-scoped `POST /{admin,agent}/cache/purge` recovery endpoint + Cron retry + fail-soft post-commit boundary | `public-cache.ts`, `entry.ts`, `index.ts`, `management.ts`, `0031`, `agent-contract.ts` |
| **2C** | Separate internal Workers Cache TTL (`s-maxage=86400`) from outer delivery policies (`private, no-cache` for nonce-bearing HTML; `max-age=300, s-maxage=300, swr=600` for RSS; dedicated short policy for `/llms.txt`) | `public-runtime.ts`, `public-cache.ts`, `index.ts`, `feed-response.ts`, `agent-api.ts` |
| **2D-1** | Defer `pregenerateEpisodeArt` to public artwork-affecting mutations only (publication, standalone published episode changes, category name changes, actual theme changes); filter `published_at <= now` | `management.ts`, `episode-art-pregenerate.ts`, `episode-art.ts` |
| **3A** | Narrow responsive thumbnail widths to `[240, 480, 960]` (`src` default `480.webp`); enable top-level `crossVersionCache: true` and version thumbnails via an independent render revision (`_hisfm_t`) while keeping HTML/RSS isolated by `_hisfm_r` | `src/shared/episode-art.ts`, `apps/web/cloudflare.config.ts`, `worker/index.ts`, `worker/public-cache.ts` |
| **4B** | Set production Worker observability log sampling to `headSamplingRate: 0.1` | `apps/web/cloudflare.config.ts` |
| **4C** | Measure cold `workerd` WASM memory for `2.2 MiB` and up to `4 MiB` font sets under unified render serialization, then raise `maxFontBytes` to the verified safe cap (`4 MiB` if cold `workerd` passes safely, otherwise `3 MiB`) to fix live `art.jpg` `422` failures across all 8 themes | `apps/web/worker/cover-fonts.ts`, `apps/web/worker/cover-raster.ts`, `apps/web/worker/cover.ts`, `apps/web/worker/episode-art.ts` |
| **S2** | Synchronize all `his.fm` runtime contracts/docs (`agent-contract.ts`, `docs/api-onboarding.md`, `docs/agent-api.md`, `docs/appearance.md`, `docs/card-api.md`, `docs/architecture.md`, `docs/seo.md`, `docs/operations.md`, `docs/ci-cd.md`, `README.md`, `docs/README.en.md`, `CHANGELOG.md`) and `system2/his.fm` Orca skills & scripts (`_shared/hisfm_api.py`, `hisfm-site-api`, `hisfm-publish`, `hisfm-episode-delivery`, `hisfm-episode-cover`, `skills.md`) per Pink Elephant principle | `his.fm` repo + `system` repo (`system2/his.fm/` only; `system` commits staged explicitly, push handled separately) |

Out of scope (explicitly declined): R2 thumbnail persistence (`3B`), `WITHOUT ROWID` table rebuild (`4A`), R2 MP3 bitrate changes (`4D`), skipping D1 checks on `art.jpg` (`2D-2`), and SSR bootstrap restructuring (`2D-3`).

---

## 3. Detailed Technical Design

### 3.1 `1A` — Persisted Audio Metadata, Safe Migration & Zero-`HEAD` Enclosures

#### Schema & Migration (`apps/web/migrations/0031_episode_audio_metadata.sql`)

To guarantee zero metadata drift during the deploy window (D1 migration runs before the new Worker deploys) or any rollback, bind cached metadata directly to the exact URL it describes via `audio_meta_url`. Also add `public_cache_pending_purges` (for §3.2 failure recovery) in the same migration:

```sql
ALTER TABLE episodes ADD COLUMN audio_size_bytes INTEGER
  CHECK (audio_size_bytes IS NULL OR (audio_size_bytes > 0 AND audio_size_bytes <= 9007199254740991));
ALTER TABLE episodes ADD COLUMN audio_mime_type TEXT
  CHECK (audio_mime_type IS NULL OR audio_mime_type IN ('audio/mpeg', 'audio/wav'));
ALTER TABLE episodes ADD COLUMN audio_meta_url TEXT;

UPDATE episodes
SET
  audio_size_bytes = (
    SELECT json_extract(p.data, '$.assets.audio.size')
    FROM productions p
    WHERE p.id = episodes.source_production_id
      AND json_type(p.data, '$.assets.audio.url') = 'text'
      AND json_extract(p.data, '$.assets.audio.url') = episodes.audio_url
      AND json_type(p.data, '$.assets.audio.size') = 'integer'
      AND json_extract(p.data, '$.assets.audio.size') > 0
      AND json_extract(p.data, '$.assets.audio.size') <= 9007199254740991
      AND json_extract(p.data, '$.assets.audio.mimeType') IN ('audio/mpeg', 'audio/wav')
  ),
  audio_mime_type = (
    SELECT json_extract(p.data, '$.assets.audio.mimeType')
    FROM productions p
    WHERE p.id = episodes.source_production_id
      AND json_type(p.data, '$.assets.audio.url') = 'text'
      AND json_extract(p.data, '$.assets.audio.url') = episodes.audio_url
      AND json_type(p.data, '$.assets.audio.size') = 'integer'
      AND json_extract(p.data, '$.assets.audio.size') > 0
      AND json_extract(p.data, '$.assets.audio.size') <= 9007199254740991
      AND json_extract(p.data, '$.assets.audio.mimeType') IN ('audio/mpeg', 'audio/wav')
  ),
  audio_meta_url = episodes.audio_url
WHERE source_production_id IS NOT NULL
  AND audio_url IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM productions p
    WHERE p.id = episodes.source_production_id
      AND json_type(p.data, '$.assets.audio.url') = 'text'
      AND json_extract(p.data, '$.assets.audio.url') = episodes.audio_url
      AND json_type(p.data, '$.assets.audio.size') = 'integer'
      AND json_extract(p.data, '$.assets.audio.size') > 0
      AND json_extract(p.data, '$.assets.audio.size') <= 9007199254740991
      AND json_extract(p.data, '$.assets.audio.mimeType') IN ('audio/mpeg', 'audio/wav')
  );

CREATE TABLE public_cache_pending_purges (
  tag TEXT PRIMARY KEY,
  generation TEXT NOT NULL,
  failed_at TEXT NOT NULL
);
```

Safety properties:
- `json_type(..., '$.assets.audio.size') = 'integer'` rejects malformed strings (`"13x"`), floats (`3.9`), booleans (`true`), and `> Number.MAX_SAFE_INTEGER`.
- Both `audio_size_bytes` and `audio_mime_type` (plus `audio_meta_url`) are only written as a complete, verified triple; any invalid/unsupported/missing field leaves all three `NULL`.
- If the old Worker updates `episodes.audio_url` between migration `0031` and Worker cutover (or after a rollback), `audio_meta_url` still holds the old URL (`audio_meta_url !== audio_url`), so the new Worker refuses the fast path and falls back safely to `R2.head()`. No SQLite triggers are needed, preserving compatibility with migration runners that split SQL on `;`.

#### Atomic Metadata Tuple & Immutable Key Rules

Define a shared helper `normalizePersistedAudioMetadata(audioUrl, size, mimeType, key)` used by both `publishProduction()` and standalone `mutateEpisode()`:
- Immutable R2 key eligibility: only persist metadata when the resolved object key is immutable (NOT `uploads/*` staging keys that `audio/bind` deletes, and NOT `reference/voices/*` mutable named voice previews). For mutable/staging keys or external URLs, persist `(null, null, null)` so reads always validate live via R2.
- Normalize `contentType`: split on `;`, trim, lowercase. Only persist when `Number.isSafeInteger(size) && size > 0` AND:
  - explicit `contentType` is `'audio/mpeg'` or `'audio/wav'`, OR
  - `contentType` is absent/empty AND the URL pathname ends with `.mp3` (`audio/mpeg`) or `.wav` (`audio/wav`).
  - If explicit `contentType` is any other value (e.g., `application/octet-stream`, `image/png`, `video/mp4`, `audio/x-wav`), persist `(null, null, null)` so reads fall back or reject consistently with `feed.test.ts`.
- Persist `(size, normalizedMime, audioUrl)` atomically or `(null, null, null)` atomically — never half-populated metadata.

#### Write Paths & Optimistic-Lock Atomicity (P2-03)

1. **`publishProduction()` (`apps/web/worker/production.ts`)**:
   - Compute `audioMeta = normalizePersistedAudioMetadata(next.assets.audio?.url ?? null, next.assets.audio?.size, next.assets.audio?.mimeType, next.assets.audio?.key ?? null)`.
   - Write `audio_size_bytes`, `audio_mime_type`, `audio_meta_url`, and `write_id = writeId` in both `INSERT` and `ON CONFLICT(source_production_id) DO UPDATE SET`.
   - Fence `childStatements()` with `{ productionId: next.id, writeId }` (`AND EXISTS (SELECT 1 FROM episodes WHERE id = ? AND source_production_id = ? AND write_id = ?)`) so a conflicted batch cannot mutate `episode_topics` or `episode_mentions`.
2. **Standalone `mutateEpisode()` (`apps/web/worker/episodes.ts`)**:
   - Receive `{ bucket?: R2Bucket; origin: string; mediaBase: string }` from `management.ts`.
   - Read existing `audio_size_bytes`, `audio_mime_type`, `audio_meta_url` via an internal-only row projection (`EPISODE_INTERNAL_COLS`) and strip those three fields before building the returned `Episode` object so neither `/admin/api/episodes`, `/api/agent/episodes`, nor `/api/episodes` ever leaks internal columns.
   - On `POST` / `PUT`:
     - If `input.audioUrl` is `null` → `(null, null, null)`.
     - Resolve `key = mediaObjectKey(origin, mediaBase, input.audioUrl)`.
     - If `key` is immutable and `PUT` kept `input.audioUrl === current.audioUrl` and `current.audioMetaUrl === current.audioUrl` and `current.audioSizeBytes != null` and `current.audioMimeType != null` → preserve existing triple without calling R2.
     - Else if `key` is immutable and `bucket` is present → perform one `bucket.head(key)`. If the object is missing (`null`), store `(null, null, null)`. If `bucket.head()` throws a transient R2 error, log structured error and store `(null, null, null)` (fail-soft to read-time fallback rather than breaking manuscript save). Otherwise run `normalizePersistedAudioMetadata(...)`.
     - Else (non-immutable key such as `uploads/*` or `reference/voices/*`, or external URL) → `(null, null, null)`.
   - Fence `childStatements()` on standalone `PUT` with `{ writeId }` (`AND EXISTS (SELECT 1 FROM episodes WHERE id = ? AND write_id = ?)`) so a `409` optimistic-lock failure leaves `episode_topics` and `episode_mentions` completely untouched.
   - Standalone `PATCH` (featured toggle) leaves `audio_size_bytes`, `audio_mime_type`, `audio_meta_url` unchanged.

#### Read Paths & Projection Isolation (P1-06, P2-01)

1. **`apps/web/worker/feed.ts`**:
   - Export `mediaObjectKey` and `isImmutableAudioKey` for reuse in `episodes.ts`.
   - `feedEpisodes()` selects `e.audio_size_bytes AS audioSizeBytes, e.audio_mime_type AS audioMimeType, e.audio_meta_url AS audioMetaUrl`.
   - `enclosureForEpisode(bucket, origin, mediaBase, episode, cache)`:
     1. Validate `episode.audioUrl` via `mediaObjectKey(origin, mediaBase, episode.audioUrl)` first (independent of `bucket`, preserving all origin/CDN allowlist, credential, and traversal checks).
     2. **Fast path** (zero R2 calls): when `isImmutableAudioKey(key) && episode.audioMetaUrl === episode.audioUrl && Number.isSafeInteger(episode.audioSizeBytes) && (episode.audioSizeBytes as number) > 0 && (episode.audioMimeType === 'audio/mpeg' || episode.audioMimeType === 'audio/wav')`:
        - If `episode.audioMimeType === 'audio/wav'`, return `null` (explicitly excludes WAV with zero R2 calls).
        - Otherwise return `{ url: absoluteMedia(origin, mediaBase, episode.audioUrl), length: episode.audioSizeBytes as number, type: 'audio/mpeg' }`.
     3. **Fallback path**: only here check `if (!bucket) return null;`, then run deduplicated `bucket.head(key)` and apply the existing strict `enclosureMimeType(url, head.httpMetadata?.contentType)` check (rejecting explicit non-`audio/mpeg` MIME types even for `.mp3` URLs; inferring `audio/mpeg` only when `contentType` is empty/absent and pathname ends with `.mp3`).
2. **`apps/web/worker/card.ts` & `apps/web/worker/episodes.ts`**:
   - Do NOT add internal audio columns to `EPISODE_PUBLIC_DETAIL_COLS` or `PublicEpisode`.
   - Add an internal helper `getPublishedEpisodeWithAudioMeta(db, slug, options)` in `episodes.ts` that fetches the published episode row plus `audio_size_bytes`, `audio_mime_type`, `audio_meta_url` in a single atomic D1 read and returns `{ episode: PublicEpisode, audioMeta }`.
   - `buildEpisodeCard()` calls `getPublishedEpisodeWithAudioMeta()` and passes `{ audioUrl: episode.audioUrl, ...audioMeta }` to `enclosureForEpisode()`, eliminating per-card R2 `HEAD` with zero risk of URL/size mismatch or public JSON field leakage.

---

### 3.2 `2A` / `2B` / `2C` — `PublicContent` Cache Reliability, Cross-Version Thumbnails, Tag-Scoped Purge & Recovery

#### Cache-Control Policies (`apps/web/src/shared/public-runtime.ts`)

Explicitly separate internal Workers Cache storage headers from outer client/proxy delivery headers:

```ts
/** Internal Workers Cache policy for nonce-placeholder HTML templates inside PublicContent. */
export const PUBLIC_HTML_CACHE_CONTROL = 'public, max-age=0, s-maxage=86400, stale-while-revalidate=86400';
/** Outer delivery policy for nonce-stamped HTML: blocks shared proxy caching while keeping browser bfcache. */
export const PUBLIC_HTML_DELIVERY_CACHE_CONTROL = 'private, no-cache';
/** Internal Workers Cache policy for canonical RSS feeds inside PublicContent. */
export const PUBLIC_FEED_CACHE_CONTROL = 'public, max-age=300, s-maxage=86400, stale-while-revalidate=86400';
/** Outer delivery policy for RSS feeds (and query-bypassed feeds): limits external shared proxies to 5 minutes. */
export const PUBLIC_FEED_DELIVERY_CACHE_CONTROL = 'public, max-age=300, s-maxage=300, stale-while-revalidate=600';
/** Independent short-lived policy for /llms.txt. */
export const PUBLIC_LLMS_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=3600';
/** Independent render-version query param for immutable thumbnails across Worker deployments. */
export const PUBLIC_THUMBNAIL_RENDER_PARAM = '_hisfm_t';
export const PUBLIC_THUMBNAIL_RENDER_REVISION = '1';
```

#### Cross-Version Thumbnail Reuse (`apps/web/cloudflare.config.ts`, `index.ts`, `public-cache.ts`)

Per `@cloudflare/config@1.3.1`, `crossVersionCache` is a top-level Worker `cache` option (named entrypoint `exports.worker({ cache })` accepts only `{ enabled }`). Configure:
- Top-level Worker: `cache: { enabled: false, crossVersionCache: !local }` (produces `cache: { enabled: false, cross_version_cache: true }` in production build output).
- Named entrypoint: `PublicContent: exports.worker({ cache: { enabled: !local } })`.
- Cache key scoping in `apps/web/worker/index.ts`:
  - HTML & RSS requests continue using `withPublicCacheRevision(url, __BUILD_REVISION__)` (`?_hisfm_r=<sha>`), so every deployment cleanly isolates HTML/RSS templates.
  - Thumbnail requests use `withThumbnailRenderRevision(url, PUBLIC_THUMBNAIL_RENDER_REVISION)` (`?_hisfm_t=1`) instead of `_hisfm_r`, so cached thumbnails survive deployments unless thumbnail geometry/quality/encoding deliberately changes (in which case bump `PUBLIC_THUMBNAIL_RENDER_REVISION`).
- `publicContentRequestUrl()` strips both `_hisfm_r` and `_hisfm_t`.
- Note: `docs/operations.md` is updated to document this split-revision cross-version cache model (replacing the older blanket prohibition on cross-version sharing). True cross-version thumbnail reuse requires two consecutive deployed Worker versions to verify empirically.

#### Inner & Outer `304` and Conditional Header Handling (`public-cache.ts`, `index.ts`, `feed-response.ts`)

1. **Inside `publicContentResponse(request, env)`** (`public-cache.ts`):
   - Enforce HTTP method on the original `request` first, then strip internal `_hisfm_r` / `_hisfm_t` query params BEFORE validating the canonical URL (because `cacheablePublicRequest()` rejects non-empty query strings on RSS feeds and thumbnails):
     ```ts
     if (!['GET', 'HEAD'].includes(request.method)) return json({ error: '页面不存在' }, 404);
     const url = publicContentRequestUrl(request);
     const canonicalRequest = new Request(url, { method: request.method });
     if (!cacheablePublicRequest(canonicalRequest) && !legacyEpisodePath.test(url.pathname))
       return json({ error: '页面不存在' }, 404);
     ```
     This keeps strict GET/HEAD method enforcement inside the named entrypoint, lets canonical `/feed.xml?_hisfm_r=<sha>`, `/feeds/<cat>.xml?_hisfm_r=<sha>`, and `/media/episode-thumbnails/...?_hisfm_t=1` pass validation cleanly, and constructs `canonicalRequest` with **zero conditional headers** so Cloudflare Workers Cache's revalidation `If-None-Match` never triggers a `304` loop inside `feedResponse()`. The outer gateway (`index.ts`) continues to reject unknown user query params on incoming client requests and runs `conditionalFeedResponse()` to serve `304 Not Modified` to podcast clients.
   - Preserve `Cache-Control` on `304`:
     ```ts
     if (response.status !== 200 && response.status !== 304) response.headers.set('Cache-Control', 'no-store');
     ```
   - Emit `Cache-Tag` on `200` responses:
     - HTML → `public-html`
     - Feeds → `public-feed`
     - Thumbnails → `public-thumb,${episodeThumbnailTag(decodedEpisodeId)}` (where `thumbnail[1]` is `decodeURIComponent`-decoded; invalid percent-encoding returns `400`).
2. **Outer Gateway (`apps/web/worker/index.ts`)**:
   - Strip `Cache-Tag` from all responses forwarded out of `PublicContent` (`response.headers.delete('Cache-Tag')`).
   - For feed responses (`feedRoute.test(path)`), set outer `Cache-Control: PUBLIC_FEED_DELIVERY_CACHE_CONTROL` before invoking `conditionalFeedResponse(request, response)`, so both `200` and `304` client responses carry `PUBLIC_FEED_DELIVERY_CACHE_CONTROL` and `ETag` (and direct non-cached feed requests also return `PUBLIC_FEED_DELIVERY_CACHE_CONTROL`).
   - Fix the final response wrapper in `index.ts:257-259`:
     ```ts
     if (publicPage) headers.set('Cache-Control', PUBLIC_HTML_DELIVERY_CACHE_CONTROL);
     else if (html || (response.status >= 300 && response.status < 400 && response.status !== 304))
       headers.set('Cache-Control', 'no-store');
     ```
     This stops the outer gateway from clobbering `304` responses (RSS, `art.jpg`, `share.jpg`, `/media/*`) with `no-store` while keeping `301`/`302`/`308` redirects and non-public/error HTML `no-store`.
   - Preserve all existing conditional (`If-None-Match`, `If-Modified-Since`) and range (`Range`, `If-Range`, `206`, `416`) handling on `art.jpg`, `share.jpg`, and `/media/*`.

#### Deterministic Thumbnail Tag & Narrow Invalidation Rules (`public-cache.ts`, `entry.ts`, `index.ts`)

1. **Single deterministic tag helper (`episodeThumbnailTag`)**:
   ```ts
   export function episodeThumbnailTag(episodeId: string): string {
     if (/^[A-Za-z0-9_-]{1,64}$/.test(episodeId)) return `ep-${episodeId}`;
     const hex = Array.from(new TextEncoder().encode(episodeId), (b) => b.toString(16).padStart(2, '0')).join('');
     return `ep-h-${hex.slice(0, 96)}`;
   }
   ```
   Used identically at both thumbnail response write time (with `decodeURIComponent(thumbnail[1])`) and mutation purge time.
2. **Targeted `publicCacheInvalidationPlan(request, response)`**:
   Returns `{ tags: string[]; productionId?: string } | null` (only when `response.ok && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)`):
   - `POST /admin/api/episodes` or `/api/agent/episodes` → `{ tags: ['public-html', 'public-feed'] }`
   - `PUT /admin/api/episodes/:id` or `DELETE /admin/api/episodes/:id` (and `/api/agent/...`) → `{ tags: ['public-html', 'public-feed', episodeThumbnailTag(decodeURIComponent(id))] }` (covers unpublishing `published -> draft`, future `publishedAt`, cover replacement, and deletion without affecting other episodes' thumbnails).
   - `PATCH /admin/api/episodes/:id` (featured toggle) → `{ tags: ['public-html', 'public-feed'] }`.
   - `POST /admin/api/productions/:id/publications` (and `/api/agent/...`) → `{ tags: ['public-html', 'public-feed'] }`.
   - `PATCH` or `DELETE /admin/api/productions/:id/publications/:platform` (and `/api/agent/...`) → `{ tags: ['public-html', 'public-feed'], productionId: decodeURIComponent(id) }`. When `productionId` is set, the gateway looks up the actual linked `episodes.id` via `SELECT id FROM episodes WHERE source_production_id = ?` (never assuming `episode.id === production.id`) and appends `episodeThumbnailTag(linkedId)` on `DELETE` (withdrawal) or when the snapshot cover/status changed.
   - `POST|PUT|DELETE /admin/api/categories(/:id)` (and `/api/agent/...`, strictly excluding `/categories/:id/prompt-slots*`) → `{ tags: ['public-html', 'public-feed'] }`.
   - `PUT /admin/api/seo` or `PUT /admin/api/appearance` (and `/api/agent/...`) → `{ tags: ['public-html', 'public-feed'] }`.
   - All other writes (`/productions`, `/productions/:id`, `/productions/:id/actions`, `/productions/:id/assets/*`, `*/prompt-slots*`, `/storage*`, `/bumpers*`, `/agent-tokens*`) → `null` (**zero purge**).
3. **Bounded Retry, Generation-Fenced Pending Queue, Fail-Soft Post-Commit Boundary & Strictly-Scoped Recovery Endpoint (P1-01, P1-02, P1-03)**:
   - `PublicContent.invalidate(tags)` (`entry.ts`): if `tags.length === 0`, return immediately without calling `this.ctx.cache.purge()`. Otherwise purge in bounded batches (`MAX_PURGE_BATCH_TAGS = 20`) with bounded exponential backoff retries per batch (up to 3 total attempts: immediate, `+150 ms`, `+450 ms`).
   - **Generation-fenced D1 pending queue (`public_cache_pending_purges`) with bounded per-write budget (P1-01, P1-08)**:
     - Each row stores `(tag TEXT PRIMARY KEY, generation TEXT NOT NULL, failed_at TEXT NOT NULL)` where `generation` is a fresh `crypto.randomUUID()` per failure write.
     - `purgePublicCache(env, ctx, newTags, options?)`:
       1. **Priority for current write's tags**: always purge `newTags` first (at most 1 batch of `<= 20` tags) so unrelated historical backlog can never delay or time out the current mutation. Record `currentOk` based on whether `newTags` succeeded; any failed `newTags` are upserted into `public_cache_pending_purges` with a fresh UUID `generation`.
       2. **Bounded backlog drain**: after `newTags` succeeds (or when running in `scope: 'pending'` / Cron mode), fetch at most `backlogLimit` rows (`LIMIT 20` during ordinary content mutations — 1 extra batch max — or `LIMIT 100` / 5 batches in `POST /cache/purge` and daily Cron) from `public_cache_pending_purges ORDER BY failed_at ASC`, excluding tags already purged in step 1.
       3. For each succeeded backlog batch: acknowledge rows with generation-fenced delete `DELETE FROM public_cache_pending_purges WHERE tag = ? AND generation = ?` (so a concurrent newer failure replacing `generation` is never erased). For any failed backlog batch: upsert with a fresh UUID `generation`.
       4. Query remaining total count (`SELECT COUNT(*) FROM public_cache_pending_purges`) and return `{ ok: currentOk, purgedCount, remainingCount }`. Ordinary content writes set `X-Public-Cache: invalidation-failed` whenever `!result.ok` OR when an exception is thrown.
   - **Fail-soft post-commit boundary in `index.ts` (P1-03)**:
     - Wrap ALL post-commit cache invalidation helpers — linked `episodes.id` lookup, pending queue read/write, and `PublicContent.invalidate()` — inside one outer `try/catch` after the content mutation has already committed.
     - Whenever `purgePublicCache()` returns `ok: false` OR any post-commit helper throws (including linked-ID lookup or D1 pending queue read/upsert failure), log structured `public_cache_purge_failed` and set `X-Public-Cache: invalidation-failed` on the committed success response — never converting an already-committed D1 write into a `500`.
   - **Strictly-scoped recovery endpoint**: `POST /admin/api/cache/purge` and `POST /api/agent/cache/purge`:
     - Auth: same-origin human session on `/admin/api/cache/purge`; single explicit scope `x-required-scopes: ['publications:write']` on `/api/agent/cache/purge` (matching existing flat array OpenAPI contract).
     - Strict Zod request body (optional JSON, defaults to `{ scope: 'pending' }`):
       ```ts
       z.strictObject({
         scope: z.enum(['pending', 'public']).default('pending'),
         episodeIds: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
       })
       ```
       Rejects arbitrary client tag strings (`400`), rejects `episodeIds` when `scope === 'pending'` (`400`), and generates all thumbnail tags server-side via `episodeThumbnailTag(id)` so client input can never poison the pending queue.
     - Behavior: `scope === 'pending'` replays up to 5 batches (`100` tags) of D1 pending rows (empty queue returns `200 { ok: true, purgedCount: 0, remainingCount: 0 }` with zero `ctx.cache.purge()` call); `scope === 'public'` unconditionally purges `['public-html', 'public-feed', ...episodeIds.map(episodeThumbnailTag)]` first and drains up to 5 batches of pending rows (guaranteeing actual HTML/RSS purge even if an earlier D1 queue write failed!).
     - Minimal response payload: returns aggregate counts only (`{ ok: true, purgedCount, remainingCount }` on `200` when requested purge succeeded, or `{ error, purgedCount, remainingCount }` on `503` when requested purge failed), never leaking other episodes' internal IDs to bearers without `episodes:read`.
   - **Scheduled Cron sweep**: `scheduled()` in `index.ts` replays `public_cache_pending_purges` in bounded pages (up to 5 batches per run, generation-fenced) before running `runStorageGc(env)`.
   - **Concurrency & sensitivity note**: A stale in-flight public read could theoretically populate cache right after a purge; for sensitive withdrawals/deletions, `X-Public-Cache: invalidation-failed` surfaces immediately to operators/Orca scripts and `POST /cache/purge` provides deterministic on-demand recovery.

---

### 3.3 `2D-1` — Narrow & Best-Effort Cover Pregeneration

Update `apps/web/worker/management.ts`, `apps/web/worker/episode-art-pregenerate.ts`, and `apps/web/worker/episode-art.ts`:

- **Exact change-driven triggers** (instead of path-only matching):
  1. `POST/PUT /episodes(/:id)`: extract the resulting episode from the response; trigger `pregenerateEpisodeArt` ONLY when `episode.status === 'published' && episode.publishedAt && Date.parse(episode.publishedAt) <= Date.now()`, targeting that single `episode.id` (`[theme, null]`).
  2. `PATCH /episodes/:id` (`featured` toggle): **never** triggers artwork pregeneration.
  3. `POST/PATCH /productions/:id/publications*`: trigger ONLY for the linked published, non-future episode (`WHERE source_production_id = ? AND status = 'published' AND published_at <= ?`), `[theme, null]`.
  4. `PUT /categories/:id`: compare previous `category.name` vs updated `category.name`; trigger ONLY when `name` actually changed (skipping icon/color/SEO-only edits), using the updated canonical `category.id` and filtering published, non-future episodes (`[theme, null]`).
  5. `PUT /appearance`: compare previous `theme` vs updated `theme`; trigger ONLY when `theme` actually changed, targeting published, non-future episodes (`[theme]`).
  6. Draft production routes (`/productions`, `/productions/:id`, `/productions/:id/actions`, `/productions/:id/assets/cover`, `/productions/:id/assets/audio*`): **never** trigger pregeneration.
- `artRecords(db, filter)`: add `publishedOnly?: boolean` (`AND e.status = 'published' AND e.published_at <= ?`). Keep `currentArtPrefixes(db)` scanning all `episodes` and `productions` so Storage GC continues protecting any existing rendered art until superseded.
- **Best-effort contract**: Batch theme-switch or category-rename pregeneration in `ctx.waitUntil()` is explicitly documented as best-effort; any episode not warmed before the `waitUntil` deadline renders lazily on first request via `ensureEpisodeArt()` + `renderTail`.

---

### 3.4 `3A` — Narrow Responsive Thumbnail Widths (`[240, 480, 960]`)

- **`apps/web/src/shared/episode-art.ts`**:
  - `export const episodeThumbnailWidths = [240, 480, 960] as const;`
  - `episodeThumbnailProps`: change fallback `src` from `${path}/320.webp` to `${path}/480.webp`.
- **`apps/web/worker/episode-thumbnails.ts`**:
  - Decode `episodeId` with `decodeURIComponent` (returning `400` on invalid encoding) and enforce `episodeThumbnailWidths` allowlist (removed widths `160`, `320`, `640` return `400`).
- **`apps/web/worker/card.ts`**:
  - Automatically emits the 3-tier `cover.sizes` array `[240, 480, 960]`.
- **Tests to update explicitly** (P2-06):
  - `apps/web/tests/worker/cover-raster.test.ts` (update default width `'320'` and all hardcoded `160`/`320`/`640` assertions to `240`/`480`/`960`; add explicit `400` assertions for `160`, `320`, `640`; preserve external cover, placeholder, 302 fallback, and all 8 theme aspect-ratio tests).
  - `apps/web/tests/worker/card.test.ts` (assert exact widths `[240, 480, 960]` on `cover.sizes`).
  - `apps/web/tests/shared/public-helpers.test.ts` (assert `src` ends with `/480.webp` and `srcSet` equals exact `240w, 480w, 960w`).
  - `apps/web/tests/worker/public-cache.test.ts` and `apps/web/tests/worker/worker.test.ts`.

---

### 3.5 `4B` — Worker Observability Log Sampling

- **`apps/web/cloudflare.config.ts`**:
  ```ts
  observability: local
    ? { enabled: false }
    : {
        enabled: true,
        headSamplingRate: 0.1,
        logs: { enabled: true, headSamplingRate: 0.1, invocationLogs: true, persist: true },
      },
  ```
- Verified compatible with pinned `cf@1.4.0` / `@cloudflare/config@1.3.1` (converts to `head_sampling_rate: 0.1`, `logs: { enabled: true, head_sampling_rate: 0.1, invocation_logs: true, persist: true }`). Update `apps/web/tests/tooling.test.ts` to assert both `local` and `production` observability and `cache.crossVersionCache` settings.

---

### 3.6 `4C` — Cover Font Budget Verification & Unified Render Concurrency Lock

- **Unified isolate render lock (P2-05)**:
  - Currently `cover.ts` (`composing`) and `episode-art.ts` (`renderTail`) guard their own entrypoints separately, allowing admin PNG export and public JPEG rendering to buffer source images + font shards concurrently before reaching `cover-raster.ts`'s `rendering` flag.
  - Export a shared isolate-level render gate/slot in `apps/web/worker/cover-raster.ts` (e.g., `acquireCoverRenderSlot()` / `withCoverRenderLock()`) acquired **before** loading cover source bytes and font shards in both `cover.ts` and `episode-art.ts` (`renderEpisodeArt`), preventing concurrent memory spikes while preserving retryable `503` with `Retry-After: 1`.
- **Empirical cold-`workerd` memory measurement before finalizing cap (P2-05)**:
  - Before finalizing `maxFontBytes` in `apps/web/worker/cover-fonts.ts`, run a cold-`workerd` (Miniflare) measurement harness covering:
    1. Realistic 23-shard Noto Serif SC titles (~`2.2 MiB`, matching `#15` and `#19`) under `stillwood`, `soft-landing`, and `alpine-bloom`.
    2. Near-`4 MiB` (~`3.8–4.0 MiB`) font sets + high-entropy PNG/JPEG/WebP inputs at `1400`, `1600`, `3000`, and admin `1600` PNG export.
    3. Record measured WASM linear memory high-water mark (distinguishing WASM linear memory from total isolate memory, per `Retrospective.md`).
  - Target cap: **`4 * 1024 * 1024` (`4 MiB`)** if cold `workerd` linear memory stays comfortably below safe bounds; if `4 MiB` approaches risky memory pressure, tighten to `3 * 1024 * 1024` (`3 MiB`, still 37% above the `2.19 MiB` worst-case across all 100 episodes × 8 themes).
  - Test suite (`cover-raster.test.ts`): include exact regression test for the 23-shard `~2.2 MiB` Noto Serif SC title, boundary tests at/near cap and over cap (`allShards` `4.94 MiB` > `4 MiB`), and concurrent admin-PNG vs public-JPEG lock contention (`503`).

---

### 3.7 Runtime Contracts, Docs & `system2/his.fm` (Orca) Skill Synchronization

#### `his.fm` Repository Contracts & Docs (P2-08)

All runtime-coupled contracts and reference docs are updated together and verified by `agent-contract.test.ts`:
- `apps/web/worker/agent-contract.ts`: update `PUT /productions/{id}/assets/cover` summary (clean cover storage; pregeneration runs on publication), add `POST /cache/purge` recovery endpoint contract (`x-required-scopes: ['publications:write']`).
- `docs/api-onboarding.md` (bundled via `?raw` into `/api/agent/instructions` and parsed by `agent-contract.test.ts`): update artwork pregeneration timing (publication-time warming + best-effort batch warming), diagnostic header line (preserving exact shared wording tested across `docs/api-onboarding.md`, `README.md`, `docs/agent-api.md`, `agent-contract.ts`), updated font cap (`4 MiB` or verified cap), and `/api/agent/cache/purge`.
- `docs/agent-api.md`, `docs/appearance.md`, `docs/card-api.md` (`audio.bytes` from persisted D1 metadata with R2 `HEAD` fallback; `cover.sizes` 3 widths `[240, 480, 960]`), `docs/architecture.md`, `docs/seo.md`, `docs/operations.md` (cross-version thumbnail cache, tag purge, recovery endpoint), `docs/ci-cd.md` (align with Bun 1.5 + `pipeline.yml` on `main`), `README.md`, `docs/README.en.md`.
- Bump root `package.json` patch version `2.11.45` → `2.11.46` and add `2.11.46` entry to `CHANGELOG.md`.

#### `system` Repository (`system2/his.fm/` — Orca Bot Skills, P1-07 / P2-07 / P3-01 / P3-02)

All `SKILL.md` edits follow `system2/orca/skill-best-practices.md` (positive imperative instructions in body; hard rules strictly inside `## 红线`; manual Pink Elephant review in addition to `check_skill.py --run-tests`):

1. **`system2/his.fm/_shared/hisfm_api.py`** & `_shared/tests/test_shared.py`:
   - `HisfmClient`: reset `self.last_headers: dict[str, str]` (lowercased keys) at the start of every `request()` call and populate it from the HTTP response headers (including error responses) so callers can inspect `X-Public-Cache` case-insensitively without stale headers from prior requests; add `unwrap_production(payload)` extracting `payload["production"]` when wrapped (handling real Worker `{production: {...}}` JSON).
   - `validate_publication()`: strictly validate `publishedAt` is valid ISO 8601 with timezone offset or `Z`, and is not in the future (`<= now`).
2. **`system2/his.fm/skills/hisfm-publish/scripts/verify_public.py`** (new standalone anonymous read-only verifier shared by `publish_state_machine.py` and `workflow.py`, injectable HTTP client for isolated tests):
   - Uses an anonymous HTTP fetcher (zero `Authorization` header).
   - Strictly validates:
     1. Public episode page `https://his.fm/episodes/{category}/{slug}` returns `200 text/html` and contains expected `og:image` (`/episodes/{id}/share.jpg` or explicit `pageSeo.ogImageUrl`).
     2. Public API `https://his.fm/api/episodes/{category}/{slug}` returns `200` JSON with `episode.id`, matching `category`, `slug`, `audioUrl`, `coverUrl` (missing `episode.id` fails verification).
     3. Square artwork `https://his.fm/episodes/{id}/art.jpg` follows same-origin `302` version redirect to `200 image/jpeg` with valid JPEG SOI header (`\xff\xd8`).
     4. Main `/feed.xml` and category `/feeds/{category}.xml` return `200` valid XML; when the episode is feed-eligible (indexable MP3 on site/CDN), verify the `<item>` contains the episode link, `<enclosure>` URL matching `audioUrl`, positive integer `length`, and `type="audio/mpeg"` (respecting existing exclusion for WAV, `noindex`, and audio-less episodes).
     5. CDN cover URL returns `200 image/*`; CDN audio URL verified via `HEAD` or bounded `Range: bytes=0-15` returning `200`/`206` with matching `audio/*` `Content-Type`.
   - Exits `0` on full pass, `4` on verification gate failure, `2` on transient network/5xx error, `3` on invalid CLI arguments.
3. **`system2/his.fm/skills/hisfm-publish/scripts/publish_state_machine.py`**, **`scripts/publish_inspect.py`**, **`tests/test_publish.py`**, **`SKILL.md`**:
   - **State namespace, atomic persistence, scope preflight & `--production-id` order (Round 3 P1-02, P1-06, P1-07)**:
     - Scope state files under `<state_root>/hisfm-publish/<category>/<slug>/state.json` (eliminating collision with `hisfm-episode-delivery` under shared `HISFM_STATE_ROOT` and preventing cross-category slug collisions).
     - `save_state()` writes to a sibling temporary file, fsyncs, and atomically replaces via `os.replace()`.
     - Reset state on non-`--resume` BEFORE applying `--production-id` so `--production-id` is never overwritten.
     - Preflight scope check: before mutating, call `GET /api/agent/me` and verify the actor carries required scopes (`productions:read`, `productions:write`, `productions:submit`, `productions:approve`, `storage:write`, `publications:read`, `publications:write`); missing scopes fail immediately with exit `3` (preventing blind `409` retries when `publications:read` is absent and `projectProduction` hides `publications`).
   - **Real 7-piece input mapping, `sources.json` conversion, create reconciliation & Worker stage progression (Round 3 P1-01, P1-02, P1-03, P1-07)**:
     - Accept delivery inputs matching `hisfm-episode-production`: `--title` (explicit display title, falling back to `input/brief.md` heading / `fields["title"]` / `<slug>.seo-title.txt`), `--fields-file` (`<slug>.structured.json`), optional `--transcript-file` (`<slug>.md`), `--summary-file` (`<slug>.summary.md`), `--mentions-file` (`<slug>.mentions.json`), `--sources-file` (`<slug>.sources.json`), `--brief-file` (`input/brief.md` or explicit `--intent`), `--seo-title-file` (`<slug>.seo-title.txt`), `--cover-file`, `--audio-file`.
     - Convert upstream `sources.json` entries (`[{"title": "...", "url": "https://..."}]`) into strict Worker `sourceSchema` objects (`[{"id": "s1", "type": "url", "title": "...", "content": "https://..."}]`), validating HTTPS URLs, field lengths, and `<= 20` limit before `POST /productions`.
     - Unwrap `{production: {...}}` consistently for `id`, `version`, `stage`, `approvals`, `publications`.
     - Drive the real Worker workflow respecting `briefCreateSchema`, `agentEditableFields`, `applyAction`, and `requireApprovedScript`:
       1. `create` (`draft`): persist `pending_create` intent (`category`, `slug`, `title`, `episodeNumber`, `intent_sha256`) atomically BEFORE calling `POST /productions`. On `--resume` with `pending_create` and no `production_id`, query `GET /productions` and reconcile by `(category, slug, title)`: uniquely adopt 1 exact match, or stop with exit `3` asking for explicit `--production-id` if ambiguous (preventing duplicate productions and burned episode numbers on response timeout).
       2. `approve-brief`: check live `stage` and `GET /productions/{id}/capabilities` `availableActions`; execute `submit_brief` then `approve_brief` only when in `availableActions` (never swallowing real errors by substring-matching `"action"`).
       3. `script` (`scripting`): `PUT /productions/{id}` with `version` and `transcript` (from `<slug>.md` or fields), then execute `submit_script` and `approve_script` based on `availableActions`.
       4. `fields` (`production`): `PUT /productions/{id}` with `version` and `production`-stage fields (`summary`, `lead`, `topics`, `body`, `researchNote`, `credits`, `mentions`, `seo`, `tags`) filtered against `capabilities.editableFields`.
       5. `cover` (`production`): `PUT /productions/{id}/assets/cover?version=N`.
       6. `audio` (`production`, after approved script): `PUT /productions/{id}/assets/audio?version=N`.
       7. `approve-final`: execute `submit_final` then `approve_final` based on `availableActions`.
       8. `publish-site` (`ready`): persist publication intent (`production_id`, `target_version`, `platform: "site"`, `publishedAt`) before mutating. Reconcile against live `production.publications`: if an existing `site` record already matches the current submission (`version >= target_version` or matching `publishedAt` after ambiguous timeout), adopt it as committed with conservative `needs_cache_recovery = True`; if an older `site` record exists from an earlier published revision, refresh via `PATCH /productions/{id}/publications/site` preserving the original `publishedAt`; otherwise `POST /productions/{id}/publications`. Immediately persist committed `publish-site` state (`needs_cache_recovery: True` if `last_headers.get("x-public-cache") == "invalidation-failed"` or readback-reconciled).
       9. `recover-public-cache` (independent stage, Round 3 P1-01): if `needs_cache_recovery` is true, call `POST /cache/purge` with **`{"scope": "public"}`** (forcing real HTML + RSS tag purge even if an earlier D1 pending queue write failed!); on failure exit cleanly without un-marking `publish-site`, so `--resume` retries ONLY `recover-public-cache` and never replays `POST /publications`.
       10. `verify-public` (independent stage): invokes `verify_public.py` logic; records `verify-public` completion ONLY when `problems` is empty; on failure saves `last_error` without marking stage completed and exits with code **`4`** (`EXIT_GATE`), so `--resume` re-runs `verify-public` without replaying `publish-site`.
   - Update `publish_inspect.py` to accept optional `--category`, locate `<state_root>/hisfm-publish/<category>/<slug>/state.json` (with fallback search when only `--slug` is passed), unwrap `{production: {...}}`, read `audio.durationSeconds`, and read `availableActions`/`blockedActions` from real `/capabilities` JSON.
   - Update `hisfm-publish/SKILL.md`: fix CLI example flag `--publish-date` → `--published-at`, document the real stage sequence and verification criteria positively (Pink Elephant compliant).
   - Expand `tests/test_publish.py` with real `{production: {...}}` / `{episode: {...}}` shapes and finite-scope agent tests covering: real 7-piece fixture (`sources.json` conversion passes `briefCreateSchema`); missing `publications:read` preflight rejection; create response timeout → `--resume` reconciles single production; older existing `site` record → `PATCH` refresh; `invalidation-failed` and readback-reconciled → `POST /cache/purge {scope:"public"}` recovery; `422` art failure → exit `4` → `--resume` re-verifies without re-publishing; stale 200 RSS; wrong MIME; missing `episode.id`; transient 503/timeout; WAV/noindex; `--production-id` preserved on non-resume; `--dry-run` zero writes.
4. **`system2/his.fm/workflows/hisfm-episode-delivery/scripts/workflow.py`**, `system2/his.fm/skills/hisfm-episode-assembly/scripts/reference_leak_gate.py`, `system2/his.fm/_shared/archive.py`, `system2/his.fm/skills/hisfm-episode-archive/scripts/{archive_drive.py,verify_archive.py,cleanup_local.py}`, tests & `SKILL.md` (Round 3 P1-04, P1-05, P1-06):
   - **Fix exit-code contract inversion & fail-closed reference-leak gate (Round 3 P1-04)**:
     - All child scripts exit `0` on pass, `4` on gate failure, `2` on retryable transient error, `3` on input/business error.
     - Update `Runner.run()` to expect `returncode == 0`; map child exit code `4` → `StageGateError` (`EXIT_GATE`), `2` → `StageError(..., EXIT_RETRY)`, other non-zero → `StageError(..., EXIT_STOP)`.
     - Harden `reference_leak_gate.py` `evaluate()` so `verify.json` MUST contain explicit boolean `passed is True`, non-`True` `skipped`, and a list `reference_leaks` (rejecting `{"passed": null, "skipped": true}`, `{}`, or missing fields with exit `4`).
     - In `workflow.py` `stage_gate_body()`: accept optional `--verify-json` and `--transcript` (falling back to `logs/verify.json` and `output/audio/verify.json`); if neither a valid `verify.json` nor a transcript exists, fail closed with `StageError(..., EXIT_STOP)` so no episode bypasses reference-leak checking.
   - **Fix `--resume`, state isolation, workspace-consistent cleanup, Drive archive collision guard & `--dry-run` (Round 3 P1-05, P1-06)**:
     - Scope workflow state under `<state_root>/hisfm-episode-delivery/<category>/<slug>/state.json` (completely isolated from `hisfm-publish`'s state namespace).
     - `stage_publish()` passes explicit `--title` (from `--title` / `input/brief.md` / `<slug>.seo-title.txt`) and all available 7-piece episode files (`<slug>.structured.json`, `<slug>.md`, `<slug>.summary.md`, `<slug>.mentions.json`, `<slug>.sources.json`, `input/brief.md`, `<slug>.seo-title.txt`, `cover-1400.png`, `final.mp3`), forwards `--stop-after recover-public-cache`, forwards `--resume` when workflow runs with `--resume`, and forwards explicit `--state-root`.
     - `stage_verify_public()` runs `publish_inspect.py` (passing `--category`, `--slug`, `--state-root`) AND `verify_public.py` (propagating exit `4` as `StageGateError`).
     - **Workspace-consistent cleanup (Round 3 P1-05)**: `stage_cleanup()` passes the resolved absolute `--episode-dir` (and `--root` if set) to `cleanup_local.py`, and writes `cleanup-report.json` inside the independent workflow state directory (never back inside the deleted `episode_dir/logs/`). `cleanup_local.py` verifies `archive-receipt.json` matches the target `category`, `slug`, and source `episode_dir` before removing files, preventing cross-workspace deletion.
     - **Drive archive identity guard (Round 3 P1-06)**: `_shared/archive.py` / `archive_drive.py` writes an archive identity marker (`category`, `slug`, `production_id` in archive metadata / `README.md`) and checks any existing Drive archive folder before copying; if an existing folder belongs to a different `category` (or conflicting `production_id`), abort immediately with non-zero exit so existing WAV masters for another category with the same slug are never overwritten. `verify_archive.py` and `cleanup_local.py` verify the same category/slug identity.
     - Top-level `--dry-run` mode: never resets or writes workflow/publish state files and never invokes `assemble`, `archive`, `cleanup`, or remote writes — instead inspects local files and prints a complete read-only stage plan JSON.
   - Add real `Runner` + mocked `subprocess.run` tests in `tests/test_workflow.py` and archive/cleanup/reference-gate tests covering: gate pass (`0`), gate fail (`4` stops downstream stages), `skipped:true`/`{}`/missing verify.json fail closed, `verify-public` `422` → `--resume` re-verifies with zero duplicate create/publish POSTs, state namespace isolation under shared `HISFM_STATE_ROOT`, two workspaces with same `category/slug` (cleanup never deletes the other workspace), two categories with same `slug` on Drive (archive refuses to overwrite existing master), and `--dry-run` with zero state/archive/cleanup writes.
   - Align `SKILL.md` §1 `verify-public` pass criteria positively.
5. **`system2/his.fm/skills/hisfm-site-api/SKILL.md`**:
   - §4.1: positively describe clean cover upload (`PUT /productions/{id}/assets/cover?version=N`) and publication-time artwork pregeneration (`POST /productions/{id}/publications` or `PATCH /productions/{id}/publications/site`).
   - §5: positively describe `publishedAt` (actual current or past ISO 8601 timestamp with offset/UTC), immediate HTML/RSS cache refresh on publication, and `POST /cache/purge` recovery when `X-Public-Cache: invalidation-failed` appears.
   - §7.3: verify episode page, `/episodes/{id}/art.jpg`, `/feed.xml`, category feed, and og:image.
6. **`system2/his.fm/skills/hisfm-episode-cover/SKILL.md`** and `references/{cover-guide.md,look-outside-prompt-template.md,conversations-prompt-template.md}`:
   - Separate two distinct specs cleanly: responsive delivery candidate widths (`[240, 480, 960]` WebP) vs. visual small-card legibility target (`160px` preview check for compact `76–130px` CSS slots).
7. **`system2/his.fm/skills.md`**: update remarks for modified skills. Commit only explicitly staged `system2/his.fm/` files in the `system` repo (do not touch unrelated dirty files; pushing `system` requires separate owner confirmation).

---

## 4. Functional Impact, Trade-offs & Risk Matrix

| Area | Impact / Trade-off | Mitigation |
| --- | --- | --- |
| **RSS & Card audio metadata (`1A`)** | `/feed.xml` and `/api/card` trust D1 `(audio_size_bytes, audio_mime_type, audio_meta_url)` for immutable keys instead of calling `R2.head()` per request. | `audio_meta_url === audio_url` prevents stale reads across deploy/rollback; mutable/staging keys (`uploads/*`, `reference/voices/*`) bypass persistence and verify live; explicit WAV/non-MP3 MIME rules preserved; Storage GC protects referenced audio. |
| **No scheduled future publishing (`2C`)** | With 24h internal `s-maxage=86400`, a future-dated `published_at` on a standalone episode would not surface automatically at timestamp rollover without a write purge. | Owner confirmed no future scheduled publishing is used; `publishProduction()` and Orca `validate_publication()` enforce `publishedAt <= now`. |
| **Outer delivery policies (`2C`)** | Outer nonce-bearing HTML uses `private, no-cache`; outer RSS uses `public, max-age=300, s-maxage=300, stale-while-revalidate=600`; `/llms.txt` uses `public, max-age=300, stale-while-revalidate=3600`. | Shared intermediaries never cache single-use CSP nonces or stale 24h RSS; browser bfcache stays enabled; `304` responses preserve `Cache-Control` and `ETag`. |
| **24h TTL + purge failure (`2B`)** | If Cloudflare Cache purge fails on a publication or withdrawal, stale pages/RSS could otherwise persist up to 24h. | 3-attempt exponential retry inside `PublicContent.invalidate()`, persistent D1 `public_cache_pending_purges` queue replayed on next write + daily Cron, explicit `POST /cache/purge` recovery endpoint, and Orca `X-Public-Cache: invalidation-failed` detection & recovery. |
| **Removed widths `160/320/640` (`3A`)** | Direct requests to old `/160.webp`, `/320.webp`, `/640.webp` return `400`. Cached `/api/card` (`max-age=300, swr=3600`) or already-open browser tabs may hit `400` briefly during rollout. | Deploy updates `_hisfm_r` so fresh HTML immediately serves `[240, 480, 960]` (`src` `480.webp`); `FramedCover` handles thumbnail load failures gracefully; aligns with zero-backward-compat repo policy. |
| **Cross-version thumbnail cache (`3A`)** | Top-level `crossVersionCache: true` shares `PublicContent` cache namespace across Worker versions. | HTML and RSS remain strictly isolated by `_hisfm_r=<__BUILD_REVISION__>`; thumbnails are isolated by independent `_hisfm_t` render revision plus URL-embedded `{episodeId}/{version}/{theme}/{width}` and targeted `episodeThumbnailTag` purge on delete/withdraw/edit. |
| **Deferred cover pregeneration (`2D-1`)** | Draft productions no longer pre-warm `rendered/art` or `rendered/share`. Bulk theme switches are best-effort within `waitUntil`. | Admin cover export uses `/admin/api/productions/:id/cover.png` directly; admin social preview blocks unpublished `art.jpg`/`share.jpg`; publication immediately warms both variants; un-warmed items fall back cleanly to lazy `ensureEpisodeArt()`. |
| **10% log sampling (`4B`)** | `headSamplingRate: 0.1` reduces persisted invocation log volume by ~90% (linear estimate at constant request rate), meaning rare one-off `console.error` events have a 10% capture probability in Workers Logs. | `ci-verify-live.mjs` verifies `/api/live` on every deploy, and Orca `verify_public.py` actively checks episode page, public API, `art.jpg`, `/feed.xml`, category feed, and CDN on every episode release. |
| **Cover font cap (`4C`)** | Raising `maxFontBytes` above `2 MiB` increases worst-case font memory inside Takumi WASM (historical `Retrospective.md` peaks were `132.375 MiB` / `214 MiB` for oversized raster/3000px cases). | **Pending cold-`workerd` measurement** during implementation: acquire unified render lock before reading source/fonts, measure WASM linear memory at `2.2 MiB` and `4 MiB`, and adopt `4 MiB` only if verified safe (else `3 MiB`). |

---

## 5. Verification & Rollout Acceptance Matrix

### 5.1 Automated Local Verification (`his.fm`)

1. **Lint, format & typecheck**: `bun run check` (`bun fmt --check`, `bun lint --max-warnings=0`, `bun run cf:typegen` + `bun check`), `bun run check:cover-frames`.
2. **Unit & Worker test suites**:
   - `bun run test:coverage` (L1: `@his-fm/web` and `@his-fm/contracts` each >= 90% lines/functions).
   - `bun run test:worker` (L2: Miniflare/`workerd` >= 90% lines/functions). Because L2 coverage excludes `feed.ts`, `index.ts`, `public-html.ts`, and `agent-contract.ts`, add explicit behavioral tests covering all modified paths in those files:
     - **M1 (Migration 0030 → 0031)**: apply migrations `0001..0030` with realistic production-linked, mismatched-URL, malformed-JSON-size, WAV, and standalone rows; run `0031`; verify exact backfilled triples and `public_cache_pending_purges` table.
     - **M2 (Zero-`HEAD` RSS & Card)**: run `buildRssFeed`, `buildCategoryRssFeed`, and `buildEpisodeCard` with an R2 mock that throws on unexpected `head()` calls; verify fast-path MP3 inclusion, fast-path WAV exclusion, `audio_meta_url` mismatch fallback, mutable/staging key fallback, and zero internal field leakage in `/api/episodes`, `/api/episodes/:cat/:slug`, SSR `#public-data`, and `/admin/api/episodes`.
     - **M3 (Optimistic-lock 409 atomicity)**: verify conflicted standalone `PUT` and concurrent `publishProduction` leave `episode_topics`, `episode_mentions`, and audio metadata untouched.
     - **M4 (Gateway Cache, `304`, Nonces, Tags & Recovery)**: verify `worker.fetch()` end-to-end with a mock `PublicContent.fetch()` that delegates its received `Request` directly into real `publicContentResponse()` (proving `_hisfm_r`/`_hisfm_t` stripping works for `/`, `/feed.xml`, `/feeds/<cat>.xml`, and `/media/episode-thumbnails/...` with zero 404 regression); verify HTML consecutive HIT nonces + `private, no-cache`, RSS `200`/`304`/`HEAD` headers (`PUBLIC_FEED_DELIVERY_CACHE_CONTROL`, `ETag`, empty body, `Cache-Tag` stripped), `art.jpg`/`share.jpg`/`/media/*` `304`/`If-Range`/`206`/`416` (no `no-store` clobber, partial responses skip full-object cache), draft writes trigger 0 purges, publication/edit/delete/withdraw emit exact expected tags (using actual linked `episode.id`), generation-fenced concurrent pending purge confirmation (older success never deletes newer failure), fail-soft post-commit D1 failure preserving committed `200` + `invalidation-failed`, strict `POST /cache/purge` validation (`400`/`401`/`403`/empty queue/batched partial failure/no episode ID leak), and Cron replay.
     - **M5 (`2D-1` & `3A` & `4C`)**: assert exact pregeneration R2/Images call counts across draft/featured/category-SEO/same-theme (0 calls) vs publication/category-rename/theme-change; exact `[240, 480, 960]` widths + `400` on `160/320/640`; cold-`workerd` WASM memory check for 23-shard `~2.2 MiB` and `4 MiB` font sets + unified lock contention `503`.
     - **M6 (Contract parity)**: `agent-contract.test.ts` verifying `/api/agent`, OpenAPI (`/cache/purge`, cover summary), `/api/agent/instructions`, `/llms.txt`, and `/api/card`.
3. **Build & E2E Smoke**:
   - `bun run build`
   - `bun run --cwd apps/web cf deploy --prebuilt --dry-run --mode production` (inspect generated `.cloudflare/output/v1` for `cross_version_cache: true` and `observability.logs.head_sampling_rate: 0.1`).
   - `CI=true bun run test:e2e` (Chromium smoke against built bundle with isolated D1 seed).

### 5.2 Automated Local Verification (`system2/his.fm`)

- `python3.11 -m unittest discover -s system2/his.fm/_shared/tests -p 'test_*.py' -v`
- `python3.11 -m unittest discover -s system2/his.fm/skills/hisfm-publish/tests -p 'test_*.py' -v`
- `python3.11 -m unittest discover -s system2/his.fm/skills/hisfm-site-api/tests -p 'test_*.py' -v`
- `python3.11 -m unittest discover -s system2/his.fm/workflows/hisfm-episode-delivery/tests -p 'test_*.py' -v`
- `uv run --python 3.11 --with pillow python3 -m unittest discover -s system2/his.fm/skills/hisfm-episode-cover/tests -p 'test_*.py' -v`
- `python3 system2/orca/skills/orca-skill-review/scripts/check_skill.py <dir> --run-tests` on `hisfm-site-api`, `hisfm-publish`, `hisfm-episode-delivery`, and `hisfm-episode-cover` (all `ok: true`, zero warnings, manual Pink Elephant review).

### 5.3 Deployment & Read-Only Production Acceptance

1. **Repository & push boundaries**:
   - `his.fm`: atomic Conventional Commits on `main` (including patch bump `2.11.46` + `CHANGELOG.md`), pushed to `origin/main` per owner's explicit deploy authorization, triggering `.github/workflows/pipeline.yml` (runs `quality-slots.yml`, applies D1 migration `0031`, deploys Worker via `cf deploy --prebuilt --mode production`, verifies `/api/live` via `scripts/ci-verify-live.mjs`).
   - `system`: explicitly stage and commit only modified `system2/his.fm/` files on local `main` (leaving unrelated dirty files untouched); report commit SHA for owner / `监察御史` push approval.
2. **Read-only production verification after `pipeline.yml` succeeds** (never manufacture production writes solely to test purge):
   - `GET https://his.fm/api/live` matches `version: "2.11.46"` and deployed Git SHA.
   - `cf d1 query` verifies that for all published episodes whose `audio_url` matches their linked `productions.data` `$.assets.audio.url`, `audio_size_bytes`, `audio_mime_type`, and `audio_meta_url` are populated and consistent (using the live eligible count as denominator).
   - `GET https://his.fm/feed.xml` returns `200`, valid enclosures with positive `length`, `Cache-Control: public, max-age=300, s-maxage=300, stale-while-revalidate=600`, no `Cache-Tag`, and `X-Public-Cache: HIT` on repeat; conditional `If-None-Match` returns `304` with preserved `Cache-Control` and `ETag`.
   - Repeat `GET https://his.fm/` returns `X-Public-Cache: HIT`, distinct per-request CSP nonces, and `Cache-Control: private, no-cache`.
   - Previously failing `#15 the-future-is-proactive` and `#19 henry-fan-2134917101525799331` return `302` → `200 image/jpeg` on `/episodes/{id}/art.jpg`, plus valid `HEAD`, `304`, and `Range` (`206`).
   - Responsive thumbnail `/media/episode-thumbnails/{id}/{ver}/stillwood/480.webp` returns `200 image/webp` and `HIT` on repeat; `/160.webp`, `/320.webp`, `/640.webp` return `400`. (True cross-version thumbnail reuse will be confirmed on the subsequent deployment.)
   - `cf workers get his-fm` confirms `observability.logs.head_sampling_rate: 0.1`.
   - Real edge write-invalidation behavior will be confirmed naturally on the next authorized episode publication (via `verify_public.py`).
