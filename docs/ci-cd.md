# CI/CD

Shared actions and deployment workflows come from [nocoo/base-ci](https://github.com/nocoo/base-ci), pinned by full commit SHA in `.github/workflows/quality-slots.yml` and `.github/workflows/pipeline.yml` (currently `v2026.29`). Upgrade by updating the full SHA after a reviewed base-ci release.

## CI & CD (`.github/workflows/pipeline.yml` & `.github/workflows/quality-slots.yml`)

Runs on every push to `main`, pull requests, and manual dispatch. `pipeline.yml` runs `quality-slots.yml` (System1 Native Mode) and deploys the built `web-build` artifact on successful pushes to `main` (or manual dispatch with `deploy: true`).

Enforced slots: **S1** typecheck (`bun run typecheck`), **S2** lint/format (`bun fmt --check` and `bun lint --max-warnings=0`), **S3** workflow SHA-pin verification, **G1** secret scan (Gitleaks + `.gitleaks.toml`), **G2** dependency scan (OSV), **B1** build (`bun run build`, uploading `apps/web/.cloudflare/output/v1`), **L1** unit tests (`bun test`, aggregate LCOV >= 90% lines/functions for `apps/web` and `packages/contracts`), **L2** Worker runtime tests (`bun run test:worker`, `bun test` + Miniflare/workerd, aggregate LCOV >= 90% lines/functions), **L4** E2E (`apps/web/tests/e2e/ci-smoke.spec.ts` running Desktop Chromium against `vite preview` over the `B1` build artifact with isolated local D1 seed), **P1** package (`cf deploy --prebuilt --dry-run --mode production` against the `B1` build artifact), and **Z1** gate aggregate (`nocoo/base-ci/.github/actions/z1-gate`).

Runtime is pinned to Bun `1.5.0` (`packageManager` in root `package.json`) and Node `26.15.1` (`engines` in root `package.json`). **L3** (`Integration`) is `N/A` (no standalone HTTP API E2E suite).

## Pre-commit staged gate

`.githooks/pre-commit` runs staged `bun fmt`/`bun lint`, snapshot `bun check`/`bun test`, and `gitleaks` without changing the working tree or restaging fixes. `pre-push` is `N/A`.

## Production deployment

On push to `main` (or manual dispatch with `deploy: true`), the `deploy` job in `.github/workflows/pipeline.yml` calls `base-ci`'s `deploy-worker.yml`:

1. downloads the proven `web-build` artifact (`apps/web/.cloudflare/output/v1`);
2. runs `node scripts/deploy.mjs`, which verifies the pinned `cf` CLI version (`1.4.0`), applies versioned D1 migrations against the production database UUID, and deploys via `cf deploy --prebuilt --mode production` (seeding never runs in CI/CD);
3. verifies production through `node scripts/ci-verify-live.mjs`, comparing `/api/live` `status`, `service`, `version`, and `revision` against `package.json` and the deployed commit (`__BUILD_REVISION__`).

Production deploys hold a non-cancelling lock (`deploy-worker-production`) on the `production` GitHub environment. No Wrangler installation is needed, directly or transitively.

### Versioning policy

Release procedure follows `system1-github-versioning` with one project override: every subsequent deployment increments **only the patch version** (`X.Y.Z` -> `X.Y.(Z+1)`). Change the major or minor version only when the owner explicitly requests it. Features, database migrations, authentication changes, diff size and elapsed time must not trigger automatic major/minor bumps. Bump root `package.json`, update `CHANGELOG.md`, commit, and push to `main`.

## Required environment credentials

Configured in the GitHub `production` environment; `CLOUDFLARE_API_TOKEN` is explicitly passed as a secret to the reusable deployment workflow, and `CLOUDFLARE_ACCOUNT_ID` is read directly from `vars.CLOUDFLARE_ACCOUNT_ID` by `base-ci`. Quality jobs receive no deployment secrets:

- `CLOUDFLARE_API_TOKEN` (environment secret) — Cloudflare API token. Minimum scopes: Workers Scripts (Edit), D1 (Edit), Workers Routes (Edit, for the `his.fm` custom domain).
- `CLOUDFLARE_ACCOUNT_ID` (environment variable) — the Cloudflare account ID.

The website accepts no provider credentials and performs no generation. CI/CD has no model-provider secrets.

## Local verification

Workflow files are validated in CI by the **S3** job inside `.github/workflows/quality-slots.yml`. `scripts/ci-verify-live.mjs` is the release-time production check and expects the deployed Worker to be live.
