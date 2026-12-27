# Public rendering and podcast discovery

Public HTML is rendered in the Worker using the same React route tree as the
browser. Published episodes, public categories, appearance and site SEO form a
request-scoped bootstrap snapshot. The browser hydrates that snapshot and
revalidates public API data on mount; returning from the studio must not reuse a
stale snapshot indefinitely. Transcripts, drafts and settings audit fields are
not included in the bootstrap. Markdown uses the existing safe public renderer.

All requests run through the Worker before assets. Static assets have no SPA
fallback; the Worker explicitly serves studio shells and renders public 404s
with `noindex`. Local Vite module paths pass through unchanged. Public trailing
slashes redirect to canonical paths. HTTP apex and www requests redirect to
HTTPS apex. Production configuration binds both `his.fm` and `www.his.fm` to the
Worker; verify both DNS and TLS after deployment before calling the redirect live.

HTTPS responses include HSTS. All responses have baseline CSP directives for
base URLs, objects and framing; production public HTML additionally restricts
scripts to same-origin sources and nonce-bearing scripts. Inline bootstrap JSON
escapes HTML delimiters. Development retains Vite's script execution behavior.
The browser configures Zod's jitless mode before dynamically importing schemas:
even a caught `Function()` capability probe creates a CSP violation. Public
stylesheets remain in the static entry so no-JavaScript pages retain their layout.

The uncached gateway normalizes canonical URLs and strips request credentials
and conditional headers before invoking the named `PublicContent` entrypoint.
Native Workers Cache stores only successful public HTML templates and canonical
RSS feeds (24 hours internal `s-maxage=86400`), and versioned artwork
derivatives (one year `immutable`, surviving deployments via top-level
`crossVersionCache` with an independent `_hisfm_t` render revision while HTML
and RSS stay build-isolated via `_hisfm_r`). Each HTML delivery gets a fresh
CSP nonce after the cache read and uses downstream `private, no-cache`; outer
RSS uses `public, max-age=300, s-maxage=300, stale-while-revalidate=600`, and
`304` responses preserve their `Cache-Control` and `ETag` validators.
Admin/API/authentication responses never enter this cache; unknown queries
bypass it. Public-affecting mutations (published episodes, publications,
categories, SEO and appearance — never draft production edits or prompt slots)
issue tag-scoped purges (`public-html`, `public-feed`, and per-episode thumbnail
tags on edit/withdrawal/deletion) with bounded retry and a generation-fenced D1
pending-purge queue replayed on later writes, daily Cron and
`POST /{admin,agent}/cache/purge`. A purge failure is logged and exposed as
`X-Public-Cache: invalidation-failed`; it does not falsely report that an
already committed content write failed.

Published R2 cover images use finite responsive WebP candidates at 240, 480 and
960 pixels (default fallback `480.webp`). The theme and saved episode version are part of the URL.
Native Images crops to the same centered, bleed-adjusted artwork window as the
frontend, so rectangular originals are not undersampled by `object-fit: cover`.
It streams the original without modifying R2 or adding text/frames. Sources above
the native 20 MB input bound or failed transformations temporarily redirect to
their validated original with `no-store`; they are not cached as successful WebP.
The separate 4 MiB / 4MP guards on composed PNG export do not apply to this native
transformation path. Existing small seed WebPs and external images retain their
original URLs. Lazy loading remains enabled outside the detail artwork.

The home page preloads responsive hero variants using the same source sets,
media queries and size calculation as the visible picture. Fingerprinted hero
assets are immutable; replaceable media keeps bounded cache lifetimes. Re-measure
mobile Lighthouse after deployment rather than treating preload as a score claim.
The manifest and Apple touch icon reuse the existing identity.

## Programme landing pages and indexing

`/episodes?category={id}` is an independent programme landing page with a stable
self-canonical URL, the category name as its H1, a public introduction from its
SEO description, and a direct category RSS link. An unset description uses the
shared catalogue fallback, never private editorial prompts. Category navigation
uses real router links, preserves theme previews and participates in browser
history without introducing new URL paths. On valid `/episodes` catalogues,
out-of-bounds or invalid `page` query parameters 301-redirect to canonical page
1 (`/episodes` or `/episodes?category={id}`), while nonexistent or empty
categories continue to return HTTP `404`.

The shared catalogue resolver uses the number of published, non-future records
in the selected category, independently of local text search. Empty catalogues
emit `noindex, follow` and leave the sitemap; they become eligible automatically
when a public record appears unless an explicit SEO override still blocks
indexing. A record can have useful public notes before its audio is ready, so
audio availability is not the criterion. Client loading or fetch failures must
not be mistaken for an empty collection or overwrite the server's metadata.

`robots.txt` keeps crawlers out of `/admin`, `/login` and `/api/`. The sitemap includes only currently indexable canonical pages, respecting
resolved site, category and episode `noindex` settings. Drafts, future episodes,
empty categories and explicitly excluded pages are omitted. Category indexing
and individual episode indexing remain separate decisions; hiding a category
landing page from search does not hide its publicly indexable episodes.

