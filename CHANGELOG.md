# Changelog

All notable changes to his.fm are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions use the owner’s patch-only deployment policy in `AGENTS.md`, with the authoritative version in `package.json`.

## 2.11.48 - 2027-01-02

### Changed

- Upgrade `@nocoo/basalt` to `^3.10.5` and align the studio shell with Basalt 3.10.5's responsive layout defaults: drop the fixed `height: 100dvh` lock on `.admin-shell` and manual `.admin-island-wrap` wrapper so `<ContentIsland>` is a direct `<AppMain>` child, switch the desktop sidebar rail and mobile menu button to CSS-first `@media (min-width: 768px)` visibility with a persistent `<SidebarDrawer>`, and pass `titleAs="span"` on `<AppHeader>`.
- Configure light/dark `theme-color` meta tags (`#f2f2f2` / `#131313`), root `min-height: 100%` and `html { background-color: hsl(var(--basalt-background)); }`, and sync all `meta[name="theme-color"]` tags across system theme, explicit overrides, and public/studio SPA navigation.
- Bump `marked` to `18.4.5` and override `ws` to `^8.23.4`.

### Fixed

- Prevent narrow-viewport mobile Safari overflow on `/login` (`.admin-login-badge` max-width and safe-area insets) and `/admin/appearance` (responsive `.appearance-palette` grid wrapping below `768px` and `@container island (max-width: 700px)` single-column `.appearance-options`), harden bare CSS grids with explicit `minmax(0, 1fr)` tracks, strip redundant `.social-preview-heading` (`LayerCard.Header` override), and adopt `var(--basalt-safe-*)` tokens with `env()` fallbacks on the fixed public `.mini-player`.

## 2.11.47 - 2026-12-29

### Changed

- Align `/api/live` with `system1-live`: move `GET /api/live` early right after canonical `www`/HTTP redirect (before D1 redirect lookups and discovery routing), probe D1 via `SELECT 1 AS ok` with a 2,000 ms deadline and explicit missing-binding/error `503` handling (`status: "down"` + `console.error`, never unhandled `500`), add `X-Robots-Tag: noindex` and `checks: { db }`, and expand worker unit tests and `scripts/ci-verify-live.mjs`.

## 2.11.46 - 2026-12-27

### Performance

- Persist immutable R2 audio metadata (`audio_size_bytes`, `audio_mime_type`, `audio_meta_url`) in D1 (`0031_episode_audio_metadata.sql`) and eliminate per-episode R2 `HEAD` loops in `/feed.xml`, `/feeds/:category.xml`, and `/api/card`, with safe URL-matched fallback for mutable or unmigrated keys and write-ID fenced optimistic-lock child updates.
- Extend internal `PublicContent` cache TTL for canonical HTML and RSS to 24 hours (`s-maxage=86400`) while preserving outer `private, no-cache` on nonce-bearing HTML and `max-age=300, s-maxage=300, stale-while-revalidate=600` on RSS; enable cross-version thumbnail caching (`_hisfm_t`) and narrow responsive thumbnail widths to `[240, 480, 960]` (`480.webp` default).
- Narrow public cache invalidation to public-affecting mutations via deterministic `Cache-Tag` scoped purges (`public-html`, `public-feed`, and per-episode thumbnail tags), backed by bounded retries, a generation-fenced D1 `public_cache_pending_purges` queue, daily Cron replay, and `POST /{admin,agent}/cache/purge` recovery (`publications:write`).
- Defer cover artwork pregeneration out of draft mutations to published artwork-affecting mutations only, and set production Worker observability log sampling to `headSamplingRate: 0.1`.

### Fixed

- Stop stripping `Cache-Control` to `no-store` on `304 Not Modified` responses inside `PublicContent` and the outer Worker gateway, and strip conditional headers plus internal `_hisfm_r`/`_hisfm_t` params cleanly before canonical routing.
- Serialize admin PNG exports and public JPEG cover renders behind a shared isolate lock and raise the cover font shard budget from 2 MiB to 4 MiB, resolving HTTP `422` artwork failures for long Noto Serif SC episode titles.

## 2.11.45 - 2026-12-20

### Changed

- Upgrade `@nocoo/basalt` to `3.7.0` and adopt structured `SidebarItem` controls in `AdminShell`.
- Migrate toolchain and worker tests to Bun `1.5` and `base-ci`.

### Performance

- Slim episode D1 reads and join mentions.

## 2.11.44 - 2026-12-19

### Security

- Bump `base-ci` pin to `v2026.27` and Node.js to `26.15.1` (CVE-2026-143945).

## 2.11.43 - 2026-12-19

### Fixed

- Extend the Stillwood forest background behind Safari's floating toolbar. The green backdrop fades over the first 24 pixels of scrolling so the programme list appears immediately.
- Keep the forest image and player in place as Safari expands or collapses its toolbar, preventing the homepage from jumping during a swipe.

## 2.11.42 - 2026-12-18

### Added

- Keep the current episode playing while listeners browse the site. A mini player shows progress and playback controls when the full player scrolls out of view.

### Changed

- Refine homepage artwork and motion across all eight themes. The Stillwood window lights up during playback.
- Align Stillwood programmes on a responsive grid with equal-sized framed covers, episode numbers, durations and summaries. Move catalogue search alongside the category filters on desktop and above them on mobile.
- Preserve catalogue searches in the URL and return keyboard focus to the selected episode when navigating back.

### Fixed

- Fill tall screens with the Stillwood forest and return to the top of the scene without exposing a strip of the next section.
- Restore cover titles in mobile recommendations. Retry failed responsive thumbnails at the default size and show a readable title if a Stillwood cover or frame cannot load.

## 2.11.41 - 2026-12-17

### Fixed

- Redirect out-of-bounds or invalid `page` query parameters on valid `/episodes` catalogues with HTTP `301` to canonical page 1 (`/episodes` or `/episodes?category=<id>`), normalize invalid `page` client-side in `Catalogue`, and pass `redirect: 'manual'` into `PublicContent.fetch` so cached entrypoints preserve redirect responses.
- Distribute `relatedEpisodes` internal links across non-adjacent same-category episodes by tag overlap and episode proximity instead of repeating the same newest three episodes across every archive page.

### Changed

- Add SSR numbered `<a href>` pagination links (`cataloguePageNumbers` with `rel="prev"` / `rel="next"`) to `/episodes` and synchronize `public-critical.generated.ts` and `docs/seo.md`.
- Emit `og:site_name` and `og:locale` (`zh_CN`) in SSR head tags and client SEO synchronization, expand the default `/episodes` `<meta name="description">`, link `https://lizheng.me/#person` with `sameAs` in `PodcastSeries` / `PodcastEpisode` author JSON-LD, and add `https://lizheng.me` (`rel="me"`) alongside `lizheng.blog` on `/about`.

## 2.11.40 - 2026-12-16

### Fixed

- Replace regex-based critical CSS minification in `apps/web/scripts/generate-public-critical.mjs` with `lightningcss`, preserving descendant `:is(...)` combinators across all 6 affected public/hero critical rules and preventing first-paint style loss and CLS.

### Changed

- Upgrade `semver` to `7.8.6` and remove the stale `test:gate` script reference from `AGENTS.md`.

## 2.11.39 - 2026-12-13

### Fixed

- Unify two-line cover title font sizing across `{title1}` and `{title2}` in `coverText`, proportionally tighten baseline spacing when long titles shrink, and lift tight lower title baselines across all 8 theme cover layouts (`cover-frame-layouts.tsv`) so cover copy no longer crowds the bottom tagline.
- Stretch `.episode-grid > .public-reveal` and `.episode-card` to full row height so `.episode-bottom` dividers, publication dates, and tags align horizontally regardless of title wrapping, and reserve `aspect-ratio: 1` on `.episode-art` to prevent column collapse on image load errors.

### Changed

- Tighten episode card title/summary rhythm (`-webkit-line-clamp: 2` on grid titles, tabular numerals on metadata and dates, subtle cover image hover zoom respecting reduced motion) and synchronize `public-critical.generated.ts`.
- Expand `apps/web/scripts/seed-local.mjs` with diverse local preview episodes using local `/images/episode-01..03.webp` covers.
- Upgrade `cf` to `1.1.0`, `@cloudflare/vite-plugin` to `2.0.3`, `miniflare` to `5.20261208.1`, `vite` to `8.4.2`, `react-router` to `8.5.4`, `marked` to `18.4.1`, `jose` to `6.3.1`, `@codemirror/view` to `6.44.3`, `@types/node` to `26.6.12`, and `base-ci` to `v2026.26`.

## 2.11.38 - 2026-12-10

### Changed

- Streamline public header and footer chrome: remove the redundant top-right `/episodes` CTA link (`.header-listen`) and narrow the footer right-hand navigation to `RSS`, `Apple Podcasts`, and `hexly family`, keeping critical CSS synchronized.
- Execute a lossless codebase-wide simplification (~38% reduction in files and lines across `apps/`, `packages/`, and `scripts/` with all 8 public visual themes and existing features preserved): generate `@font-face` rules from `font-shards.tsv` in Vite, compact voice and cover-layout manifests into TSV data tables, unify admin pages/models/services/hooks/stylesheets on `@nocoo/basalt` primitives, consolidate shared/worker/contracts modules, and deduplicate L1/L2/E2E test suites.
- Normalize `AGENTS.md` to v3 and prune obsolete maintenance scripts.

### Fixed

- Avoid implicit return values in React `useEffect` callbacks (including `window.scrollTo` in `Layout`) so Chromium's Promise return value cannot trigger `TypeError: destroy is not a function` on effect cleanup.
- Tighten Worker OpenAPI contract and routing consistency across `agent-api`, `agent-contract`, `card`, `feed`, and `storage`.

## 2.11.37 - 2026-12-08

### Fixed

- Fix broken and asymmetric previous/next column pagination on episode detail pages by replacing the stretched 2-column `.episode-series-nav` grid with an explicit single-row `.episode-bar` (breadcrumbs, share action, and segmented prev/next controls with `>= 44px` touch targets and disabled-state slot preservation) plus symmetric bottom `.episode-pager-cards` displaying target episode numbers and titles.
- Remove duplicate summary rendering in `.episode-writing` when an episode has no topics, body, research note, or credits beyond the intro lead, and suppress duplicate description lines in `EpisodeMentions`.

### Changed

