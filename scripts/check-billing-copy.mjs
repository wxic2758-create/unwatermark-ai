// Guard the current pay-as-you-go business model across source content,
// rendered pages and structured data. If the product policy changes, update
// all affected pages and this check together.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { WAFFO_PACK_CATALOG } from "../backend/waffo.mjs";

const json = file => JSON.parse(readFileSync(file, "utf8"));
const policy = "A fully unused paid credit pack is eligible for a full monetary refund if requested within 7 days of purchase.";
const restoration = "the credits deducted for that job are automatically restored to your balance.";
const stale = [
  /a subscription is billed in advance/i,
  /renews until you cancel/i,
  /within\s+14\s+days of (?:a charge|purchase)/i,
  /cancel at any time from your account/i,
  /refunds and cancellation/i,
  /billing or cancellation/i,
  /stopping a renewal/i,
  /unused credits refundable within 7 days/i,
  /verified paid plan (?:with|and)/i,
  /ZIP export is coming soon with paid plans/i,
];
function checkStale(text, label) {
  for (const pattern of stale) assert.ok(!pattern.test(text), label + ": stale billing wording " + pattern);
}
function plain(value) {
  return value.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}
function scriptTree(node, predicate) {
  if (!node || typeof node !== "object") return [];
  return [...(predicate(node) ? [node] : []), ...Object.values(node).flatMap(child => scriptTree(child, predicate))];
}
const pricing = json("content/pricing.json");
const refunds = json("content/refunds.json");
const terms = json("content/terms.json");
const privacy = json("content/privacy.json");
const contact = json("content/contact.json");
const config = json("lib/site-config.json");
const faqAnswer = pricing.faq.find(entry => entry.question === "How do refunds work for credit packs?")?.answer;
assert.ok(faqAnswer?.includes(policy), "Pricing FAQ must use the full unused-pack refund rule");
for (const [label, text] of [
  ["Pricing summary", pricing.sections.find(s => s.id === "refunds-summary").body],
  ["Refund policy", refunds.sections.find(s => s.id === "refund-review").body],
  ["Terms", terms.sections.find(s => s.id === "terms").body],
]) assert.ok(text.includes(policy), label + " must match the published refund rule");

const purchaseText = refunds.sections.find(s => s.id === "one-time-purchases").body;
for (const term of ["one-time purchases", "Credits never expire", "no subscriptions", "automatic renewals"]) assert.ok(purchaseText.includes(term), term);
assert.ok(refunds.sections.find(s => s.id === "request-a-refund").body.includes("](/contact/)"));
assert.ok(refunds.sections.find(s => s.id === "ai-credit-restoration").body.includes(restoration));
assert.ok(refunds.sections.find(s => s.id === "ai-credit-restoration").body.includes("not monetary refunds"));
assert.ok(refunds.sections.find(s => s.id === "consumer-rights").body.includes("consumer law"));
// Protect the provider's explicit credits-model review requirements.
for (const [name, page] of [["Terms", terms], ["Refunds", refunds], ["Privacy", privacy]]) {
  assert.ok(JSON.stringify(page).includes("Waffo Pancake"), name + ": payment provider must use its full name");
}
const billingTerms = terms.sections.find(s => s.id === "billing-and-payment")?.body ?? "";
assert.match(billingTerms, /one-time charge shown at checkout.*no automatic top-up or renewal/i);
assert.match(terms.sections.find(s => s.id === "account-closure")?.body ?? "", /no subscription to cancel.*request closure.*refund policy/i);
assert.match(refunds.sections.find(s => s.id === "duplicate-charges")?.body ?? "", /duplicate charge.*billing error.*full refund of the incorrectly charged transaction.*not limited to the seven-day/i);

assert.ok(contact.sections.some(s => s.items?.some(item => item.title === "Billing or refunds" && item.body.includes("](/refunds/)"))));
assert.equal(config.routes.find(route => route.path === "/refunds/").title, "Refund Policy | DeWatermarkNow");
for (const name of readdirSync("content").filter(name => name.endsWith(".json"))) checkStale(JSON.stringify(json(join("content", name))), name);
for (const route of config.routes) checkStale(JSON.stringify(route), route.path + " metadata");
for (const file of ["components/native/Pricing.tsx", "components/native/Batch.tsx"]) checkStale(readFileSync(file, "utf8"), file);

const sourceFAQ = scriptTree(pricing.schema, node => node["@type"] === "Question" && node.name === "How do refunds work for credit packs?")[0];
assert.equal(sourceFAQ?.acceptedAnswer?.text, plain(faqAnswer), "Pricing FAQ JSON-LD must match visible FAQ");
const offerNodes = scriptTree(pricing.schema, node => node["@type"] === "Offer");
for (const pack of Object.values(WAFFO_PACK_CATALOG)) {
  assert.ok(offerNodes.some(offer => offer.name.includes(pack.name) && offer.name.includes(String(pack.credits)) && Number(offer.price) === pack.priceUsd && offer.priceCurrency === "USD"), "Pricing must match Waffo pack: " + pack.id);
}

const dist = process.argv[2];
if (dist) {
  const get = route => readFileSync(join(dist, route, "index.html"), "utf8");
  const bodyText = html => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  for (const route of ["", "pricing", "refunds", "terms", "contact", "privacy"]) {
    const html = get(route);
    checkStale(bodyText(html), "/" + route + " rendered copy");
    if (["pricing", "refunds", "terms"].includes(route)) assert.ok(bodyText(html).includes(policy), "/" + route + " rendered refund rule");
    if (["pricing", "terms", "contact"].includes(route)) assert.ok(html.includes('href="/refunds/"'), "/" + route + " policy link");
    if (["refunds", "terms", "privacy"].includes(route)) {
      assert.ok(bodyText(html).includes("Waffo Pancake"), "/" + route + " rendered payment provider");
    }
    if (route === "refunds") {
      assert.ok(bodyText(html).includes("Duplicate charges and billing errors"));
      assert.ok(bodyText(html).includes("full refund of the incorrectly charged transaction"));
      assert.ok(html.includes('href="/contact/"'), "Rendered refund request link");
      assert.ok(bodyText(html).includes("not monetary refunds"));
    }
    if (route === "pricing") {
      const ld = [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(match => JSON.parse(match[1]));
      const renderedFAQ = scriptTree(ld, n => n["@type"] === "Question" && n.name === "How do refunds work for credit packs?")[0];
      assert.ok(renderedFAQ?.acceptedAnswer?.text.includes(policy), "Rendered FAQ JSON-LD");
    }
  }
  checkStale(readFileSync(join(dist, "llms-full.txt"), "utf8"), "AI-readable page copy");
}
console.log("PASS billing copy, Waffo catalog, refund eligibility and credit restoration" + (dist ? " (including exported pages)" : ""));
