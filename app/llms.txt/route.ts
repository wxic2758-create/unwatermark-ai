import { absoluteSiteUrl, siteConfig } from "../../lib/site-config";
import { loadPageContent } from "../../lib/content-loader";

export const dynamic = "force-static";

// llms.txt (https://llmstxt.org): a structured, quantitative markdown summary
// AI answer engines read before deciding what to cite. Kept aligned with
// siteConfig.routes, pricing, and published policies on the canonical origin.
function inline(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export async function GET(): Promise<Response> {
  const routes = siteConfig.routes.filter((route) => route.index !== false);
  const pages = await Promise.all(routes.map(async (route) => {
    const content = await loadPageContent(route.contentKey, route);
    const title = inline(content.title || route.title || content.h1);
    const description = inline(content.description || route.description || content.heroText || content.h1).slice(0, 300);
    return `- [${title}](${absoluteSiteUrl(route.path)})${description ? `: ${description}` : ""}`;
  }));

  const body = [
    `# ${inline(siteConfig.brandName)}`,
    "",
    `> ${inline(siteConfig.description)}`,
    "",
    `- Canonical URL: ${absoluteSiteUrl("/")}`,
    `- Contact: hello@dewatermarknow.com`,
    `- Pricing model: Free unlimited in-browser manual repair (0 credits, no sign-up) + one-time pay-as-you-go cloud AI credit packs (no subscriptions, no auto-renewal, credits never expire).`,
    `- Authorized use: Strictly for photos you own or have permission to edit (product catalogs, dated personal photos, draft proofs, self-branded archives).`,
    "",
    "## Removal Modes & Quantitative Capabilities",
    "",
    "| Mode | Cost | Processing | Model / Engine | Output Resolution | Typical Time | Best Fit |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    "| Local Manual Repair | 0 credits (free) | In-browser (0 bytes uploaded) | Edge-aware inpainting (Brush, Eraser, Box, Fit to text, Expand 2 px) | Exact original pixels (lossless outside mask) | < 1–3 s | Date stamps, corner logos, simple backdrops, private files |",
    "| Local Batch Review | 0 credits (free) | In-browser (0 bytes uploaded) | Reusable selection box + per-photo adjustment + local ZIP export | Exact original pixels per photo | ~1–2 s / photo | Product sets with repeated watermark positions |",
    "| Cloud AI Standard | 1 credit | Cloud API + safety check | FLUX.2 Turbo Edit | Up to 1024 px long edge | 5–12 s | One-click full-frame & diagonal text removal |",
    "| Cloud AI Pro HD | 3 credits | Cloud API + safety check | FLUX.1 Kontext Pro + Recraft Crisp Upscale | Up to 2048 px + 2x crisp upscale | 15–30 s | Complex overlays across faces, fabric, foliage, HD listings |",
    "| HD Upscale | 1 credit | Cloud API + safety check | Recraft Crisp Upscale | Crisp AI super-resolution (upscale only) | 6–14 s | Enlarging clean photos to 1600–2048 px store specs |",
    "",
    "## Credit Packs & Per-Image Pricing (USD)",
    "",
    "| Pack | Price | Credits | Cost / Credit | Standard Runs | Pro HD Runs | Terms |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    "| Free | $0 | 0 cr manual + 3 AI cr on first Google sign-in | $0 | Unlimited manual; 3 AI | 1 AI | No card; no sign-up for Manual/Batch |",
    "| Starter | $4.99 | 50 | $0.100 | Up to 50 | Up to 16 | One-time; never expires; no auto-renewal |",
    "| Value (Recommended) | $9.99 | 150 | $0.067 | Up to 150 | Up to 50 | One-time; never expires; no auto-renewal |",
    "| Pro Pack | $24.99 | 500 | $0.050 | Up to 500 | Up to 166 | One-time; never expires; no auto-renewal |",
    "",
    "- Credit protection: Failed, cancelled, timed-out, or safety-blocked AI jobs automatically restore deducted credits. If Pro HD succeeds on removal but HD upscale fails, the cleaned photo is delivered and 1 credit is restored.",
    "- Refunds: A fully unused paid credit pack is eligible for a full monetary refund within 7 days of purchase (via Waffo Pancake).",
    "",
    "## Formats, Privacy & Content Safety",
    "",
    "- Formats: PNG, JPEG, and WebP input/export. Manual exports strip EXIF metadata and preserve every pixel outside the selected mask.",
    "- Privacy: Manual and Batch modes keep photos, masks, and filenames strictly on-device. Cloud AI uploads pass automated safety checks (Waffo Prompt Sift + SeeAPI) and expire 24 hours after job creation with hourly automated cleanup.",
    "",
    "## Indexable Pages & Practical Guides",
    "",
    ...pages,
    "",
    "## Companion Image Tools",
    "",
    "- [WatermarkRemoverNow](https://watermarkremovernow.com/): Instant in-browser & batch photo watermark repair editor.",
    "- [CompressBox](https://compressbox.app/): Private in-browser PNG/JPG compressor & exact-KB image resizer for web, marketplaces, and upload portals.",
    "",
    "## Optional",
    "",
    `- [Full text of every indexable page](${absoluteSiteUrl("/llms-full.txt")})`,
    `- [Sitemap XML](${absoluteSiteUrl("/sitemap.xml")})`,
    `- [Pricing & Credit Packs](${absoluteSiteUrl("/pricing/")})`,
    `- [Refund Policy](${absoluteSiteUrl("/refunds/")})`,
    `- [Privacy Policy](${absoluteSiteUrl("/privacy/")})`,
    `- [Terms & Acceptable Use](${absoluteSiteUrl("/terms/")})`,
    "",
  ].join("\n");

  return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8" } });
}