- Tighten episode detail vertical rhythm and desktop reading measure (`max-width: 44em`), collapse `本期提到` into a native `<details>` disclosure by default, and switch mobile `.related-episodes` ("再坐一会儿") to compact thumbnail rows.
- Adopt edge-to-edge immersive cover artwork with an attached compact audio player bar on mobile episode detail pages, keeping cover framing and player branding while aligning play, seek, and speed controls on a single row, and synchronize `public-critical-shell.css` / `public-critical.generated.ts`.
- Upgrade `vite` to `8.4.1`, `@vitejs/plugin-react` to `6.3.1`, `@uiw/react-codemirror` to `4.25.14`, `@playwright/test` to `1.65.2`, `@biomejs/biome` to `2.6.10`, `marked` to `18.4.0`, `jose` to `6.2.19`, `@codemirror/lang-markdown` to `6.5.3`, `@codemirror/view` to `6.44.2`, `@types/node` to `26.6.11`, and override `ws` to `^8.23.0` (`GHSA-37g9-w4hg-h9qr`).

## 2.11.36 - 2026-12-01

### Fixed

- Anchor published `episodes.published_at` to the `site` publication timestamp (or earliest external platform publication when no `site` record exists) via `resolveEpisodePublishedAt`, and prefill existing publication timestamps in `PublicationPanel` so cross-posting or editing older episodes no longer pushes them to the top.
- Order single-column public views (home programme sections, `/episodes?category=...`, category RSS `/feeds/:category.xml`, and `/llms-full.txt`) by `episode_number DESC, published_at DESC` while keeping site-wide listings ordered by `published_at DESC, episode_number DESC`.
- Align episode detail column navigation (`adjacentEpisodesInColumn`) with episode chronology so "上一期" points to the earlier episode number and "下一期" points to the newer episode number.
- Switch `/admin` `programLibrary` (and appearance cover previews) to two-tier ordering: unpublished drafts/ready entries first by `updatedAt DESC`, followed by published entries by `publishedAt DESC, episodeNumber DESC`, and add a sortable "发布时间" column to the list table.

### Changed

- Upgrade `@nocoo/basalt` to `3.6.3`, `vitest` / `@vitest/coverage-v8` to `5.1.2`, `react-router` to `8.5.3`, `marked` to `18.3.0`, `@biomejs/biome` to `2.6.9`, `@types/react` to `19.3.3`, and CodeMirror dependencies.
- Migrate CI/CD to unified `.github/workflows/pipeline.yml` (`nocoo/base-ci` `v2026.25`), enabling L2 Worker runtime coverage (`test:worker`), L4 E2E smoke, and P1 package dry-run checks.

## 2.11.35 - 2026-11-24

### Added

- Add D1 migration `0029_storage_gc_queue.sql` and a daily production Worker Cron (`0 3 * * *` UTC) running `runStorageGc` to auto-purge unreferenced `uploads/` staging keys after 24 hours and other unreferenced R2 objects after a 7-day soft-retention grace window, with `purgeAfter` surfaced in `/admin/storage` and `/api/agent/storage`.
- Add read-only R2 audit script `scripts/audit-r2.mjs`.

### Changed

- Deduplicate `rendered/` podcast art and share image cache keys into content-addressed `rendered/art/{theme}/{version}/` and `rendered/share/{version}/` prefixes shared across productions and episodes.
- Narrow R2 cleanup protection to manifest-backed brand/theme WebPs (`assets.json` + `images/episode-01.webp`) and manifest-listed voice-preview MP3s (`voice-preview-manifest.json`), and guard `scripts/upload-brand-assets.mjs` against pushing archival master PNGs to R2.
- Delete adopted `uploads/` staging audio copies immediately after `POST /productions/:id/assets/audio/bind` succeeds in D1.
- Upgrade `@nocoo/basalt` to `3.6.0` and align artwork helper script with `system0-image-generation-gpt`.

## 2.11.34 - 2026-11-23

### Fixed

- Replace global `<script>` regex nonce injection with explicit CSP nonce placeholders across Vite and Worker HTML, tighten `base-uri 'none'`, add `X-Frame-Options`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, and `Clear-Site-Data` on logout.
- Fix audio player and mobile navigation accessibility (mute/menu ARIA state flipping, WCAG 2.5.3 speed label, `touch-action: pan-y` on sliders, `Escape` menu close, reduced-motion spinner and forced-colors borders).
- Guard `field-sizing: content` with `@supports` so long studio textareas remain scrollable in Firefox, fix `.episode-license` muted color, refine reduced-motion and high-contrast scrollbars, and optimize image loading priority, `color-scheme` metadata, share copy reset, and `<search>` semantics.

## 2.11.33 - 2026-11-21

### Changed

- Upgrade `@takumi-rs/wasm` to `2.22.1` alongside recent dependency updates (`react-router` `8.5.2`, `marked` `18.2.1`, `vitest` `5.1.1`).

## 2.11.32 - 2026-11-21

### Fixed

- Clear the `page` query parameter when switching programme categories on `/episodes`, preventing paginated filter links from pointing to non-existent category pages (404) or non-canonical query orderings.

## 2.11.31 - 2026-11-18

### Fixed

- Remove extra outer padding on `.admin-shell` and align `.admin-island-wrap` spacing with Basalt's `ContentIsland` layout contract.
- Include the `工作室` parent crumb on `/admin` (`节目库`) so its breadcrumb depth matches the other studio pages.
- Remove the overlapping version badge from `SidebarBrand` in the studio rail header.

## 2.11.30 - 2026-11-18

### Fixed

- Keep the studio shell mounted while lazy admin pages load, confining loading feedback to the content island instead of covering the full page.
- Align the accented 访问网站 action with the sidebar navigation rows and render it as a non-overlapping icon link when the rail is collapsed.

## 2.11.29 - 2026-11-18

### Changed

- Upgrade the studio and public UI to `@nocoo/basalt` 3.5.1. Icons now use Basalt's supported export, card states share the package surface treatment, and sidebar collapse, identity alignment, focus styling and loading colors follow the current component contract.
- Remove redundant direct UI dependencies and brittle E2E assumptions about Basalt geometry; keep the application-owned navigation, branding and responsive behavior.
- Move release quality checks to System1 v1.3.0 Native Mode and let successful `main` quality runs trigger the existing Worker deployment workflow.

## 2.11.27 - 2026-11-06

### Changed

- The public footer navigation now lists only site-relevant destinations. The `lizheng.blog`, `lizheng.me` and `basaltui.com` links were removed, `lizheng.dev` is now labelled 关于李征, and `hexly.ai` is now labelled hexly family.

## 2.11.26 - 2026-11-04

### Fixed

- Public pages load the full stylesheet as a normal render-blocking `<link rel="stylesheet">` again. Deferred preload promotion reflowed the page once the bundle applied, which drove episode CLS and visible FOUC; first paint now waits for the CSSOM while the inlined critical block still precedes the bundle.

## 2.11.25 - 2026-11-04

### Changed

- Regression guards for the public head now fail the build when a stylesheet promotion relies on inline handlers, when public HTML carries a script without a CSP nonce, when the inlined critical CSS drifts from `public.css`, or when the shipped critical bundle is stale. `generate-public-critical.mjs --check` reports staleness without writing.

## 2.11.24 - 2026-11-04

### Fixed

- The public header wordmark link carries visually hidden `his.fm` text, so it keeps an accessible name on viewports where the 「中文播客」 caption is hidden. The critical shell CSS includes the `sr-only` rule so hidden text never flashes before the full stylesheet loads.

## 2.11.23 - 2026-11-04

### Fixed

- Public pages load the full stylesheet again. Deferred `<link>` elements were promoted by an inline `onload` handler, which the production CSP (`script-src 'self' 'nonce-…'`) blocks, so only the inline critical CSS ever applied and every public page rendered with shell styles alone. Promotion now runs from a nonce-carrying script with a `noscript` fallback, and the critical block precedes the deferred links so the bundle wins the cascade.
- Critical shell rules match `public.css`, and the public column keeps the footer at the viewport bottom so short pages such as 404 no longer leave it mid-page behind doubled hairlines.
- `npm run dev` seeds local episodes with the structured `lead`, `research_note`, `credits`, `body` columns after migration 0026 dropped `show_notes`.

## 2.11.22 - 2026-11-04

### Fixed

- Episode grid `sizes` cap slot width to the public CSS breakpoints so Moto G–class viewports pick 320w/480w thumbnails instead of four 640w assets. Noto Sans SC shards and Space Grotesk use `font-display: optional` like the serif stack.
- Public footer links meet 24×24px target spacing without changing the visual layout. SSR bootstrap `categories` lists only columns with indexable episodes, matching JSON-LD and sitemap rules.

### Changed

- Non-production public HTML responses include a `Server-Timing` breakdown (`load`, `render`, `total`) for origin TTFB profiling; production is unchanged.

## 2.11.21 - 2026-11-04

### Fixed

- Public Workers Cache entries are scoped to the deployed git revision so a new release cannot serve HTML, feeds, or thumbnails cached by an older build. Catalogue and category-feed alias redirects run before the cache entrypoint, and redirect responses stay uncacheable.
- Home and catalogue performance: episode thumbnails use mobile-first `sizes` (320w/480w candidates), only the first grid cover loads eagerly with high fetch priority, production HTML inlines build-generated critical CSS then defer-loads the full bundle (avoiding FOUC), and theme Noto Serif SC shards use `font-display: optional`.
- Public HTML emits a single absolute RSS alternate link, 404 responses omit self-referencing canonical tags, and SSR bootstrap supplies site SEO and appearance so hydrated pages skip redundant `/api/site-seo` and `/api/appearance` requests. Public SSR resolves category aliases in parallel with other D1 reads.

## 2.11.20 - 2026-11-04

### Fixed

- Programme column descriptions, sitemap column URLs, and JSON-LD list only columns with at least one indexable episode. Legacy catalogue aliases redirect with 301 to the canonical column id (preserving pagination); empty columns without aliases return 404 with noindex. `/llms.txt` uses the same cache policy as public feeds.

## 2.11.19 - 2026-11-04

### Fixed

- Public episode indexability, HTML edge caching, catalogue pagination, feed and JSON-LD metadata, legacy category redirects, and on-page discovery links align with the SEO audit. Unknown catalogue categories return 404; server failures on public pages return 5xx without edge caching. Public HTML uses stale-while-revalidate, the home catalogue renders from SSR bootstrap without refetching `/api/episodes`, feeds expose `X-Robots-Tag: noindex`, and sitemap, feeds, and llms listings share one indexability predicate.

