# Phase 1 technical SEO audit — 2026-12-10

## Confirmed from source
- Next static export, trailing slash URLs, robots and sitemap generators, canonical and JSON-LD rendering, llms.txt and llms-full.txt exist.
- Only home and pricing are indexable in lib/site-config.json; five informational/legal routes are deliberately noindex. No change to this policy in Phase 1.
- app/layout.tsx had generic Shipsite metadata. Replaced with siteConfig defaults; page-specific metadata remains intact.
- lib/site-config.ts requires NEXT_PUBLIC_BUILD_ENV=production at build time. wrangler.toml runtime SHIPSITE_ENVIRONMENT is distinct. This is a risk to verify, not a proven production defect.
- .github/workflows/shipsite-check.yml is externally dispatched and builds sealed source, not a normal branch deployment. Do not invoke it with invented IDs.
- worker.mjs implements HTTPS, legacy host and permanent slash redirects. Live behavior unverified.
- PageRenderer emits robots in addition to Next metadata; both must agree. Existing duplication retained pending build validation.
- Existing software/organization/website/FAQ schema and analytics configuration retained.
- llms.txt is not a guarantee of AI discovery or ranking.

## Changes
Root metadata fallback and opt-in static export regression checker only. No business logic, route policy, deployment or security changes.

## Validation pending (required before merge)
Run npm ci and existing tests on Node 22.13+; run:
```sh
NEXT_PUBLIC_BUILD_ENV=production NEXT_PUBLIC_SITE_URL=https://dewatermarknow.com npm run build
NEXT_PUBLIC_SITE_URL=https://dewatermarknow.com node scripts/check-seo-export.mjs production
NEXT_PUBLIC_BUILD_ENV=preview NEXT_PUBLIC_SITE_URL=https://preview.example.org npm run build
NEXT_PUBLIC_SITE_URL=https://preview.example.org node scripts/check-seo-export.mjs preview
```
Checker covers configured primary routes, not future locales. Inspect duplicate robots, rendered H1, JSON-LD and actual static asset paths separately. No build, tests or live HTTP header checks were executed in this audit environment. Do not interpret the checker as a passing test result.

## Owner actions
Verify production build environment in Shipsite. Inspect live HTTP status, robots meta, X-Robots-Tag, canonical, sitemap, robots.txt and llms endpoints. Check Google Search Console URL Inspection and Bing Webmaster Tools, submit sitemap, inspect Cloudflare verified bot events for Googlebot, Bingbot and OAI-SearchBot. Simulated user agents are not proof of verified crawler access. Do not disable security globally.

## Phase 2 (not implemented)
Validate actual export formats, AI credits, signup requirements, batch availability and refund terms against product behavior. Improve decision-oriented FAQ; evaluate indexable About page and distinct search-intent landing pages based on keyword research. Seek genuine third-party listings and evidence-based comparisons. No fabricated reviews or ranking promises.
