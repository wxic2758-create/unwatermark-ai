# Phase 1.5 — release guard

Baseline: 3f5107272417ace0856e369c6228cb0813f3eb26. Owner supplied Phase 1 production acceptance confirms missing build environment caused live noindex. This PR does not deploy.

## Changes
- npm run build:prod explicitly injects production environment and canonical origin.
- npm run verify:seo:prod validates dist; npm run deploy:prod builds, verifies, dry-runs and deploys explicitly to production. Bare npm run deploy fails.
- Source config checks pin approved Worker name, origin, asset binding and D1 identity. No changes to wrangler.toml, secrets, payment or database. Source checks do not verify remote account; owner must verify wrangler whoami and dry-run output before real deployment. Direct wrangler or external Shipsite deployments can bypass this script.
- Next metadata is sole robots source for configured pages; 404 behavior unchanged. Checker requires exactly one robots tag and rejects conflicting follow directives.
- PR workflow tests both environments, typecheck and existing test scripts; no deployment. Branch protection must be configured separately to make checks mandatory.
- Ignore local build artifacts and local secret files. Already tracked files unaffected.

## Antigravity acceptance (no deployment)
1. Verify clean checkout and PR HEAD. npm ci using Node 22.13+.
2. npm run build:prod && npm run verify:seo:prod.
3. NEXT_PUBLIC_BUILD_ENV=preview NEXT_PUBLIC_SITE_URL=https://preview.example.org npm run build; NEXT_PUBLIC_SITE_URL=https://preview.example.org node scripts/check-seo-export.mjs preview.
4. Verify production checker rejects preview output; npm run deploy must fail without invoking Wrangler.
5. node scripts/release-guard.mjs check-config; in disposable copy alter production D1 ID and verify command fails. Restore file. Verify wrong robots count or conflicting directives fail checker.
6. Rebuild production; verify 7 routes, canonical, sitemap, 404 and llms files; npx tsc --noEmit; run scripts/test-inpaint.mjs, scripts/test-ai-api.mjs, scripts/test-waffo-pay.mjs.
7. Inspect GitHub Actions results, verify Wrangler executable path and run only npx wrangler deploy --env production --dry-run. Verify actual account, bindings, assets and domain. Do NOT run npm run deploy:prod until separately authorized.
8. Report actual exit codes and any failures. No merge or deployment.

Limitations: no local build or tests run by author; CI results pending. Config guard intentionally supports current TOML layout only, not a general TOML parser. Production account verification remains manual. Existing locale-free checker covers primary routes only. No automated rollback or production deploy workflow. No change to index policy, billing, core app logic or Shipsite workflow.