## 2.11.18 - 2026-11-04

### Fixed

- Studio **音色预览** cards show audio loading as a spinner inside the play button; the loading text is announced to screen readers only, so the player keeps a fixed height.

## 2.11.17 - 2026-11-04

### Added

- Register two Fish Audio Drama 3 local reference-clone voice previews, 刘飞（Fish 本地） and 爽快思思（Fish 本地）, in the studio catalogue manifest (61 samples total).

## 2.11.16 - 2026-11-04

### Fixed

- Studio **音色预览** cards no longer show the 正在播放 status line during playback, so the player keeps a fixed height.

## 2.11.15 - 2026-11-03

### Added

- Register three 豆包 Seed-TTS 2.0 and one Fish Audio Drama 3 reference-clone voice previews in the studio catalogue manifest (59 samples total), with updated provider copy and documentation.

## 2.11.14 - 2026-11-03

### Changed

- Refactor studio **音色预览** into a data-driven provider registry plus manifest rows: register Gemini, ElevenLabs, MAI, 豆包 and Fish Audio (reserved empty providers stay out of filters), store explicit `gender` on each sample, and document how to add providers or voices without UI changes.

## 2.11.12 - 2026-11-01

### Changed

- Public catalogue category filter chips now list only programmes with at least one published episode. Deep links to empty programmes still render the existing empty state and SEO rules.

## 2.11.11 - 2026-10-31

### Removed

- Legacy whole-prompt storage and API projections (`channel.content`, `channel.prompts.*`, `category.prompt`), runtime migration dry-run/apply endpoints, `prompt_slot_backups`, and the studio migration/legacy read-only UI. Prompt slots are the only prompt model; empty tables initialize on first save. D1 migration `0027_drop_legacy_prompts.sql` drops legacy columns in place (no `categories` table rebuild) and removes `prompt_slot_backups`.

## 2.11.10 - 2026-10-28

### Added

- Load the Traks analytics collector on public SSR pages with CSP nonces and an allowlisted `track-collect.nocoo.cloud` script origin when that markup is present.

## 2.11.9 - 2026-10-28

### Fixed

- Raise the production audio duration cap from 3,600 to 7,200 seconds (WAV up to 345,665,536 bytes; MP3 up to 288,065,536 bytes) for uploads, R2 bind, brief `targetDurationSeconds` and final-asset validation so hour-plus narration such as Daily Brew EP.14 can attach.

## 2.11.8 - 2026-10-25

### Fixed

- Legacy `/episodes/{slug}` addresses are no longer cached. They answer with a 301 to the category path, so caching that entry point served stale 200 duplicates of the same episode.
- The application shell declares `noindex, nofollow` and the brand share image, so `/login` and other unrendered shells are not advertised as indexable pages with a leftover episode placeholder image.
- `robots.txt` disallows `/admin`, `/login` and `/api/`.
- A programme with no published episode no longer publishes an empty feed; its feed returns 404 until the first episode ships.
- Category feeds point their channel link at the programme landing page instead of the site root.
- PodcastEpisode structured data now carries `episodeNumber` and the episode artwork.
- Default episode descriptions are clamped to a search-snippet length; hand-written SEO descriptions are left untouched.

### Changed

- Public pages no longer link the studio. `/login` remains the entry point, but no public surface advertises it.

## 2.11.7 - 2026-10-25

### Changed

- The public footer adopts the two-layer family layout used across the owner's sites: a `zheng li.` dot-matrix mark with copyright and the site's own links above a hairline, then `MADE IN BEIJING`, the channel motto and back-to-top below. The dot matrix and location dot use each theme's accent instead of a fixed brand colour, and the oversized footer wordmark is gone.
- The studio's 栏目管理 list drops the coloured badge and shows the category name as plain text; the edit action is now an icon button matching delete.
- The about page shows its artwork uncropped beside the caption — the 3:2 hero was previously cut into a 460px band — and adds catalogue facts, the active programmes with their latest episodes, and a listening section.

### Documentation

- `/api/agent/instructions` now opens with the episode structure contract: the removed `showNotes` and production `description` fields, the five replacement fields with their limits, an ordered `topics` example, writing rules, omit-versus-empty semantics and the three-topic final-review requirement. It also states that the published catalogue is already migrated, so existing work needs no change and can be read as a reference.

## 2.11.6 - 2026-10-25

### Changed

- The episode page no longer repeats its own structure: the header shows the episode number, date, duration, source count, title and the opening paragraph, then the reading column begins with the topics. The five-item outline that duplicated the list below it, and the separate summary line that repeated the opening paragraph, are gone.
- The share action sits directly under the opening paragraph; the "read the body" jump link is gone because the body already starts there.

## 2.11.5 - 2026-10-25

### Changed

- Episode bodies are stored as structure (`lead`, `research_note`, `credits`, `body`) with ordered `episode_topics` and `episode_mentions` tables instead of one Markdown blob and a JSON mention array.
- The episode page renders the lead, numbered topics with per-topic source links, remaining body, research note and credits; the outline in the hero links to each topic.
- Studio offers a topics editor and structured Markdown fields for both standalone episodes and productions; final approval now requires at least three topics.

### Removed

- Migration `0026_drop_legacy_notes.sql` rebuilds `episodes` without the `show_notes` and `mentions` columns. The legacy reading branch, the show-notes outline parser and the migration-time read-only panel are gone with it.

## 2.11.4 - 2026-10-24

### Fixed

- Declare a 32-square PNG favicon beside every theme's SVG, because Safari bookmarks ignore vector favicons and kept showing the deleted grove-era icon. `scripts/prepare-favicon-png.mjs` rasterizes the canonical theme icons, SSR emits both tags and client navigation keeps them synchronized.
- Point the declared apple-touch-icon at the new `/brand/icons/icon-180.png` path and keep `/apple-touch-icon.png` as a byte-identical copy, so a cached touch icon can no longer shadow the approved channel cover.

### Verification

- Pass 1,118 web unit tests and 107 contracts tests, both workspaces' four 95% coverage floors, lint, typecheck and the production build.
- Pass 28 Chrome cases covering public delivery, identity and appearance. One appearance focus-ring case fails identically on the unmodified 2.11.3 tree in this local Chrome, so it predates this change and is left open.
- Safari bookmark and home-screen rendering after cache clearing remains an owner check on the real device.

## 2.11.3 - 2026-10-24

### Added

- Ship `/brand/icons/icon-192.png` and `/brand/icons/icon-512.png` as opaque sRGB PNGs in the web app manifest, so home-screen, dock and install surfaces use the show identity instead of a theme symbol.

### Fixed

- Replace the stale grove-era `apple-touch-icon.png` with the approved Stillwood channel cover. `scripts/prepare-app-icons.mjs` derives all three icons from the archived 3000-square artwork and refuses a source whose digest does not match the published channel cover.
- Keep installed-app icons independent of website appearance; previewing or saving a theme no longer changes what an installed app shows.

### Verification

- Pass 1,116 web unit tests and 107 contracts tests, both workspaces' four 95% coverage floors, lint, typecheck and the production build.
- Pass 31 Chrome cases covering identity, appearance and public delivery against the local Caddy site, and verify the 180/192/512 PNG sizes, media types and manifest entries locally. Home-screen and dock rendering after installation remains an owner check on real devices.

## 2.11.2 - 2026-10-24

### Fixed

- Override transitive `undici`, `zod` and `happy-dom` to patched releases for G2 osv-scanner findings.

## 2.11.1 - 2026-10-23

### Added

- Present category query URLs as independent programme pages with a category heading, public SEO-description introduction and direct RSS subscription link. Use crawlable category links with current-page semantics, theme-preview preservation and browser history.
- Clarify editor guidance for topic-specific SEO titles and public category descriptions without rewriting existing published episode titles, summaries, notes or transcripts.

### Fixed

- Derive catalogue indexability from published, non-future records rather than text-search results. Empty catalogues emit `noindex, follow` and automatically become eligible when content appears unless explicitly excluded.
- Remove empty categories and resolved `noindex` pages from the sitemap while preserving independent category and episode decisions, stable canonicals and valid publication dates.
- Keep client title, canonical and robots synchronized during category navigation after failed revalidation by retaining the validity of an already loaded SSR/API snapshot.

### Verification

- Pass 1,221 unit tests (1,114 web, 107 contracts), both workspaces' four 95% coverage floors, lint, typecheck and production build.
- Pass four focused Chrome cases covering mobile/desktop programme navigation, descriptions, RSS, empty-category indexability, search independence, history and failed revalidation. Resolve the independent review finding; the full browser suite was not rerun. Google indexing itself remains an external decision, not a deployment guarantee.

## 2.11.0 - 2026-10-22

### Added

- Adopt owner-approved Stillwood show and homepage social artwork through versioned SEO settings. Archive native Sunburst output, canonical VI composites, the 3000-square 495,570-byte JPEG and verified immutable R2 publication records.
- Emit Podcasting 2.0 channel identities and unlocked import metadata, with explicit-content values on every RSS item. Keep transcripts private as explicitly requested by the owner.

### Fixed

- Preserve existing episode GUIDs with migration 0024 and use stable record-ID URNs for new episodes. Persist category feed identity independently of renamed category URLs.
- Expand the show description, bound supported HTML descriptions, share the purgeable public cache for canonical feeds and support ETag/304 and HEAD responses.
- Honor byte ranges for episode artwork, share identical cold renders and serialize a bounded queue rather than rejecting every concurrent render.

### Verification

- Pass 1,218 unit tests (1,111 web, 107 contracts), both workspaces' four 95% coverage floors, lint, typecheck, production build and 18 Chrome public/social-preview tests.
- Resolve the independent read-only review finding on category rename identity. Preserve the optional transcript omission; AI narration provenance and actual Podcasts Connect acceptance remain unverified.
- Minor release explicitly requested by the owner; preserve the normal patch-only default for subsequent deployments.

## 2.10.7 - 2026-10-22

### Fixed

- Replace the upper-left Stillwood and Alpine Bloom cover wordmarks with the canonical `his.fm ()` identity, preserving the site's symbol proportions and spacing while aligning the painted left edge instead of the padded viewBox.
- Include each exported frame's SHA-256 in square artwork versions so PNG exports, public JPEG compositions and browser previews use the updated frames without reusing stale managed artwork. Preserve the other six frames, original covers and theme-independent landscape sharing.