Editorial title and notes improvements use existing versioned content/SEO
workflows. Do not derive search headlines from truncated summaries, change
stable slugs for SEO, publish private transcripts, or invent listening points.
Google still decides whether to index eligible pages; deployment and crawl
requests do not guarantee inclusion.

## Share and podcast artwork

Non-episode pages use the configured site sharing image, falling back to
`/brand/share.jpg` when `defaultOgImageUrl` is empty or absent. The committed
1200 x 630 JPEG is theme-independent Stillwood branding: paper texture, a thin
frame and the his.fm wordmark, without episode copy. Existing site-wide and
page-specific image overrides remain effective on these pages. Clearing
`defaultOgImageUrl` is valid and restores the code fallback without changing
other saved settings.

Episode pages use `/episodes/{encoded-id}/share.jpg` for both `og:image` and
`twitter:image`. An explicit episode SEO `ogImageUrl` wins; site image overrides,
site defaults and the source cover URL do not replace the per-episode image.
The stable record ID is URL-encoded independently of the public category/slug
page URL. This 1200 x 630 JPEG cover-crops the clean original full-bleed with a
theme-independent Stillwood frame and wordmark. It has no title, title panel,
episode number or category copy.

Both site and category RSS feeds include an `itunes:image` on every emitted
item, pointing to `/episodes/{encoded-id}/art.jpg`. The default 1400 x 1400 JPEG
uses the current site theme's complete framed cover composition, including the
real title, episode number and category. Originals are expected to be 1400 square;
smaller 1024px originals still upscale gracefully. Larger originals are read automatically, with composition
and effective detail capped at 1600 square. `?size=N` accepts 1400–3000; outputs
above 1600 are upscaled JPEGs rather than additional native-resolution detail. Item
artwork is independent of episode social-image overrides and channel artwork.
The channel uses the configured `podcastCoverUrl`; an empty value falls back to
the committed 3000 x 3000 `/brand/podcast.jpg`, not the landscape sharing image.
Installed-app icons come from the approved archived channel cover instead, so they
stay independent of both this fallback and the website theme; see `docs/appearance.md`.

The public episode JPEG endpoints serve published, non-future episodes only.
Stable record-ID URLs resolve to versioned URLs (`art.jpg?v=<hash>`, optionally
with `&size=N`, and `share.jpg?v=<hash>`) backed by immutable generated R2 objects.
Publication, republication, published standalone episode saves, category renames
and website-theme changes warm the linked published episode's current keys
(draft uploads do not pregenerate artwork, and batch warming runs best-effort). Square-art versions
follow relevant metadata and website-theme changes; landscape sharing remains
theme-independent. Cache misses render and store generated outputs. Storage
cleanup protects current generated versions and may reclaim superseded versions
subject to its safety rules. These routes do not enter the named public-content
cache or the responsive WebP-thumbnail cache. These sRGB JPEG derivatives have no
alpha or embedded ICC profile and never overwrite clean originals or saved publication
snapshots. Static brand assets are committed with their reproducible generation
script. These code defaults do not rewrite saved or live SEO settings.

Episode JPEG endpoints support HEAD, conditional requests and byte ranges through
the shared R2 media streamer. Partial responses bypass the full-object edge cache.
Cold renders share in-flight work for identical keys and serialize distinct keys,
with at most eight pending keys per isolate; overload remains a retryable 503.

## Studio social previews

The standalone episode editor, linked episode snapshot, production publication
panel and homepage SEO settings include a live platform selector for X/Twitter,
Facebook, LinkedIn, WeChat chat, Slack, Discord, iMessage and Telegram. These are
responsive CSS approximations, not embedded platform renderers or crawler checks.
Landscape cards use the resolved sharing image; WeChat center-crops that same
image to a square thumbnail. Platform-specific widths, line clamps, colors and
image placement simulate common presentations, but actual apps may crop,
truncate, omit descriptions or cache old data differently. WeChat may also need
publisher-side JS-SDK configuration; this preview does not implement it.

Episode metadata reuses `projectPublicEpisode` and its shared `seo-resolve` chain,
defaulting to the episode title with the site suffix and summary-only description,
with site and episode overrides, canonical category/slug URL and stable record-ID
`share.jpg` URL. Homepage previews call
`resolveSiteDefaults`. The expandable metadata section shows the exact resolved
title, description, URL, image, Twitter card type and robots value. Public HTML
also emits `og:site_name` and `og:locale` from configured site SEO settings.
Local previews use the current origin; selecting production data uses `https://his.fm`.

Editor text follows unsaved edits without saving them. Images load only for a
saved, already-published, non-future snapshot whose cover and image override are
unchanged; drafts, changed images and future publications show an explicit
placeholder without requesting their public image endpoint. Homepage images also
wait until their resolved URL matches the saved settings. Failed image loads show
an unavailable state, never a substitute original cover. This is not proof that a
platform crawler can access or has refreshed the image.

