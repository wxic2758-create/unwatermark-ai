import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const mode = process.argv[2];
const origin = "https://dewatermarknow.com";
const env = { ...process.env, NEXT_PUBLIC_BUILD_ENV: "production", NEXT_PUBLIC_SITE_URL: origin };
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
function run(command, args) {
  const result = spawnSync(command, args, { env, stdio: "inherit", shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
function checkConfig() {
  // Fail closed against the currently approved, simple TOML section layout.
  // This is a source-config check, not proof of remote account or bindings.
  const toml = readFileSync("wrangler.toml", "utf8");
  const section = (name) => {
    const lines = toml.split(/\r?\n/);
    const start = lines.findIndex(line => line.trim() === name);
    assert.ok(start >= 0, "Missing section " + name);
    const end = lines.findIndex((line, i) => i > start && /^\s*\[/.test(line));
    return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
  };
  const requireValue = (body, key, value) => {
    const matches = [...body.matchAll(new RegExp("^\\s*" + key + '\\s*=\\s*"([^"]+)"\\s*(?:#.*)?$', "gm"))];
    assert.equal(matches.length, 1, "Missing or ambiguous " + key);
    assert.equal(matches[0][1], value, "Unexpected " + key);
  };
  requireValue(section("[env.production]"), "name", "shipsite-site-prj-75a3d991-2c1-unwatermark-ai");
  requireValue(section("[env.production.vars]"), "NEXT_PUBLIC_SITE_URL", origin);
  requireValue(section("[env.production.vars]"), "SHIPSITE_ENVIRONMENT", "production");
  requireValue(section("[env.production.assets]"), "directory", "dist");
  requireValue(section("[env.production.assets]"), "binding", "ASSETS");
  requireValue(section("[[env.production.d1_databases]]"), "binding", "DB");
  requireValue(section("[[env.production.d1_databases]]"), "database_name", "unwatermark-ai-production");
  requireValue(section("[[env.production.d1_databases]]"), "database_id", "0aaf2f2a-df6b-4406-b63c-f35f511a0916");
}
function verify() { run(process.execPath, ["scripts/check-seo-export.mjs", "production"]); }
function build() { run(npm, ["run", "build"]); }
if (mode === "reject") {
  console.error("Ambiguous deployment disabled. Use npm run deploy:prod after approval.");
  process.exit(1);
}
assert.ok(["build", "verify", "deploy", "check-config"].includes(mode), "Unknown release action");
checkConfig();
if (mode === "build") build();
if (mode === "verify") verify();
if (mode === "deploy") {
  // No deployment if any preceding command fails. Never rebuild after verify.
  build();
  verify();
  run(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "deploy", "--env", "production", "--dry-run"]);
  run(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "deploy", "--env", "production"]);
}