### Verification

- Pass 1,185 unit tests (1,078 web, 107 contracts), both workspaces' four 95% coverage floors, lint, typecheck, production build and deterministic frame-export verification.
- Inspect both themes in Chrome and download their real 1600-square PNG compositions through the local authenticated API. The owner accepted the result and requested only brief release verification; normal commit hooks and release CI remain enabled.

## 2.10.6 - 2026-10-22

### Changed

- Merge the main-branch dependency updates for Vite, React Router, CodeMirror, JOSE, Lucide, Takumi and Biome, including the associated test and lint configuration updates.
- Retain the Node 26.12.1 CI security pin and updated immutable `nocoo/base-ci` workflow references.

### Fixed

- Align Safari browser chrome, the document canvas and top safe-area background with the visible header: dark ink on Stillwood and Window Seat homepages, paper on ordinary pages, and ink for theme-preview banners.
- Render the correct browser color in the initial public HTML, preserve it through the studio theme bootstrap, and synchronize it during navigation without changing studio theme preferences or public layouts.

### Verification

- Retain normal commit hooks and release CI. The owner waived additional manual regression; native iPhone toolbar presentation still requires device acceptance.

## 2.10.5 - 2026-10-22

### Changed

- Include the main-branch update to `@nocoo/basalt` 3.2.1.

### Fixed

- Supply native Media Session metadata during playback so supported lock screens and media controls receive the episode title, programme name and existing 1400-square JPEG cover instead of relying on a small website icon. Preserve browser-owned transport controls and existing brand icons.
- Retain metadata during pauses, update active episode details, and clear owned metadata on source replacement, unmount or media failure. Admin previews without artwork replace prior episode art without letting an inactive player clear the current session.

### Verification

- Pass 1,177 unit tests (1,070 web, 107 contracts), both workspaces' four 95% coverage floors, lint, typecheck and production build.
- Before the Basalt-only merge, pass all 13 focused Chrome player cases, including native metadata, pause/resume, episode navigation, pointer/keyboard/touch seeking and admin previews. Independent review reports no findings. Per the owner's instruction, do not repeat manual verification after the merge; normal commit hooks and release CI remain enabled. The full browser suite was not rerun; actual iPhone lock-screen presentation and system controls still require device acceptance.

## 2.10.3 - 2026-10-21

### Changed

- Default episode share metadata uses only the episode title with the site suffix and the episode summary, dropping the category and episode-number label prefix from `og:title` and `og:description` where overrides do not apply.

### Verification

- Pass 1,159 unit tests (1,052 web, 107 contracts), both workspaces' four 95% coverage floors, lint and typecheck.

## 2.10.2 - 2026-10-20

### Fixed

- Use native Basalt sidebar group disclosures instead of static partition labels. Remove duplicate navigation gutters and custom section spacing, align the website shortcut and footer with library defaults, and render centered destination icons in the collapsed rail.
- Separate carousel reset and keyboard-scroll completion in browser tests, installing the listener before sending the key. Preserve strict full-visibility assertions and existing deadlines without changing application scrolling.

### Verification

- Pass 1,158 unit tests, both workspaces' four 95% coverage floors, lint, typecheck and production build.
- Pass all 12 focused Chrome cases in one batch: sidebar geometry and pointer/keyboard disclosure on desktop/mobile in light/dark modes, narrow-rail controls, navigation and appearance catalogue behavior. The full browser suite was not rerun.

## 2.10.1 - 2026-10-20

### Changed

- Upgrade the studio component library to `@nocoo/basalt` 3.2.0, preserving standalone CSS, granular shell imports and the public Open Interval identity.

### Fixed

- Keep the current breadcrumb fully visible on narrow screens by reserving token-based trailing space inside its scroll strip.

### Verification

- Pass 1,158 unit tests, both workspaces' four 95% coverage floors, lint, typecheck and production build. Desktop/mobile login and library checks in light/dark modes report no page errors or horizontal overflow.
- The focused browser rerun reports 15/16 passed, with the responsive-layout test exceeding its unchanged 45-second deadline. Targeted navigation and layout retries pass 2/2; the layout retry takes 44.6 seconds. The full browser suite was not rerun, and this release does not claim a fully passing browser suite.

## 2.10.0 - 2026-10-20

The owner explicitly requested this minor release (Y+1). The comparison baseline is the deployed release v2.9.3.

### Added

- Add five Chinese MAI-Voice-2.1 high-fidelity previews: Bo, Grant, Harper, Lan and Mei. Each uses the canonical transcript and verified MP3 audio uploaded to R2 and served through the existing CDN; generation and provider credentials remain outside the website.

### Changed

- Unify all 55 Gemini, ElevenLabs and MAI previews in a compact responsive grid with colored provider marks, model labels, voice tags, subtle gender backgrounds, provider/gender filters and search. Identify Gemini samples as 3.8 Flash TTS and ElevenLabs samples as Eleven v3.
- Collapse the fixed transcript and technical details, and compact the preview player without changing playback elsewhere. Preserve availability checks, ETag cache-busting, retry states, seeking, mute, playback speed and single-instance playback.
- Prepare the repository for open-source use with the MIT license, bilingual README, environment placeholders, an external image-helper configuration and a standalone editorial-policy document.

### Verification

- Feature validation passes 1,158 unit tests, both workspaces' four 95% coverage floors, lint, typecheck and production build. Focused voice-preview browser tests pass 7/7 and shared-player browser tests pass 12/12; all five MAI samples were decoded and played in Chrome.
- The full browser suite reports 89 passed and 7 failed on unmodified appearance, navigation, public-artwork and social-preview surfaces. Those failures have not been reproduced on a separate baseline checkout; this release does not claim a fully passing browser suite.

## 2.9.3 - 2026-10-19

### Changed

- Render admin transcript previews and WeChat copy HTML as labeled speaker blocks for `**主播：**` and `**预言家：**` lines while keeping stored Markdown unchanged.

## 2.9.2 - 2026-10-19

### Changed

- Complete studio breadcrumbs and address-bar paths so detail navigation, reloads and browser history preserve the current page and editor drafts.
- Compose theme previews immediately with the same artwork, metadata and renderer as the programme library, without waiting for serialized PNG exports or changing saved appearance.
- Show the latest four covered library entries in every theme, including standalone episodes and deduplicating linked snapshots. Remove the single-production selector and production-upload prerequisite without substituting design samples.
- Support responsive horizontal cover strips, touch and keyboard navigation, and full-size dialogs with explicit close controls and restored focus. Keep empty, read-failure and image-failure states distinct and refreshable.

## 2.9.1 - 2026-10-19

### Changed

- Expand the studio theme chooser into a responsive design catalogue with larger hero artwork, reduced-motion-aware hover zoom, named palettes and original design descriptions from the archived studies.
- Compare all eight themes using one selected production's saved cover and metadata through the existing versioned PNG endpoint. Serialize renders, support explicit refresh and full-size viewing, and show empty/error states without substituting mock artwork or changing saved appearance.
- Preserve the canonical `his.fm ()` identity and theme-specific favicons while keeping Local and Prod preview data separate.

## 2.9.0 - 2026-10-19

The owner explicitly requested this minor release (Y+1). The comparison baseline is the deployed release v2.8.7.

### Changed

- Standardize the canonical `his.fm ()` identity across public and studio headers, the appearance specimen and all eight theme previews. Preserve the accepted outlined shapes, equal wordmark/parentheses height, proportional spacing and theme colors.
- Use a compact studio rail identity and larger theme-card identities, keeping slogans and titles consistent and avoiding overlap in narrow previews.
- Provide eight theme-specific favicons with a dark primary background and centered white parentheses; synchronize public previews and saved studio appearance without changing the saved theme on card selection.

### Fixed

- Replace Basalt's default full-screen loading mark with the canonical his.fm parentheses in both studio color modes.
- Keep sidebar collapse reachable at its minimum width and synchronize the saved brand identity after appearance conflict reloads.

## 2.8.7 - 2026-10-19

### Fixed

- Run `ci:ensure-native-binaries` before production `cf build` in the Release deploy workflow so Linux optional platform packages (workerd and related toolchain binaries) are present after frozen `npm ci`, matching CI quality gates.
- Point Linux `workerd` and Biome CLI lockfile tarballs used by deploy installs at `registry.npmjs.org` sha512 metadata for reliable downloads on GitHub-hosted runners.

## 2.8.6 - 2026-10-19

### Fixed

- Harden `ci:ensure-native-binaries` supply chain: resolve platform optional packages only from lockfile `resolved`/`integrity` entries, verify sha512 before unpack, and smoke-check toolchain binaries via pinned `node_modules` paths instead of `npm exec`.
- Allowlist https registry hosts (npmjs plus configured mirror), forbid redirects on tarball fetch, reject unsafe tar paths and links, fail closed when a direct optional lock entry is incomplete, and upgrade TypeScript native and Lightning CSS platform lock entries to registry.npmjs.org sha512 metadata.

## 2.8.5 - 2026-10-18

### Fixed

- After `npm ci` on Linux CI runners, install any missing lockfile platform optional packages (Biome, workerd, TypeScript, Vite/Rolldown/Lightning CSS, Sharp, and similar), verify they load, and retry npm registry fetches on transient `ECONNRESET` so main quality gates stay green without pinning OS-specific binaries in root `package.json`.

## 2.8.4 - 2026-10-18

### Changed

- Drive the admin voice preview page from committed manifest data (30 Gemini and 20 ElevenLabs MP3 entries under `reference/voices/`), with a unified header, fully expanded row-by-row comparison, single active player, theme-aware provider marks, and mobile-first layout. Embed the full fixed sample script verbatim; the site still does not host voice generation.

### Fixed

- Allow validated `audio/mpeg` uploads through `POST /admin/api/storage`.
- Keep voice preview objects under `reference/voices/` out of unreferenced 24-hour storage cleanup.

## 2.8.3 - 2026-10-18

### Fixed

- Filter mapped category skills sections to whole tokens matching `^hisfm-[a-z0-9-]+$`, dropping bare `skill`, `prompt` and other nonmatching tokens while preserving first-appearance order and deduplicating names.
- Remove mapped skills headings and their complete bodies from category positioning. Cover learning and manager-notes dry-run/apply with exact four-name regressions, preserve other positioning content, channel migration and original backups, and synchronize migration and API onboarding guidance.

