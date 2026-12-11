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
  Waffo Prompt Sift checks the exact instruction before generation; an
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

Review contact reports regularly in the existing support inbox/D1 messages.
Look up the referenced decision with a restricted administrator account in
the Cloudflare D1 console. The relevant table is `ai_safety_checks`; search by
job_id and review stage, action, provider_request_id, reason_code, category
codes, and timestamps. Do not paste private identifiers or untrusted image
URLs into public channels. Investigate possible false positives or abuse
without redistributing the underlying harmful material.

If a human review establishes a serious or repeated violation, authorized
operators can restrict that account's cloud AI access by inserting a row in
`ai_safety_restrictions` for its account/user ID, a short reason code and time;
record the review and respond to appeals through support. Remove a restriction
if the review determines it was unwarranted. A classifier label alone never
automatically bans a user. Follow applicable reporting obligations/direct
provider safety channels for unlawful content. Review moderation errors,
provider documentation, allowed fixed instructions and AUP restrictions on
an ongoing basis, especially before model changes; version policy updates
alongside code and tests.

## Provider verification evidence

2026-12-11: the dedicated production SeeAPI secret was configured as an
encrypted Worker Secret. A single non-user, synthetic 512×512 PNG was tested
through the documented SeeAPI NSFW Filter 2.0 endpoint. The actual response
was HTTP 202 followed by a succeeded task, `flagged: false`, empty category
arrays, and `consumed_credits: 0.01` for that run. The live account and
credential values are not included here. End-to-end Waffo fixed-prompt and
AI generation verification is separate from this SeeAPI smoke test.
