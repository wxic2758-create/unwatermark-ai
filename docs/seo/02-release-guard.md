# Phase 1.5 — release guard

Phase 1 baseline: `3f5107272417ace0856e369c6228cb0813f3eb26`. The owner identified a missing build environment as the cause of live `noindex`. This PR does not deploy.

## Previous acceptance, old HEAD only

The previous PR HEAD was `1d3d3e89e1a30014b6ad8f472c84e4662e0d74bf`. GitHub Actions run [48554017273](https://github.com/wxic2758-create/unwatermark-ai/actions/runs/48554017273) passed both `export (production, https://dewatermarknow.com)` and `export (preview, https://preview.example.org)` on 2026-12-10. Those jobs included `npm ci`, static build, SEO export check, TypeScript check, and the three business test scripts. The earlier PR description still listed manual negative tests and dry-run verification as pending; it did not record their exit codes. **Old HEAD, not applicable to the new HEAD.** The final hardening acceptance and new CI run are recorded in the handoff report for this change.

## Production guard

- `npm run build:prod` fixes `NEXT_PUBLIC_BUILD_ENV=production` and `NEXT_PUBLIC_SITE_URL=https://dewatermarknow.com` for the build. `npm run verify:seo:prod` checks the static export. An external preview build environment cannot change the output of `build:prod`.
- `scripts/release-guard.mjs` parses `wrangler.toml` with `smol-toml`. Invalid TOML, duplicate keys, missing or incorrect production settings, and any production D1 array length other than one fail closed. It pins the production Worker name, origin, environment label, asset directory and binding, D1 binding/name/ID, and Account ID. It also rejects a top-level `account_id`, which would affect preview.
- Only `[env.production]` pins `account_id = "3a3d021d510a1959014cd4cb6244763b"`; preview keeps its existing account selection. Wrangler 4.148.0 was checked with read-only `deployments list` calls using temporary configs: approved config ID plus wrong `CLOUDFLARE_ACCOUNT_ID` succeeded (exit 0); wrong config ID plus approved environment ID failed against the wrong account (exit 1); no config ID plus wrong environment ID also failed against the wrong account (exit 1). Thus the production config ID takes precedence over the environment variable, and the environment variable is used when config omits the ID. This matches [Cloudflare's account selection documentation](https://developers.cloudflare.com/workers/wrangler/profiles/#account-selection).
- For the production deploy path, mismatched external `CLOUDFLARE_ACCOUNT_ID`, deprecated `CF_ACCOUNT_ID`, `NEXT_PUBLIC_BUILD_ENV`, `NEXT_PUBLIC_SITE_URL`, or `CLOUDFLARE_ENV` aborts before build. Each child process receives the approved `CLOUDFLARE_ACCOUNT_ID`, production build environment and origin. Before dry-run and again before real deploy, `wrangler whoami --json` must succeed and list the approved account; the TOML is rechecked. The Wrangler deploy calls explicitly select `wrangler.toml` and `--env production`.
- `npm run deploy` exits nonzero. The standard production release entry is **`npm run deploy:prod`**, after separate owner approval. It builds, verifies, checks account access, runs a Wrangler dry-run, rechecks account access, and then runs the real deploy. A failure at any step stops later steps. Direct `wrangler deploy` or `npx wrangler deploy` can still bypass the npm gate and must not be used as the approved release entry.

## CI and integration

The `SEO export check` workflow runs production and preview matrices without Secrets or deploy steps. It runs the business tests, TypeScript, SEO export checks, and `scripts/test-release-guard.mjs`. The guard test uses a disposable directory and a stub Wrangler; its simulated `deploy` event never reaches Cloudflare.

The first hardening commit, `309b75e666ca45b72ad972ca6e746bc6e88fb101`, passed both jobs in [Actions run 48756968788](https://github.com/wxic2758-create/unwatermark-ai/actions/runs/48756968788) on 2026-12-11. That result applies to that exact commit. Check the handoff report for the final HEAD and its separate CI result.

Configure `main` branch protection separately with both required check names:

- `export (production, https://dewatermarknow.com)`
- `export (preview, https://preview.example.org)`

Repository search found `cf-build`, `cf-preview`, and `opennextjs-cloudflare` only in `package.json`; no repository script, `wrangler.toml`, or GitHub workflow directly invokes those commands. `.github/workflows/shipsite-check.yml` invokes the external `shipsite-link --ci-check` and `--agent-session` package against sealed source and can run commands supplied by Shipsite. Its external command contract cannot be proven from this repository, so the two legacy scripts and `@opennextjs/cloudflare` dependency remain for compatibility. They are not the static build or production release path for this PR. The Shipsite workflow and preview configuration are unchanged.

## Acceptance and limits

For each new HEAD, run `npm ci`, production and preview static builds and SEO checks, `npx tsc --noEmit`, the three business scripts (10 inpaint, 14 AI API, 9 Waffo), the existing nine SEO/config negative cases, and `node scripts/test-release-guard.mjs`. Run only `npx wrangler deploy --env production --dry-run` for real Wrangler validation. Record commands and exit codes in the handoff report, then verify the two GitHub Actions matrix jobs and PR mergeability for the exact pushed SHA.

The guard checks local source config and current login access. It does not prove that the remote D1 database, Worker routing, or deployment permissions are correct; a dry-run also cannot prove a live deployment would succeed. The checker still covers the configured primary routes only. This PR does not change billing, app behavior, rollback automation, production Secrets/D1, or branch protection.
