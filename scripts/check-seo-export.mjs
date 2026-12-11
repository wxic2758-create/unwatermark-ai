// Run after a static build: node scripts/check-seo-export.mjs production
// or: node scripts/check-seo-export.mjs preview
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const mode = process.argv[2];
assert.ok(["production", "preview"].includes(mode), "Specify production or preview");
const config = JSON.parse(readFileSync("lib/site-config.json", "utf8"));
const origin = new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://" + config.domain).origin;
const read = p => readFileSync(join("dist", p), "utf8");
const tags = (html, name) => [...html.matchAll(new RegExp("<" + name + "\\b[^>]*>", "gi"))].map(m => m[0]);
const attr = (tag, key) => tag.match(new RegExp("\\s" + key + '=["\x27]([^"\x27]*)["\x27]', "i"))?.[1];
for (const route of config.routes) {
  const path = route.path.replace(/^\/+|\/+$/g, "");
  const html = read(join(path, "index.html"));
  const robots = tags(html, "meta").filter(t => attr(t, "name")?.toLowerCase() === "robots");
  assert.equal(robots.length, 1, route.path + ": expected exactly one robots meta");
  for (const tag of robots) {
    const directives = (attr(tag, "content") || "").toLowerCase().split(/[\s,]+/);
    const index = mode === "production" && route.index !== false;
    assert.ok(directives.includes(index ? "index" : "noindex"), route.path + ": wrong index policy");
    assert.ok(!directives.includes(index ? "noindex" : "index"), route.path + ": conflicting index policy");
    assert.ok(directives.includes(mode === "preview" ? "nofollow" : "follow"), route.path + ": wrong follow policy");
    assert.ok(!directives.includes(mode === "preview" ? "follow" : "nofollow"), route.path + ": conflicting follow policy");
  }
  const canon = tags(html, "link").filter(t => attr(t, "rel") === "canonical");
  assert.equal(canon.length, 1, route.path + ": canonical count");
  assert.equal(attr(canon[0], "href"), new URL(route.canonical || route.path, origin).href);
  assert.ok(!html.includes("<title>Shipsite Generated Site</title>"), route.path + ": template title");
  console.log("PASS", route.path);
}
const sitemap = read("sitemap.xml");
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
for (const route of config.routes) {
  assert.equal(urls.includes(new URL(route.path, origin).href), route.index !== false, route.path + ": sitemap membership");
}
assert.ok(urls.every(url => new URL(url).origin === origin), "Sitemap origin mismatch");
assert.ok(read("robots.txt").includes(origin + "/sitemap.xml"), "Robots sitemap mismatch");
console.log("PASS sitemap and robots");
