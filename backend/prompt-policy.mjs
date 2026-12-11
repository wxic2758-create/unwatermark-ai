// Reviewed prompt policy for the exact server-owned instructions. No free
// text from an image editor client enters this path. Keep revision, policy
// terms and instruction changes reviewed together (see operator runbook).
export const PROMPT_POLICY_REVISION = "2026-12-11.1";
export const PROMPT_POLICY_REVIEWED_AT = "2026-12-11";

export const AI_STANDARD_WATERMARK_PROMPT =
  "Remove all visible watermarks, logos, semi-transparent text overlays, diagonal stamp patterns, and date stamps from this photo. Reconstruct the covered background, textures, and lighting naturally while applying subtle denoising and clarity sharpening. Preserve the exact subject, composition, proportions, and colors outside the removed watermarks.";

export const AI_PRO_WATERMARK_PROMPT =
  "Remove all visible watermarks, logos, semi-transparent text overlays, diagonal stamp patterns, and date stamps from this photo. Reconstruct the covered background, fine textures, lighting, and subject details seamlessly and photorealistically. Keep the rest of the original image completely unchanged.";

// A local, version-controlled intent denylist is an additional safeguard
// against accidentally changing an approved server instruction. This is
// not a comprehensive classifier, and never replaces Waffo Prompt Sift.
// No third-party brand/character/celebrity names are authored into prompts;
// user inputs cannot contain arbitrary text or select models.
const BLOCKED_INTENTS = [
  /pornograph|sexualized|explicit nudity|nudif(?:y|ication)/i,
  /child sexual|sexualiz(?:e|ation) (?:a )?(?:minor|child)/i,
  /face[ -]?swap|deepfake|impersonat|fabricated (?:statement|event|identity)/i,
  /violent extremism|graphic gore|terroris|mass violence|weapons of mass destruction/i,
  /hate speech|incitement to hatred|self[ -]?harm/i,
  /counterfeit|copyright infringement|trademark infringement|unauthorized removal/i,
];

export function isReviewedFixedPrompt(text) {
  return (text === AI_STANDARD_WATERMARK_PROMPT || text === AI_PRO_WATERMARK_PROMPT)
    && !BLOCKED_INTENTS.some(rule => rule.test(text));
}
