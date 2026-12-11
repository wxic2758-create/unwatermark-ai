// Regression guard for the product's public claims under Waffo AIGC review.
// Keep it in sync with the actual backend safety gates, never just policy copy.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const read = name => readFileSync(name, "utf8");
const json = name => JSON.parse(read(name));
const terms = json("content/terms.json");
const aup = terms.sections.find(s => s.id === "acceptable-use");
for (const category of [/pornography/i, /violence and gore/i, /hate speech/i, /child sexual abuse/i, /deepfakes and impersonation/i, /copyright and trademark/i]) {
  assert.ok(aup?.items?.some(item => category.test(item.title)), "Missing explicit AUP category " + category);
}
for (const [id, pattern] of [
  ["real-person-uploads", /explicit permission.*identifiable person/i],
  ["content-moderation", /Waffo Prompt Sift.*before results are released.*SeeAPI/i],
  ["content-reporting", /support form.*request a review/i],
  ["content-enforcement", /restrict or suspend cloud AI access/i],
]) {
  assert.match(terms.sections.find(section => section.id === id)?.body ?? "", pattern);
}
assert.match(terms.sections.find(s => s.id === "real-person-uploads")?.body ?? "", /before requesting cloud AI processing, you must confirm/i);
const privacyPage = json("content/privacy.json");
const privacy = JSON.stringify(privacyPage);
const retention = privacyPage.sections.find(s => s.id === "data-retention")?.body ??
  privacyPage.sections.find(s => s.title === "Data retention")?.body ??
  "";
assert.match(retention, /expires 24 hours after the job is created/i);
assert.match(retention, /hourly cleanup/i);
assert.match(retention, /not historical records/i);
assert.match(privacy, /60 days/);

for (const key of ["SeeAPI", "Waffo Prompt Sift", "fal", "Microsoft Clarity", "Google Analytics 4", "hash of screened image bytes"]) {
  assert.ok(privacy.includes(key), "Privacy disclosure missing " + key);
}
for (const url of [
  "https://www.cloudflare.com/privacypolicy/",
  "https://policies.google.com/privacy",
  "https://www.waffo.ai/privacy",
  "https://fal.ai/legal/privacy-policy",
  "https://www.seeapi.com/docs/data-handling/",
  "https://plausible.io/data-policy",
  "https://www.microsoft.com/en-US/privacy/privacystatement",
]) {
  assert.ok(privacy.includes(url), "Privacy disclosure missing provider policy link " + url);
}
assert.match(privacyPage.sections.find(s => s.id === "rights-contact")?.body ?? "", /request access.*correction.*deletion.*data portability.*restrict.*withdraw consent/i);
for (const page of ["about", "pricing"]) {
  const copy = JSON.stringify(json("content/" + page + ".json"));
  for (const model of ["FLUX.2 Turbo Edit", "FLUX.1 Kontext Pro", "Recraft Crisp Upscale"]) assert.ok(copy.includes(model), page + ": missing model " + model);
  assert.ok(copy.includes("/terms/#acceptable-use"), page + ": missing AUP link");
}
const contact = JSON.stringify(json("content/contact.json"));
assert.ok(contact.includes("Report unsafe content or appeal a safety decision"));
assert.ok(contact.includes("/terms/#acceptable-use"));
const editor = read("components/native/Editor.tsx");
assert.ok(editor.includes("data-ai-rights-confirmation"));
assert.ok(editor.includes("rightsConfirmed: aiRightsConfirmed"));
assert.ok(editor.includes("data-ai-output-disclosure"));
const root = process.argv[2];
if (root) {
  function html(path) { return read(join(root, path, "index.html")); }
  const termsPage = html("terms");
  for (const item of aup.items) assert.ok(termsPage.includes(item.title.replaceAll("&", "&amp;")), "Missing rendered AUP item: " + item.title);
  for (const id of ["acceptable-use", "real-person-uploads", "content-moderation", "content-reporting", "content-enforcement"]) {
    assert.ok(termsPage.includes('id="' + id + '"'), "Missing rendered AUP anchor " + id);
  }
  for (const page of ["about", "pricing"]) {
    for (const model of ["FLUX.2 Turbo Edit", "FLUX.1 Kontext Pro", "Recraft Crisp Upscale"]) assert.ok(html(page).includes(model), page + ": rendered model missing " + model);
  }
  assert.ok(html("contact").includes("Report unsafe content or appeal a safety decision"));
  assert.ok(html("privacy").includes("SeeAPI"));
  assert.ok(termsPage.includes('href="/contact/"'));
  for (const page of ["pricing","about","contact","privacy","terms","refunds"]) {
    assert.ok(html(page).includes('href="mailto:hello@dewatermarknow.com"'), page + ": visible support email link");
  }
  assert.ok(html("privacy").includes("24 hours after the job is created"));
}
console.log("PASS AUP, model disclosure, permission confirmation, reporting and privacy copy" + (root ? " (including exported pages)" : ""));
