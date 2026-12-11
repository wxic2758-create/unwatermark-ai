# Site memory

<!-- site-memory/1 -->

What this site's agents (the engineer, its repairs, the designer and the maker) decided and learned, so a mistake fixed once stays fixed.
Every build, repair and design run reads it first. It is your file: edit, add or delete any line, and add sections of your own.
One line per entry: `- date · what — why: reason (from where)`.
An owner decision that relays your words reads `- date · intent — owner's words: "…" — examples, not rules: … — why: …`: your words kept verbatim, the intent in one sentence, and what you named only as an example.

## Owner decisions
- 2026-12-11 · Keep historical static assets on future deployments — owner's words: "那就修复一下，后续部署也保留历史资源" — why: Older Clarity recordings lost their stylesheet URLs after new Cloudflare deployments. Preserve the original immutable paths for 45 days after replacement, with a production-origin archive index; do not bypass the postbuild retention step or promote a stale artifact over a newer release.

## Never do
_(none yet)_

## Product decisions
- 2026-12-11 · DeWatermarkNow sells one-time pay-as-you-go AI credit packs (no subscription, recurring charges or auto-renewal); all paid pack credits never expire. The voluntary full monetary refund rule is a request within 7 days of purchase for a wholly unused paid pack, preserving service-failure exceptions, prior purchase rights and applicable consumer/payment-provider rights. Failed AI jobs restore credits, not cash. — why: Waffo rejected conflicting legacy subscription/14-day refund wording; keep Pricing, Refunds, Terms, Contact and checkout-related copy aligned, and run the billing-copy build check.
- 2026-12-06 · Maker chose build: Mount the actual review-batch capability on / with the declared multiple file input, shared editable selection mapped to each oriented photo, per-photo adjustme — why: The approved PRD (parity T1–T6 and state table), tool specs, done criteria and pricing contract already require these flows. Home renders only Editor; the four example figures have no editor action; the pricing page renders both intervals a (from run_707f7f87-2e0)
- 2026-12-06 · Local batch review and paid ZIP release are separate: visitors can review local repairs, but only a server-verified plan and quota can release the ZIP; suggest batch only after the browser starts a valid free PNG downloa — why: Missing account or payment connections do not justify omitting the batch workspace or blocking the free photo workflow. (from run_707f7f87-2e0)

## Open issues
_(none yet)_

## Lessons
_(none yet)_
- 2026-12-11 · Cloud AI safety — never allow unscreened input/output, do not accept user prompts, review the fixed edit instructions with Waffo Prompt Sift and exact images with SeeAPI NSFW Filter 2.0; preserve local Manual Mode zero-upload. Block on missing keys/check errors, log job/stage/provider decision metadata, verify the approved output hash at delivery, and do not automatically ban users based on a classifier label. Keep Terms AUP, Privacy, model disclosure and support reporting in sync; see docs/aigc-compliance.md. — why: Waffo AIGC review requirements and owner has SeeAPI quota.