## 2.8.2 - 2026-10-18

### Fixed

- Keep recognized category and role-alias skills headings mapped even when their bodies contain prose or no skill-name tokens. Extract pattern-matching names one per line, preserving first-occurrence order and removing duplicates across sections, while retaining the complete original Markdown in positioning.
- Cover learning and manager-notes dry-run and explicit apply with regression tests, including read-only previews and preserved migration backups; document character-pattern extraction without changing skills write validation.

## 2.8.1 - 2026-10-18

### Fixed

- Map complete learning and manager-notes prompt headings to their intended slots using explicit, whitespace-normalized aliases. Recognize collection, voice, skill-name and positioning sections without changing original Markdown, channel migration or skills validation.
- Cover all known category heading aliases, empty unmapped results, whitespace variants and negative matches with regression tests; synchronize migration and external API guidance.

## 2.8.0 - 2026-10-18

The owner explicitly approved this minor version, overriding the patch-only deployment policy.

### Added

- Manage versioned channel and category prompt slots through scoped CRUD APIs and a shared studio editor with explicit whole-table saves, reordering, merge modes and preserved drafts/undo across navigation.
- Read enabled role guidance merged by stable ID with category append or override semantics, preserving channel → category → episode intent → source priority.
- Preview legacy prompt splitting from current database rows through read-only dry-run endpoints, then explicitly apply it with atomic backups and optimistic versions. Preserve original Markdown, learning's special collector sections and unmapped headings; deployment never applies content migration automatically.

### Changed

- Retire legacy whole-prompt writes while retaining read-only stored values before migration and enabled-slot Markdown projections afterward. Synchronize Agent API onboarding, OpenAPI and discovery guidance.

### Fixed

- Protect prompt-slot media references during stale-inventory cleanup, including disabled slots and URLs followed by newlines.
- Preserve browser back/forward editor undo and newer drafts created during an in-flight save; keep synthesized role and migration-preview bodies lossless beyond individual write limits.

## 2.7.2 - 2026-10-18

This release includes the artwork edge-cache changes listed under 2.7.1.
The 2.7.1 tag and GitHub Release were created, but failed main CI prevented
deployment; those changes ship with 2.7.2 instead.

### Fixed

- Compare artwork bytes with native Buffer equality in integration tests, avoiding synchronous deep traversal that can outlive Miniflare's idle sockets on CI runners. Preserve full byte validation without retries, skipped tests or reduced quality gates.
- Validate actual bytes in edge and R2 cache-hit assertions instead of applying object equality to raw ArrayBuffers.

## 2.7.1 - 2026-10-18

### Fixed

- Cache versioned podcast and share artwork at the Cloudflare edge by the full URL, skipping R2 on repeat hits while retaining current publication/version checks, immutable headers, HEAD and conditional 304 responses.
- Expose `x-hisfm-art: edge-hit | r2-hit | rendered` and synchronize agent-facing cache verification instructions, including pregenerated first reads and asynchronous edge warming.
- Keep plain and stale-version redirects `no-store` so withdrawal and artwork changes remain immediately visible to the Worker.

## 2.7.0 - 2026-10-18

The owner explicitly approved this minor release, overriding the patch-only deployment policy.

### Added

- Preview episode and homepage social cards in the studio across eight platforms, using actual public SEO metadata and honest saved-image availability without publishing or saving edits.
- Cache generated square podcast art and landscape share images in R2 with input-versioned URLs, immutable responses, HEAD, ETag and Last-Modified. Pregenerate after studio or Agent API cover uploads, metadata and action edits, publication/correction, category changes and square-art theme changes; retain lazy generation on cache misses and protect current generated objects during storage cleanup.

### Changed

- Top-align episode artwork and playback with the episode content, and improve the compact mobile episode-page layout.
- Anchor the landscape `share.jpg` crop at the original artwork's horizontal center and 40% vertical focus, with bounded image intermediates and unchanged clean originals.
- Remove the redundant top-level studio sidebar creation entry while preserving new-programme creation from the programme library.

## 2.6.0 - 2026-10-18

The owner explicitly approved this minor release, overriding the patch-only deployment policy.

### Added

- Add theme-independent Stillwood brand images at `/brand/share.jpg` (1200 x 630) and `/brand/podcast.jpg` (3000 x 3000) as the default sharing and podcast artwork.
- Add public artwork endpoints for published episodes: `/episodes/{id}/art.jpg` renders the current theme's framed square composition at 1400 x 1400 by default; `/episodes/{id}/share.jpg` renders a 1200 x 630 image with theme-independent Stillwood branding. Preserve clean original artwork and saved publication snapshots.

### Changed

- Use each episode's `share.jpg` for `og:image` and `twitter:image`, unless an explicit episode social-image override is saved.
- Point RSS item `itunes:image` to each episode's `art.jpg` in both site and category feeds. Fall back to the brand square podcast image when the channel has no configured podcast cover.

## 2.5.3 - 2026-10-18

### Added

