# Cloud AI content safety (Waffo review)

References: [Waffo AIGC compliance](https://docs.waffo.ai/mor/account-reviews/aigc-compliance),
[Waffo Prompt Sift](https://docs.waffo.ai/api-reference/endpoints/content-safety/scan-prompt),
[SeeAPI NSFW Filter 2.0](https://www.seeapi.com/docs/nsfw-filter-2/image-moderation/),
[SeeAPI data handling](https://www.seeapi.com/docs/data-handling/).

## Actual product controls

- Free Manual Mode performs its image editing locally in the browser and does
  not send the photo to either moderation or AI inference providers.
- The cloud API accepts only an image, supported tier and affirmative rights
  confirmation. The UI requires confirmation for each newly opened photo.
  The server rejects arbitrary prompts, model changes, negative prompts and
  other undocumented generation parameters. There is no user-text prompt
  entry point, public gallery, video editing or face-swapping functionality.
- Standard and Pro HD use two fixed, server-controlled editing instructions.
  The versioned allowlist and blocked-intent rules in `backend/prompt-policy.mjs`
  must approve the exact instruction; Waffo Prompt Sift then checks it before generation; an
  unavailable check or any verdict other than a verified allow prevents
  generation. Standalone HD Upscale is a no-text operation and logs that fact.
  Using an allowlist of fixed instructions is stricter than a free-text
  blocklist. If user text is ever added, implement versioned, actively updated
  prohibited-term rules and run Prompt Sift on that actual user text before
  any provider call.
- SeeAPI's NSFW Filter 2.0 scans the actual PNG/JPEG input bytes and every
  delivered AI output. Pro HD's intermediate result must also be cleared
  before becoming the exact input bytes for Recraft Crisp Upscale. Strict
  special-care screening is enabled; flagged, malformed, failed, unavailable
  and timed-out checks cannot release an image. Provider-side content-policy
  vetoes are decisive, not sent onward to another classifier.
- Available fal model safety controls remain enabled: Standard
  `enable_safety_checker: true`, Pro `safety_tolerance: "1"`, Crisp Upscale
  `enable_safety_checker: true`. The backend blocks unreviewed model overrides.
  SeeAPI checks sexual content and potential child-safety risks; these
  automated checks do **not** conclusively detect all six AUP content
  categories, establish consent, determine legal rights, or replace incident
  review. The AUP prohibits all six categories and unauthorized person uploads.
- New generations are linked to durable D1 safety decisions, stage, provider
  request IDs when available, timestamp, category codes, and hashes of image
  bytes. No raw image, prompt, image URL, or provider payload is stored in the
  moderation table. Delivery re-fetches the allowed provider image and checks
  its SHA-256 against the approved decision, with no-store HTTP caching.
  Historical results without approval evidence are not delivered by this API.
  A persistent provenance flag in the editor indicates AI-edited pixels even
  after a subsequent local repair, and follows undo, redo, reset and new-photo
  operations. Downloaded image files remain user-controlled.
- New jobs have a 24-hour result-access window from job creation. The
  authenticated proxy returns HTTP 410 at expiry; a still-running expired job
  is failed with an idempotent credit restoration on a user's status check.
  Hourly scheduled retention clears expired terminal URL references and
  deletes expired **new** nonessential analytics rows; existing rows, moderation
  evidence, wallet/ledger, payment and support records are not purged. Pending
  references remain until the job is resolved. The marker and source row are
  written in one D1 batch. Expiration does not delete the user's downloaded
  files or guarantee physical deletion in backups or providers.
- The fal submission includes `X-Fal-Store-IO: 0` and requests a 24-hour
  media lifecycle via `X-Fal-Object-Lifecycle-Preference`. See
  [fal media expiration](https://fal.ai/docs/documentation/model-apis/media-expiration).
  SeeAPI's published policy separately describes 60-day moderation request
  and response logs and no scheduled automatic expiry for some stored files,
  task data and moderation results. Third-party retention is not controlled
  by the site cleanup and the public Privacy Policy discloses this limitation.
- Rejected/unavailable checks restore deducted credits; an ordinary technical
  HD failure may deliver only the previously approved intermediate result and
  restore one credit. A content-policy veto or unavailable mandatory review
  is not eligible for fallback delivery.
- A separate atomic daily moderation-attempt budget (default twice the AI
  daily generation limit; optional `AI_SAFETY_DAILY_LIMIT` Worker variable)
  prevents repeated refunded requests from consuming unbounded SeeAPI quota.

## Required setup before releasing

The existing Worker has the fal and Waffo credentials; add the SeeAPI API
key using a **secret** on the designated Cloudflare Worker, not a committed
file, build argument, public environment variable, or browser JS. For local
Wrangler use an ignored `.dev.vars` with a test credential. For production:

```
npx wrangler secret put SEEAPI_API_KEY --env production
```

Enter the key at the hidden terminal prompt, or configure it in the Cloudflare
Worker dashboard under Settings > Variables and Secrets. Configure the
preview Worker separately if using a preview with real providers. The normal
production deployment must use `npm run deploy:prod` after approval. Do not
publish the compliance claims while the key is absent: the API intentionally
fails closed (cloud AI unavailable) until the safety service is configured.
The production release guard checks that all four safety-related secret names
exist on the approved Worker before dry-run and again before publishing.
No Waffo payment mode or checkout key change is needed.

Run the existing test suite, including the mocked AI and Waffo test cases:

```
node scripts/test-ai-api.mjs
node scripts/test-waffo-pay.mjs
node --test scripts/test-privacy-retention.mjs
node scripts/test-hd-upscale-localization.mjs
# After a local build, use installed Playwright (or set PLAYWRIGHT_MODULE).
node scripts/test-contact-ui.mjs
node scripts/test-editor-ux.mjs
npm run test:billing-copy
npm run test:aigc-copy
npm run test:asset-history
npm run build:prod
npm run verify:seo:prod
```

After configuring the real SeeAPI key, validate a harmless authorized test
image through each cloud mode in a controlled environment. Confirm a completed
SeeAPI task, Waffo allow request ID for edit jobs, proper wallet charges,
moderation rows, and successful approved proxy delivery. Use mocked flags and
failures for negative cases, **never upload real prohibited or sensitive
material for testing**. The real provider test consumes quota and needs an
authorized test credential. Check actual SeeAPI debits; don't assume the
published estimated credit cost is the settled charge.

## Operator workflow

The public [Terms](/terms/#acceptable-use) contain the AUP, six prohibited
categories, consent requirement, enforcement and appeals. The Contact form
accepts reports and appeals without attachments. The editor provides a job
reference, but no raw content should accompany a report. Both Terms and
Privacy truthfully disclose the automated checks and providers. About and
Pricing identify the actual generative models and their role.

Monitor the confirmed support inbox `hello@dewatermarknow.com` and the
D1 queue daily; prioritize urgent safety reports, and record follow-ups and
appeal outcomes. The web form shows a case reference for report/appeal and
does not accept raw image attachments. General support messages are stored
in `shipsite_contact_messages`; there is no automatic email notification
configured for this D1 queue. Use the existing authorized Cloudflare account
and the operator-only CLI. Do not share private support messages or provider
URLs in chat, tickets, screenshots or public logs.

Initialize the review schema after the authorized release/migration if
needed (the runtime creates the same schema idempotently). The following
examples show commands for an authorized operator, **not automatic actions**:

```sh
node scripts/safety-review.mjs list --env production --remote
node scripts/safety-review.mjs show --case CASE_UUID --env production --remote
# Private operator terminal only; shows submitted support text and reply email.
node scripts/safety-review.mjs show --case CASE_UUID --include-message --env production --remote
# Record reports or appeals received via the support inbox.
node scripts/safety-review.mjs open --kind safety_report --env production --remote --apply
# Apply only after independently verifying the job and finding a violation.
node scripts/safety-review.mjs decide --case CASE_UUID --job VERIFIED_JOB_REF --action hold_output --reason confirmed_policy_violation --operator STAFF_REF --env production --remote --apply
```

Use `node scripts/safety-review.mjs --help` for the supported actions/reasons.
Public reports cannot directly restrict accounts or withhold outputs. The
operator checks the relevant `ai_safety_checks` by verified job ID and stage,
including verdict, request reference, reason/category codes and timestamps;
if needed, request further information without soliciting raw prohibited
content. Confirm the appropriate action and log it via the CLI: request
information, escalate, hold output, restrict account, release an erroneous
hold, restore an account, or close the case. Database triggers apply the
decision and append its evidence in one statement. Releasing a hold can never
overrule an automated veto, grant unreviewed bytes, or extend the 24-hour
access window. If the evidence is insufficient, do not impose restrictions.
Follow applicable reporting obligations and provider safety channels.

Review the versioned prompt policy, provider changes and moderation errors
at least monthly, and before changing any model or editing instruction.
`PROMPT_POLICY_REVISION` and `PROMPT_POLICY_REVIEWED_AT` identify the initial
review; update rules, exact allowlist, version, review date, AUP and tests
together when policy changes. Confirm any updated blocked terms/categories
cover the current Waffo AIGC requirements. No user-submitted prompt text is
currently supported, so no free-text vocabulary is accepted. Document the
date of each policy review and the operator's decision; do not claim review
has occurred until it actually has.

## Provider verification evidence

2026-12-11: the dedicated production SeeAPI secret was configured as an
encrypted Worker Secret. A single non-user, synthetic 512×512 PNG was tested
through the documented SeeAPI NSFW Filter 2.0 endpoint. The actual response
was HTTP 202 followed by a succeeded task, `flagged: false`, empty category
arrays, and `consumed_credits: 0.01` for that run. The live account and
credential values are not included here. End-to-end Waffo fixed-prompt and
AI generation verification is separate from this SeeAPI smoke test.

The previous authorized end-to-end production test also completed a harmless
Standard removal with successful moderation and approved proxy delivery.
Pro HD was rejected by the upstream policy checker for that fixture; the
standalone HD checks encountered a SeeAPI timeout or unsupported output MIME.
Credits were restored for those unsuccessful runs. This change improves
recognition of verified PNG/JPEG MIME aliases (strict byte signatures,
structural checks and SHA-256 still required) and adds reason codes that do
not expose provider URLs or payloads. Mocked successful and rejected jobs
pass across all cloud modes; a fresh real HD success is **not yet verified**.
Do not disable moderation in order to obtain an HD result.
