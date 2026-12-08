# his.fm

Podcast CMS served by one React/Vite/TypeScript Cloudflare Worker (`apps/web`) with shared validators (`packages/contracts`).
Docs: [README](README.md) · [Architecture](docs/architecture.md) · [Appearance](docs/appearance.md) · [Markdown](docs/markdown-editing.md) · [Categories](docs/categories.md) · [Operations](docs/operations.md) · [CI/CD](docs/ci-cd.md) · [Retrospective](Retrospective.md)

## Commands & Pitfalls

- Env & dev: env names in `.env.example`, Worker secrets in ignored `apps/web/.dev.vars`; `npm run dev` migrates/seeds local D1 once on `127.0.0.1:7056`.
- Types & assets: `npm run cf:typegen` regenerates Worker types without loading `.env`; `npm run check:cover-frames` verifies exported theme cover frames.
- Suites: `npm run test:worker` runs Miniflare (`L2`); `npm run test:e2e` uses local dev or CI smoke (`CI=true`); `npm run test:gate` probes Husky staged gate.
- Build: `npm run build` outputs `apps/web/.cloudflare/output/v0`; CI runs `npm run ci:ensure-native-binaries` before build and test jobs.

## Invariants

- CMS scope: `apps/web` owns UI/Worker/migrations/tests, `packages/contracts` validators, root `package.json` version; never add embedded agents or gen routes.
- Cloudflare toolchain: use pinned `cf` CLI and `apps/web/cloudflare.config.ts` (never Wrangler); Worker-first, no SPA fallback; redirect HTTP/`www` to apex.
- Auth: verify Access JWTs in Worker (never email headers); human writes need same-origin `Origin`; finite bearer grants ([scoped-api.md](docs/scoped-api.md)).
- Versions: read != write, approve != reopen; writes use optimistic versions; linked snapshots allow only `featured` PATCH ([production](docs/production.md)).
- Episodes: structured columns + `episode_topics`/`episode_mentions` only; dedupe `/admin` by `sourceProductionId` ([structure](docs/episode-structure.md)).
- UI: `src/public/` keeps Open Interval (`his.fm ()`, sticky rail); `src/admin/` uses `@nocoo/basalt` standalone CSS/shell ([appearance](docs/appearance.md)).
- Covers & icons: store clean original covers (no text/logos/frames); previews, thumbs, and 1600px PNG never mutate originals; app icons are theme-independent.
- Audio upload: 24 kHz mono PCM16 WAV or MP3 (<=7,200s; bumpers WAV-only) on approved scripts (`productions:write` + `storage:write`) ([audio](docs/audio.md)).
- Audio lifecycle: `audio/bind` deletes adopted `uploads/` staging after D1 commit; detach retains R2 bytes for the GC grace window.
- Prompt slots: versioned slot tables only (reject legacy `prompt`; `skills` names only); deploy runs D1 migrations before Worker ([prompts](docs/prompts.md)).
- SSR/CSP/SEO: static CSS before React; fresh CSP nonces after `PublicContent` cache; hide drafts/transcripts/audit; never link `/login` ([seo](docs/seo.md)).
- API & copy: sync `/api/agent`, `/llms.txt`, `/api/card`, [onboarding](docs/api-onboarding.md); Chinese public copy ([editorial](docs/editorial-policy.md)).
- R2: active CDN assets only (WAV masters in Google Drive `his.fm/`); never seed mocks remotely or fabricate audio; `rendered/{art,share}/` content-addressed.
- Storage GC: daily `storage_gc_queue` scans all cursors, rechecks D1, protects brand WebPs/voice previews/<24h uploads; purges `uploads/` >24h, rest >7d.
- Release: dev/tests never authorize paid gen/prod writes; patch-only bumps unless asked ([ci-cd](docs/ci-cd.md)); keep `artwork/` originals archived.

## Quality Exceptions

Follows `system1-quality` ([quality-slots.yml](.github/workflows/quality-slots.yml)); CD (`pipeline.yml`) deploys `web-build` on `main` push and verifies `https://his.fm/api/live`.

- `L2 Runtime`: `enforced` (`npm run test:worker`, >= 80%); `L3 Integration`: `N/A` (no standalone HTTP API E2E suite).
- `L1` gates 80% (x4) excluding React views/generated types (web Vitest <=4 workers); `pre-commit` runs `scripts/check-staged.mjs`, `pre-push` is `N/A`.

## Resources & Isolation

| Lane | Endpoint / State | Boundary |
| --- | --- | --- |
| Dev | `https://hisfm.dev.hexly.ai` (`127.0.0.1:7056`), D1 UUID `...7056` | Local `.cloudflare/state`; `ENVIRONMENT=local` in dev only; preserve local edits |
| Tests | Ports `17056` (integration), `27056` (browser), `37056` (inspector) | Isolated Miniflare/R2 fixtures (`r2-fixtures.ts`) and synthetic media only |
| Prod | `https://his.fm` (D1 `66f7e201-...`, R2 `his-fm`), CDN `https://f.no.mt` | Access protects `/admin`; `dev:remote` is read-only; deploy via `pipeline.yml` |