Image failures offer an explicit retry of the same resolved URL without a page
reload or draft loss; unpublished images remain blocked. Episode previews wait
for successful category and site metadata reads, and expose read failures with
retry rather than displaying a category ID as if it were the public label.

The production panel finds linked snapshots only by `sourceProductionId`. When a
snapshot exists it previews that snapshot, not a newer production revision; a
clear notice distinguishes the two. Before first publication it projects the
currently saved production as a draft, without loading a public image or claiming
publication. None of these previews publishes content, changes approval state,
uploads media or posts to an external platform.

## Podcast launch requirements

The site and category feeds use published episodes with real, positive-length
MP3 audio objects in the configured R2 bucket. WAV uploads remain playable on the
website but are omitted from directory RSS: Apple accepts MP3/AAC for RSS, not
the WAV formats accepted by its separate subscriber-upload workflow. The CMS
currently accepts MP3/WAV uploads; it does not transcode audio or accept AAC.
Only configured CDN URLs and local
`/media/` URLs can resolve to those objects. Unknown external hosts are not
fetched. Entries without usable audio are omitted; preview content is not a
podcast enclosure. Durations use rounded positive stored seconds, including
historical fractional values; file size is never used to infer duration.

The versioned SEO settings expose:

- `podcastCoverUrl`: an optional custom JPEG/PNG URL, independent of the Open Graph image.
- `podcastOwnerEmail`: the explicitly approved public contact email.
- `podcastAuthorType`: `Person` or `Organization`, defaulting to `Organization`.
- `podcastAuthorUrl`: an optional owner-confirmed HTTPS homepage, defaulting empty.

Empty saved cover/email values remain empty. RSS resolves an empty cover to the
brand square; it never invents an owner email. URL validation does not prove
custom artwork dimensions or color space. Before directory submission, inspect
the actual channel and item images: square, 1400-3000 pixels, JPEG/PNG, RGB.
The source 768px WebP and archived 1024px originals are not directory artwork by
themselves; use the generated JPEG derivatives rather than those source URLs.
Do not invent an email or change the author identity on behalf of the owner.

RSS emits boolean explicit values, owner metadata when configured, an
`atom:author` URI when `podcastAuthorUrl` is set, byte lengths from R2 metadata
and standard iTunes channel taxonomy. Submission acceptance
still requires live endpoint and platform validation after deployment. The
1200 x 630 Open Graph image is separate from the square podcast cover.
See [the owner content checklist](seo-content-checklist.md) for confirmed values,
artwork delivery requirements, per-production SEO and the versioned correction
path. Deployment alone does not populate these production settings.

## Feed identity and delivery

RSS channel artwork is controlled by `/admin/seo` `podcastCoverUrl`; homepage
sharing uses `defaultOgImageUrl` unless an explicit site image override wins.
The approved Stillwood image adoption is recorded in
`artwork/show-stillwood-20261022/publication.json`, not runtime URL constants.

The Podcasting 2.0 namespace includes a channel UUIDv5 `podcast:guid` and
`podcast:locked=no` (no new restriction on directory imports). The main seed is
the immutable `his.fm/feed.xml`; category seeds use their stored initial
`rss_identity`, preserved by category renames. These are assignment seeds, not
current URLs: retain them if the hostname or feed routes change in the future.
Migration 0024 preserves existing item GUID URL strings. New episodes use opaque
record-ID URNs; corrections to titles, slugs or categories never change them.

Items inherit configured `itunes:explicit`. Descriptions use supported escaped
HTML in CDATA, cap escaped summaries at 8,000 characters and keep complete mention
entries within 10,000 characters, linking to full public notes. Transcripts stay
private: the owner explicitly declined `podcast:transcript`, a recommended but
optional element. No new transcript endpoint is exposed.

RSS reads a narrow published-only D1 projection without transcripts or show notes,
using persisted D1 audio byte lengths and MIME types (`audio_size_bytes`,
`audio_mime_type`, `audio_meta_url`) for immutable R2 keys and falling back to
R2 `HEAD` only when metadata is absent, URL-mismatched or mutable.
Canonical feeds share the `PublicContent` 24-hour internal cache and tag-scoped
mutation purge, while serving outer `max-age=300, s-maxage=300, stale-while-revalidate=600`
headers. The gateway strips credentials and conditional headers before the cache
lookup; it applies content-derived ETags, conditional 304 responses (preserving
`Cache-Control`) and bodyless HEAD afterward. Query variants bypass the native
cache. Local tests do not establish native edge HIT/purge behavior; verify that
separately after deployment.

References:

- https://podcasters.apple.com/support/823-podcast-requirements
- https://podcasters.apple.com/support/893-audio-requirements
- https://podcasters.apple.com/support/1691-apple-podcasts-categories
- https://providersupport.spotify.com/article/podcast-delivery-specification-1-9
- https://support.spotify.com/us/creators/article/adding-your-email-address-to-your-rss-feed/