- Emit the configured podcast author homepage (`podcastAuthorUrl`) as `<atom:author>` (atom:name + atom:uri) in the site and category RSS channels, and include the author `url` in podcast episode page JSON-LD (#68).

### Fixed

- Drain Miniflare workerd raster test responses before unrelated async image work, and enable `MINIFLARE_ASSERT_BODIES_CONSUMED` so full gates catch unconsumed response bodies.

## 2.5.2 - 2026-10-18

### Added

- Add an optional HTTPS author homepage to versioned SEO settings, author JSON-LD and public author links. Keep identity/contact values owner-controlled and document the confirmed fields, channel artwork, sharing artwork and reviewed name correction in `docs/seo-content-checklist.md`.
- Expose per-production SEO overrides in metadata and the scoped API. Require explicit reviewed publication/correction to change the public snapshot; preserve omitted snapshot SEO and clear overrides only with an explicit empty object.

### Fixed

- Serve public R2 covers through finite, versioned, theme-aware WebP thumbnails with responsive image sizes. Match each approved centered artwork window, support valid large/nonsquare originals through native Images, and preserve original bytes, RSS/OG images and composed PNG exports.
- Cache reusable public HTML templates and artwork derivatives in the named Workers Cache entrypoint, parallelize SSR reads and purge after successful relevant writes. Keep the gateway/private APIs uncached, strip credentials before cache access and apply fresh CSP nonces after reading templates.
- Prevent Zod's eval capability probe from violating CSP without enabling unsafe-eval. Keep public CSS in the static entry for no-JavaScript rendering, and apply shell headers without mutating fetched asset headers.
- Bind `www.his.fm` to the Worker so HTTP/www requests use the canonical HTTPS redirect.
- Extend v2.5.1 storage reference protection to saved mention and production SEO references. Preserve the expanded URL/path extractor, report SEO references distinctly, fail closed when any reference-query batch is unsuccessful, and revalidate references before deletion.

### Deployment Notes

- No D1 migrations or dependency changes. Deployment adds the native `IMAGES` binding and the cache-enabled `PublicContent` entrypoint; the default gateway remains cache-disabled.
- Directory readiness requires an owner-supplied genuine 3000 x 3000 RGB JPEG/PNG channel cover, a separate 1200 x 630 sharing image, and saved identity/contact settings. Deployment does not populate production editorial settings or prove podcast-directory acceptance.
- Local workerd/browser checks do not establish native edge cache HIT/purge behavior or a Lighthouse score. Verify real DNS/TLS, Images output and cache headers after deployment; do not change production content solely for a purge test.

## 2.5.1 - 2026-10-17

### Fixed

- Count every image URL stored in site, category and episode SEO settings as a storage reference during inventory scans and orphan cleanup, including absolute `f.no.mt` CDN URLs and `/images` or `/media` path forms.

## 2.5.0 - 2026-10-17

The owner explicitly requested this minor release (Y+1). The comparison baseline is the deployed release v2.4.9.

### Added

- Server-render public page bodies with the shared React route tree, request-scoped published data, client hydration and revalidation. Keep headings, summaries, show notes and episode links readable without JavaScript; exclude drafts, transcripts and audit fields from public bootstrap data.
- Add authenticated episode and production `cover.png` endpoints and studio download controls. Return one 1600 x 1600 PNG using the selected theme, saved metadata and clean original without mutating content or media. Share artwork windows, title wrapping and typography with public/admin previews; enforce read scopes, saved-version checks, trusted sources, static-image limits and bounded rendering.
- Add dedicated podcast cover/contact settings and an explicit Person/Organization author choice, plus a web manifest and Apple touch icon using the existing identity.

### Changed

- Restore all eight themes' hero proportions, typography, decoration and cover compositions with self-hosted fonts. Preserve real programme metadata, centered artwork crops, clean source images and the unified public navigation identity.
- Align studio theme-card content and preview/download controls across desktop, tablet, phone and light/dark modes. Reduce Interval cover titles and align its footer metadata; add a fine outer border to Tidal Hours covers.

### Fixed

- Remove light seams around artwork, balance cover title spacing and keep primary-color hover actions inside their artwork. Preserve the requested raster font family when multiple static glyph families are loaded.
- Resolve RSS enclosure lengths from trusted R2 metadata, omit missing/non-audio/unsupported enclosures, normalize historical fractional durations, emit boolean explicit values and valid iTunes taxonomy, and escape description markup safely. Preserve omitted SEO fields in partial updates instead of resetting them to defaults.
- Return real public 404s, normalize trailing slashes before SSR, and revalidate public data after studio navigation. Add HSTS/CSP headers, responsive hero preloads and appropriate asset caching without claiming a new Lighthouse score.

### Deployment Notes

- No new D1 migrations relative to v2.4.9. Public routing now runs Worker-first without asset SPA fallback; deployment includes the Worker and its frame/font assets.
- Podcast directory submission still requires an owner-approved contact email and a verified 1400-3000px RGB JPEG/PNG cover. Finished-cover exports accept static sources up to 4 MiB and 4MP; local workerd validation is not certification of every production CPU or memory workload.

## 2.4.9 - 2026-10-17

### Changed

- Restored Worker coverage gates for `categories`, `episodes` and `production` while keeping other SEO shell modules excluded; client navigation now upserts `og:type`, canonical and Twitter tags instead of only updating existing nodes.
- Login and not-found client routes continue to clear stale JSON-LD before rendering shell pages.

### Fixed

- Regression tests lock RSS enclosure `type`/`length`, catalogue `category` URL sync, unified legacy slug resolution, version-guarded category alias deletes, and the absence of legacy category-id **301** redirects on feeds or catalogue queries.

## 2.4.8 - 2026-10-17

### Added

- Site-wide and per-resource **SEO** defaults with admin editing, Worker-rendered HTML head tags, JSON-LD, `robots.txt`, `sitemap.xml`, category RSS feeds, and client-side head updates on navigation.

### Changed

- Category renames preserve the full **alias chain** and reclaim alias IDs when renaming back; SEO overrides persist across renames.
- Legacy `/episodes/<slug>` resolves to the **earliest** published match; managed head tags are **replaced** (not duplicated); client navigation clears server JSON-LD; absolute audio URLs skip CDN prefixing; `/episodes?category=` filters the catalogue.

## 2.4.7 - 2026-10-17

### Added

- Public episode URLs at `/episodes/<category>/<slug>` with Worker-first routing, legacy `/episodes/<slug>` **301** redirects, and `category_id_aliases` so renamed category IDs keep old paths working.
- Unique `(category, slug)` on episodes; public and API lookup resolve category plus slug.

### Changed

- Migration **0016** ranks episode numbers jointly across episodes and unlinked productions in each category; linked productions sync from snapshots only when categories still match.
- Migration **0020** adds `episode_number_claims` with composite holder keys so a published snapshot and its production can claim different categories; productions and standalone episodes reserve `(category, episode_number)` in one transaction.
- Production and episode writes update claims only after the main row succeeds; published snapshots keep episode claims when draft production numbers diverge; category renames move claims and deleting an empty category clears inbound aliases.
- Legacy `/episodes/<slug>` redirects prefer published episodes even when the slug matches reserved SPA segments.
- Production create allocates episode numbers atomically against claims and `productions(category, episode_number)` with retry on conflict; manual duplicate numbers return **409**.
- OpenAPI episode create marks `episodeNumber` optional; admin brief mentions use `safeParse`; new production form no longer remounts when the suggested number loads; episode detail pages reset the meta description on leave.

## 2.4.6 - 2026-10-17

### Added

- Episode **mentions** on briefs and programmes: `{name, description, url?}` (max 50), edited in admin, copied to published snapshots, rendered on public pages, RSS show notes, JSON-LD `Thing` entries, and public `/api/episodes` JSON.
- Per-category **episode numbers** with studio display `栏目名 EP.NN`, unique `(category, episode_number)`, and optional explicit assignment on create.

### Changed

- Public catalogue, pages, RSS, JSON-LD, `llms.txt`, and `/api/episodes` no longer expose full **transcripts**; admin and Agent APIs retain them.

## 2.4.5 - 2026-10-17

### Changed

- Move **音色预览** from the bottom of **品牌外观** to its own studio sidebar entry at `/admin/voice-preview`, keeping Gemini and ElevenLabs reference playback unchanged.

## 2.4.4 - 2026-10-17

### Added

- Let owners rename category stable IDs through `PUT /api/agent/categories/:id` with optional `nextId`, updating episode foreign keys and production `category` fields atomically. The studio category editor exposes the ID field beside display metadata.
- Restore **音色预览** under **品牌外观**, pairing Gemini and ElevenLabs voices with the fixed comparison transcript. Play existing `reference/voices/*.wav` samples in-admin; show placeholders when ElevenLabs reference files are not uploaded yet (no in-site generation).

### Changed

- Seed new environments with category `manager-notes` (**主理人手札**) and `learning` (**每日手冲**). Existing deployments rename IDs and display names through the category API; episode copy and bumper text are edited through episode, production and bumper APIs.

## 2.4.3 - 2026-10-16

### Changed

- Polish the admin studio: denser cover and audio cards with progressive disclosure, aligned asset grids, quieter replace/unlink controls, and metadata behind compact info popovers. Increase shell padding to match sibling Basalt apps, remove container-level focus rings while keeping control focus styles, and show the signed-in author avatar from lizheng.blog on the sidebar footer.

### Added

- Delete standalone programmes and deletable productions from the library detail headers, reusing existing scoped delete APIs and publication/snapshot guards.

## 2.4.2 - 2026-10-16

### Added

- Accept `audio/mpeg` for production narration `PUT` uploads and `POST …/assets/audio/bind`, with MP3 magic/frame validation, duration from Xing/Info gapless metadata (including LAME/Lavc/Lavf encoder delay and padding at tag+21..23 when present) or a streaming MPEG-1/2/2.5 Layer III frame scan, immutable `productions/{id}/audio-<scriptVersion>-<uuid>.mp3` keys, and capabilities/OpenAPI/docs updates. Bumpers and generic storage uploads remain WAV-focused where unchanged.

## 2.4.1 - 2026-10-16

### Fixed

- Raise production narration limits to one hour (3600 seconds / 172,865,536 bytes) for manual `PUT` uploads, out-of-band R2 bind, brief `targetDurationSeconds`, and final-asset validation so ~38-minute WAV files bind successfully.

## 2.4.0 - 2026-10-16

The owner explicitly requested this minor release (Y+1). The comparison baseline is the deployed release v2.3.3, merged before release preparation.

### Changed

- Make his.fm a podcast CMS for external content-generation clients. Remove the embedded native agent, coordinator transport, task queues, provider settings and audio-generation endpoints without reintroducing compatibility paths. Retain scoped REST discovery, shared business controllers and manually uploaded media.
- Unify the programme library with cover/list views, explicit linked-snapshot deduplication, freely navigable production sections and stable-ID source detail pages. Preserve drafts and Markdown undo across navigation, compact studio controls and the shared accessible custom audio player.
- Organize token management by status and require revocation before list deletion, preserving delegation ancestry and authorization tombstones. Keep saved editorial prompts, including ordinary narration guidance, independent of retired execution code.
- Upgrade Basalt to 3.1.0, React/React DOM to 19.3.1, Lucide React to 1.57.0, Playwright to 1.64.1, and Vitest/coverage-v8 to 5.0.5. Replace Motion with native CSS and IntersectionObserver reveals, preserving reduced-motion and keyboard behavior. Remove the unused TypeSafe SDK and TypeBox with the retired runtime.

### Fixed

- Preserve v2.3.3's out-of-band R2 audio binding while applying the shared 1,800-second/86,465,536-byte WAV limits, explicit grants, script approval, reopening and optimistic-version checks. Retain original staging media on successful or failed binding and delete only newly created failed copies. Reject non-POST binding methods rather than falling through to audio detachment.
- Match browser assertions to rendered Basalt geometry and public Markdown semantics. Wait for the destination episode form during lazy navigation instead of filling the previous screen's identically labelled field. Bound isolated Vitest runtime concurrency without reducing coverage floors or timeouts.

### Validation

- Local unit coverage runs 278 web tests and 7 shared-contract tests; all four workspace coverage metrics exceed 95%. Strict type checking, warning-free lint, production build and staged-index checks are required before publication.
- Browser acceptance covers 57 scenarios across public pages, studio workflows, Markdown, themes, tokens, storage and custom playback. Local verification uses synthetic media and does not authorize production content changes or paid generation.

### Deployment Notes

- Apply migrations 0014 and 0015 before deploying: add token deletion tombstones, retain allowlisted media provenance, append missing narration guidance and retire operational runtime/generation tables. Preserve programme content, assets, approvals, publication audit and R2 bytes.
- The owner authorized permanent deletion of the production AgentHub Durable Object namespace. A production-only export tombstone performs the deletion; local state and unrelated remote resources remain untouched. Record a D1 Time Travel recovery bookmark before cutover. It does not restore deleted Durable Object data; recovery after this lifecycle transition uses a forward CMS deployment, not a Worker-only rollback.

## 2.3.3 - 2026-10-16

### Added

- Agent API `POST /productions/:id/assets/audio/bind` attaches mono 24 kHz PCM16 WAV files already uploaded to the `his-fm` R2 bucket (via the project `cf` CLI), for narration larger than the Worker `PUT` body limit. Staging keys under `uploads/` copy into immutable `productions/{id}/audio-<scriptVersion>-<uuid>.wav` keys; direct production keys bind in place. Duration limit is 3600 seconds.

## 2.3.2 - 2026-10-15

### Fixed

- Public episode 本期摘要 and 逐字稿 now render Markdown links through shared `ReadingText` and `formatReading` (HTTPS-only), so show-notes hyperlinks work instead of escaped plain text.

## 2.3.1 - 2026-10-15

### Added

- Allow `platform: "site"` publication confirmation so a ready production can promote its public episode snapshot without a WeChat or Xiaoyuzhou URL. External platforms still require validated HTTPS links.

## 2.3.0 - 2026-10-15

The owner explicitly requested this minor release (Y+1). It includes the unpublished 2.2.1 work; the comparison baseline is the deployed release v2.2.0.

### Added

- Add 39 explicit API scopes with reader, editor, coordinator and owner presets, individual grant selection and acknowledgement of high-risk permissions. Ordinary REST clients can use scoped bearer tokens without Frogie or station enrollment.
- Expose scoped production, episode, category, prompt, appearance, bumper, storage, settings, token and task operations through shared business controllers. Keep discovery, OpenAPI, capability projections and REST-first onboarding aligned with the implemented validators.
- Add validated immutable manual WAV uploads, cover/audio detachment, publication correction and withdrawal, and independent episode featured metadata. Publication changes preserve append-only audit events and versioned episode snapshots.
- Add stable-ID editorial categories with private prompts and a centralized Prompts page for global policy, sixteen named runtime/stage prompts, category prompts and narration style.

### Security

- Require explicit nonempty token grants; delegated tokens cannot exceed the issuer's current scopes or expiration. Fence issuance against concurrent revocation and revoke descendants with their parent.
- Keep approval and reopening separate. Scope reads independently from writes, return minimal acknowledgements to write-only callers, and omit unauthorized prompts, publications and other private metadata.
- Carry the original task principal through runtime operations and speech jobs. Revalidate live origin/executor grants, expiry, station leases and captured authority at reads and atomic writes; fail closed for legacy records without an authorized principal.
- Authorize native command reads, cached preparation, recovery and shared-history compaction before model use. Agent-origin native tasks require tasks:submit, tasks:manage and prompts:read, plus productions:read for production context; audio also requires audio:generate. Shared coordinator/resident history is not isolated by token.

### Changed

- Move role definitions, all sixteen prompt defaults, channel policy and narration style into Frogie Markdown. Preserve existing D1 edits, category settings and immutable task/job snapshots.
- Run resident conversations through `@frogie/core/host`, which owns Pi Durable integration, context compaction and execution diagnostics. his.fm retains Jev scheduling, website tools, approvals, speech execution and transport receipts.
- Install the compiled Frogie 0.5.0 package from the tracked `vendor/` artifact, independently of a neighboring checkout. Require Node 26 or newer.
- Store new execution state in `frogie.sqlite`, preserving `pi.sqlite` and existing transport history. Initial adoption checks for unfinished legacy commands and pending events; read-only debugging reports the new Host's tool diagnostics.
- Merge dependency maintenance updates, including Vite 8.3.4, Vitest 5.0.4, Playwright 1.64.0 and Zod 4.6.7, while retaining the compiled Frogie integration. Pin shared CI and release workflows to base-ci v2026.9.

### Fixed

- Isolate native runtime effect identities, recover durable context compaction and report safe speech failure reasons without exposing provider credentials.
- Preserve workspace-local dependency resolution in staged quality snapshots and verify that unstaged helper changes cannot alter the committed gate.
- Prevent the studio's light loading flash and improve compact prompt controls and tablet layouts.

### Validation

- The merged dependency graph passes 487 unit tests across web (348), native agent (126) and contracts (13); all four coverage metrics exceed 95% in every workspace. Strict lint, type checking, production build and staged-gate rejection probes pass.
- Two focused mocked browser scenarios verify token presets, explicit grants and high-risk acknowledgement before the dependency merge. Full browser acceptance and authenticated production business workflows are not claimed by this release.

### Deployment Notes

- Apply migrations 0010 through 0013 before deploying the Worker: categories and episode references, centralized prompts, token scopes, and episode versions. No mock episodes, local media or private native configuration are copied into production.
- Migration 0012 revokes every existing website token. Issue explicit replacement grants and enroll the updated production coordinator again before native tasks or audio can run.
- Native histories remain shared, so tasks:manage is a high-trust grant, not a per-token isolation boundary. Plain REST access does not require this grant unless invoking those native workflows.
- Credentials remain write-only; immutable IDs, audit records and receipts are not arbitrary CRUD fields. Publication APIs maintain website publication records and do not publish to external platforms. Authenticated production acceptance awaits a newly issued owner token; no paid generation is included in release verification.

## 2.2.0 - 2026-10-05

The owner explicitly requested this minor release (Y+1).

### Added

- Split studio configuration into Brand Appearance, AI Settings, Connections, Narration and Bumpers. Keep provider credentials in the native user's private config; authenticated settings responses expose only key presence and allowlisted model parameters.
- Add ElevenLabs `eleven_v4` alongside Gemini `gemini-3.8-flash-tts`. Dedicated speech conversations run a bounded local Node script, checkpoint content-addressed WAVs and return scoped website upload receipts.
- Group same-script voice comparisons into Charon/George, Aoede/Sarah and Orus/Liam pairs, with Gemini on the left and ElevenLabs on the right. Add provider SVG marks, distinct theme-aware card tints and aligned card, player and action rows.
- Add named intro/outro WAV libraries with independent per-production selection; narration still defaults to no bumpers.
- Add local combined development, runtime inspection and debugging commands.

### Changed

- Remove Worker-side TTS calls, the Gemini secret binding and AudioWorkflow. The website retains approval checks, immutable job snapshots, fenced uploads, transactional attachment and optional WAV composition; the enrolled native coordinator executes speech.
- Require immutable owner-scoped assignments, inspected execution evidence and successful website receipts before the coordinator accepts delegated outcomes. Preserve exact command context across recovery and prevent prior task restrictions from leaking into unrelated assignments.
- Keep the coordinator in a compact, collapsible Basalt Dock with persistent drafts/connections, horizontal role cards, safe copy actions and a message composer that grows from three to five lines before scrolling.

### Fixed

- Merge optimistic chat messages with their canonical echoes instead of rendering duplicate bubbles.
- Restore Basalt control typography and enforce accessible provider-card contrast in both themes.
- Make paired provider cards equal-height without forcing fixed content heights or breaking mobile grouping.

### Validation

- The staged gate runs all web, native-agent and shared-contract tests with all four coverage floors at 95%, plus warning-free lint and strict type checking.
- Focused Chrome checks cover equal-height cards, desktop/tablet/mobile pairing, SVG marks, contrast, playback coordination, failed preview recovery and fixed comparison style without modifying studio defaults.
- Real local native conversations delivered three new ElevenLabs benchmark samples (19.04 s, 19.68 s and 19.60 s). Their fixed script/style matches verified Gemini reference WAVs (16.76 s, 18.60 s and 19.72 s); browser decoding and stored durations agree.

### Deployment Notes

- Migration `0009_native_speech.sql` creates speech-job and bumper tables before the new Worker is deployed. No mock content or local media is imported into production.
- Production audio requires an independently enrolled, connected Prod coordinator with the current native runtime and private provider config. Local tokens, jobs and example WAVs are not copied into production by this release.
- The owner's configured ElevenLabs library voice requires a paid account; the comparison voices were verified separately. Key presence does not guarantee voice access. Gemini API connectivity was unavailable during the final comparison run, so existing verified references were reused rather than reported as newly generated.

## 2.1.0 - 2026-10-03

The owner explicitly requested this minor release (Y+1).

### Added

- Add a resident local Pi Durable coordinator with `gpt-6-astra/high`, `gpt-6.1-sol` execution conversations, and local Jev batched routing bounded to 16 KiB. Persist conversations, task results, command IDs and transport receipts across restart.
- Integrate ambient coordinator chat beside the existing studio editor. Typed page/field/draft/selection context replaces manual prompt copying; no screen capture, DOM scraping, activation control or page-awareness banner is introduced.
- Add an authenticated AgentHub Durable Object with outbound machine WebSockets, explicit owner station enrollment, connection fencing, durable message/operation receipts, heartbeat renewal, cancellation acknowledgement and browser backpressure.
- Add shared protocol schemas and dedicated runtime tests with independent 95% coverage floors; include all workspaces in root quality commands and CI artifacts.

### Changed

- Replace legacy machine REST mutations with typed, idempotent runtime operations while preserving human-only approval, reopening and real platform publication.
- Assign persistent source IDs, preserve per-stage drafts and undo, merge clean external changes, and reject stale draft proposals without overwriting local edits.
- Keep Local/Prod browser switching isolated from runtime identities; add a fixed production WebSocket proxy with exclusive upgrade routing and process-only Access credentials.
- Recover queued audio Workflow dispatches using the original job ID; distinguish a cancellation request from confirmed stopped work.

### Validation

- Local checks pass 264 web tests, 53 agent tests and 2 protocol tests, with every workspace above all four 95% coverage floors. Strict lint/types, build, deployment dry-run, frozen installation and index-snapshot gate checks pass.
- All nine agent browser journeys pass. The final 37-case browser run has 36 first-pass successes; the CDN-dependent theme image test passes its isolated rerun after an image timeout.
- Real local models complete writer -> independent reviewer -> coordinator acceptance -> versioned intent write. Browser draft rewriting leaves the canonical version unchanged; restart preserves root/reviewer identities and receipts.
- Production acceptance is performed after release deployment; local evidence does not claim production or paid-audio verification.

### Known Boundaries

- The full design's private R2 artifact catalogue, large-content chunk API and deterministic rich-Markdown-to-speech renderer are not part of this release. Paid audio and actual destination-platform publication are not exercised by release acceptance.

## 2.0.5 - 2026-10-03

### Changed

- Reorganize the repository as npm workspaces: `apps/web` owns the React app, Worker, migrations and tests; reserve `packages/agent` with only a tracked placeholder.
- Keep the release version and lockfile at the repository root. Update source imports, archived-font paths, local scripts, staged quality checks and coverage artifacts for the new application directory.
- Migrate development, builds, D1 operations and deployment to the pinned cf CLI and Cloudflare Vite beta; adopt base-ci v2026.8 without any direct or transitive Wrangler dependency.
- Preserve and byte-verify local D1/R2/workflow state in `apps/web/.cloudflare/state`, remove the legacy directory, and keep emulator caches inside `.cloudflare/cache`.
- Deploy the workspace through the release-only shared workflow, with exact local CLI version checks and production version/revision verification.
- Remove disposable local diagnostics and organize the standalone voice-comparison utility under `scripts/voice-comparison`.

### Validation

- 201 unit tests pass with all four coverage metrics above 95%; strict lint, type checking, production build, cf deployment dry-run and staged-gate failure probes pass at the new paths.

## 2.0.4 - 2026-10-01

### Changed

- Upgrade the Cloudflare Vite plugin to 1.62.3, Wrangler to 4.145.0 and Miniflare to 5.20260930.0-alpha; keep the deployment toolchain aligned and remove the obsolete worker discriminator from emulator fixtures.
- Upgrade Vite to 8.3.1, Vitest and its coverage provider to 5.0.3, Biome to 2.5.15 and Node types to 26.6.3.
- Update CodeMirror state/view, Lezer highlighting and the React editor wrapper, plus Lucide React 1.49.0, Marked 18.0.14 and Motion 13.4.6.

### Security

- Resolve all ten Undici advisories tracked in #11 through the upstream Cloudflare dependency on Undici 7.29.1, without a cross-major override.

### Validation

- 195 unit tests and 28 Chrome scenarios passed. Statement, branch, function and line coverage are 99.17%, 96.96%, 99.60% and 99.77%; strict lint, type checking, reproducible npm installation, production build and staged-gate failure probes passed.
- The owner accepted the local Caddy/Chrome build before publication. All 15 dependency issues (#1 through #15) are addressed by the resolving commits.

## 2.0.3 - 2026-09-26

### Added

- Eight public visual directions with the shared Open Interval identity and typography. The owner can preview and apply a theme in `/admin/appearance`; versioned saves detect concurrent edits, while public previews remain read-only.
- Archived identity studies, responsive R2 artwork, downloadable vector logos and an independent cover frame. Fonts ship with the application as fingerprinted same-origin assets.
- Finished-cover PNG downloads in the production studio, composing the clean original with the brand frame and actual episode number without uploading or changing the source.

### Changed

- Generated, uploaded and stored covers remain clean originals without text, logos, borders or overlays. Public pages and studio previews display the complete source image; only finished-cover downloads add branding.
- Unify long-form studio fields in the shared CodeMirror Markdown editor, preserving source text and undo history across previews. Compact navigation and URL-addressable source details keep the brief draft mounted and the studio within one main scroll region.
- D1 migration `0006_appearance.sql` initializes the persistent website appearance. Release deployment applies this schema migration before the Worker update and does not seed mock content.

### Fixed

- Render the canonical header and footer logos as inline SVG paths, removing the dependency on external SVG fragment loading.
- Replace incomplete R2 font URLs with bundled WOFF2 assets delivered atomically with the website, resolving the reported font 404s.

### Validation

- 195 unit tests passed; statement, branch, function and line coverage exceed 95%. Strict lint, type checking, production build and the normal staged commit gate passed.
- Seven focused Chrome scenarios passed, including all eight themes on desktop and phone, owner preview/apply, save failures and conflicts, public browsing and finished-cover PNG export without source mutations.
- All 42 identity artwork objects match archived SHA-256 digests and expected CDN content types, immutable cache policy and CORS headers. The production origin also passes its CORS check. All 102 bundled font sources match their emitted files or inline CSS data.

## 2.0.2 - 2026-09-26

### Fixed

- Replace the undersized 1536×1024 homepage and About artwork with a native 3504×2336 Sunburst reference-image edit, preserving the approved composition and archiving the original, prompt and generation metadata.
- Serve responsive WebP derivatives through immutable R2/CDN keys. Mobile crops retain the person's golden-ratio placement; source selection accounts for cover height and display pixel density.

### Validation

- Chrome and WebKit verified native source coverage, layout and image selection on 14/16-inch MacBook Retina, phone 3× and tablet displays for both pages. All four CDN derivatives match their archived SHA-256 digests.
- 183 unit tests and three public browser scenarios passed; all four coverage metrics exceed 95%. Strict lint, type checking, production build and the staged commit gate passed.

## 2.0.1 - 2026-09-26

### Added

- Owner-only R2 resource management at `/admin/storage`: paginated inventory, storage totals, image/audio/video filters, reference reasons, search, size/date sorting, previews and CDN-link copying in local and production environments.
- Confirmed, bounded cleanup of unused media, with fresh reference/version checks, per-file outcomes and actual reclaimed bytes. Brand assets, current episode/production/channel references, active audio jobs, bumper snapshots and uploads younger than 24 hours remain protected.
- Authenticated streaming previews with byte-range support for audio/video seeking. Partial scans disable cleanup; interrupted batches preserve known results and require rescanning. Scan and cleanup requests retain their original environment.

### Validation

- 183 unit tests, 21 Chrome scenarios and three focused WebKit scenarios passed. Statement, branch, function and line coverage exceed 95%; strict lint, type checking, production build and the normal staged commit gate passed.
- Integration tests exercise real Miniflare R2 pagination, newly attached references, replaced/missing objects, individual deletion failures, owner authorization, same-origin writes and media range responses. Existing production objects are not destructive test fixtures.

## 2.0.0 - 2026-09-25

### Added

- Private channel positioning at `/admin/channel`, initialized from the owner's editorial principles and editable with a Tiptap document editor, Chinese reading typography, formatting toolbar, outline, undo/redo and Markdown export.
- Environment-scoped browser drafts, keyboard saving and explicit version-conflict review. Failed saves, temporarily empty documents and oversized drafts remain recoverable.
- Authenticated, read-only `/api/agent/channel`, with discovery links, OpenAPI and Hermes instructions describing channel positioning as the highest editorial authority, followed by episode intent and source material.

### Changed

- All four production prompts include the latest saved channel profile and version. Copying an agent task refreshes its prompt; channel edits affect subsequent tasks without rewriting productions or revoking approvals.
- Internal positioning remains outside public discovery and client bundles. Agents cannot edit it or use editorial text to obtain approval/publication permissions.
- D1 migration `0005_channel.sql` adds the singleton versioned channel profile. This database-schema change advances the major version under the project release policy; release deployment applies the migration before the Worker update.

### Validation

- 173 unit tests, 18 Chrome scenarios and three focused WebKit scenarios passed. Statement, branch, function and line coverage exceed 95%; strict lint, type checking and production build passed.
- Real local saves, formatting, undo/redo, draft recovery, conflicts, mobile layouts and both themes were exercised. API tests cover owner writes, agent read-only access, private content and fresh prompts. Production acceptance is recorded with the release after deployment.

## 1.3.0 - 2026-09-25

### Added

- Public agent entrypoint, RFC 9727 API catalog, OpenAPI 3.1 contract, Hermes onboarding instructions and an `llms.txt` discovery index.
- Authenticated identity and capability endpoints for available voices, stage permissions, submission actions and blocking reasons.
- Environment-aware Hermes connection instructions and documentation links in studio settings.

### Fixed

- The advertised `/api/agent` URL no longer returns 404. Discovery paths reach the Worker instead of the SPA fallback.
- Use `HISFM_AGENT_TOKEN` consistently, accept case-insensitive Bearer schemes and return discovery links, structured errors and authentication challenges.

### Validation

- 172 unit tests and 15 browser scenarios passed; all four L1 coverage metrics exceed 95%. Strict lint, type checking and production build passed.
- Worker integration tests cover discovery, bearer authentication, CRUD, version conflicts, stage review boundaries, prompts, cover uploads, audio dispatch and token revocation. Production acceptance is recorded with the release after deployment.

## 1.2.1 - 2026-09-25

### Fixed

- Match admin browser chrome and safe-area backgrounds to the current Basalt theme; restore the public brand color when navigating out of the studio.
- Classify bounded Gemini errors into safe region, billing, key, voice, parameter and quota explanations instead of discarding every provider error detail.

### Validation

- 169 unit tests passed; all four L1 coverage metrics exceed 95%. Strict lint, type checking and production build passed.
- Chrome verified mobile navigation and theme persistence. Focused WebKit checks verified light/dark colors, reload, public/admin navigation and system-theme changes.
- Default Kore previews succeeded both locally and in production. The separately reported HTTP 400 is not claimed resolved without its failing inputs.

## 1.2.0 - 2026-09-25

### Added

- Thirty Gemini prebuilt voices with Chinese descriptions, editable speaking style and optional short cloud previews in studio settings and each audio generation.
- Owner-only preview API with validated WAV output, immutable R2 storage and content-addressed reuse through the media CDN.
- Per-generation voice/style snapshots independent of studio defaults, with optional intro/outro composition.

### Changed

- Generate approved-script narration without requiring intro/outro uploads; show the chosen voice and bumper inclusion on completed audio.
- Preserve queued job settings when redispatching and keep durable synthesis, assembly and attachment checkpoints.

### Fixed

- Bound long voice menus to the mobile viewport and hide stale previews after input changes.
- Separate application routing from the browser bootstrap to prevent duplicate React roots during Vite refresh.

### Validation

- 168 unit tests and 15 browser scenarios passed; statement, branch, function and line coverage all exceed 95%.
- Strict lint, type checking and production build passed. Live provider verification is recorded separately after deployment.

## 1.1.0 - 2026-09-25

### Added

- Five freely navigable production stages with green completion markers, bottom completion actions and explicit reopening for local agent revisions.
- Ready-to-copy local agent tasks with the selected environment, production ID, API instructions and saved source/intent context.
- Private xray-style Chinese long-form review typography, safe Markdown rendering and content-sized editing fields.

### Changed

- Owner brief and script completion save content and transition atomically, without a separate editorial submission step.
- Earlier edits revoke dependent confirmations while preserving existing scripts, media and publication history; agent permission boundaries remain unchanged.
- Show one production stage at a time, with separate cover/copy/audio tasks, clear execution locations and mobile layouts without nested text scrolling.

### Validation

- 162 unit tests and 14 browser scenarios passed; all four L1 coverage metrics exceed 95%.
- Chrome and WebKit verified private fonts, mobile reading, growing text fields and light/dark presentation.

## 1.0.0 - 2026-09-25

### Added

- AI podcast production studio: source material and editorial intent, versioned manuscripts, explicit human brief/script/final approvals, feedback history, parallel artwork/description/audio preparation and manual WeChat/Xiaoyuzhou publication records.
- Expiring, revocable Hermes bearer tokens with separate agent permissions; optimistic concurrency and protected public episode snapshots.
- Durable Gemini 3.8 Flash TTS workflow with immutable script/settings snapshots, streamed intro/narration/outro WAV assembly, R2 storage and atomic replay-safe completion.
- Six original Mandarin voice references in the Basalt studio, served through `f.no.mt`, with one-at-a-time playback and direct voice selection.
- Development-only Local / Production switch using a fixed-origin proxy and the editor's Cloudflare Access identity, without exposing credentials to the browser.
- Explicit, idempotent import of the existing first episode into local and production drafts; materials remain unapproved and unpublished.
- Deterministic his.fm cover framing and clean rich/plain publication copy formats.

### Changed

- Added production, agent-token, settings and audio-job database structures. The expanded schema and authentication surface move this release to 1.0.0 under the project versioning policy.
- Release deployment now uses Vite's generated Worker configuration, with exact version/revision verification after deployment.

### Fixed

- Unified the public page canvas, Safari toolbar color and safe-area insets; reframed mobile hero artwork around the subject at the golden section without text overlap.
- Moved the header's green brand dot into `his.fm` and replaced font-based decorative stars with consistent SVG artwork on desktop and iOS.

### Requirements

- The full audio workflow requires a configured Gemini Worker secret and real 24 kHz mono PCM16 intro/outro clips. The imported episode has written materials; a complete episode recording has not been generated.

## 0.1.0 - 2026-09-25

### Added

- Public Chinese podcast website and Cloudflare Access-protected Basalt studio.
- Local-only preview data, D1 episode CRUD, R2 media delivery at `f.no.mt`, and verified L1 quality gates.

- Release-driven CI/CD on nocoo/base-ci `v2026.7`: CI quality gate (typecheck, lint, unit tests with 95% coverage floors, secret and dependency scans, build, workflow lint) and a Release workflow that proves the release tag against passing main CI, applies D1 schema migrations, deploys the production Worker and verifies `/api/live` version and revision (`docs/ci-cd.md`).
