import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parse } from "smol-toml";

const mode = process.argv[2];
const origin = "https://dewatermarknow.com";
const accountId = "3a3d021d510a1959014cd4cb6244763b";
const wrangler = "node_modules/wrangler/bin/wrangler.js";
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const env = {
  ...process.env,
  CLOUDFLARE_ACCOUNT_ID: accountId,
  NEXT_PUBLIC_BUILD_ENV: "production",
  NEXT_PUBLIC_SITE_URL: origin,
};
// Wrangler still accepts the deprecated alias. Never pass two account selectors.
delete env.CF_ACCOUNT_ID;

function run(command, args) {
  const result = spawnSync(command, args, { env, stdio: "inherit", shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

function checkConfig() {
  // Parsing rejects malformed TOML and duplicate keys/tables. Check the parsed
  // array length so a second production D1 table cannot hide behind the first.
  const config = parse(readFileSync("wrangler.toml", "utf8"));
  assert.equal(config.account_id, undefined, "Top-level account_id would affect preview");
  const production = config.env?.production;
  assert.equal(production?.name, "shipsite-site-prj-75a3d991-2c1-unwatermark-ai");
  assert.equal(production?.account_id, accountId, "Unexpected production account_id");
  assert.equal(production?.vars?.NEXT_PUBLIC_SITE_URL, origin);
  assert.equal(production?.vars?.SHIPSITE_ENVIRONMENT, "production");
  assert.equal(production?.vars?.WAFFO_MODE, "prod");
  assert.match(production?.vars?.WAFFO_LIVE_CATALOG_SHA256, /^[a-f0-9]{64}$/);
  assert.equal(config.env?.preview?.vars?.WAFFO_MODE, "test");
  assert.equal(production?.assets?.directory, "dist");
  assert.equal(production?.assets?.binding, "ASSETS");
  assert.ok(Array.isArray(production?.d1_databases), "Missing production D1 array");
  assert.equal(production.d1_databases.length, 1, "Expected exactly one production D1 binding");
  const [database] = production.d1_databases;
  assert.equal(database.binding, "DB");
  assert.equal(database.database_name, "unwatermark-ai-production");
  assert.equal(database.database_id, "0aaf2f2a-df6b-4406-b63c-f35f511a0916");
}

function checkDeployOverrides() {
  for (const [key, expected] of Object.entries({
    CLOUDFLARE_ACCOUNT_ID: accountId,
    CF_ACCOUNT_ID: accountId,
    NEXT_PUBLIC_BUILD_ENV: "production",
    NEXT_PUBLIC_SITE_URL: origin,
    CLOUDFLARE_ENV: "production",
  })) {
    if (Object.hasOwn(process.env, key)) {
      assert.equal(process.env[key], expected, `Conflicting external ${key}`);
    }
  }
}

function checkAccount() {
  const result = spawnSync(process.execPath, [wrangler, "whoami", "--json"], {
    env,
    encoding: "utf8",
    shell: false,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, "Wrangler account check failed");
  let identity;
  try {
    identity = JSON.parse(result.stdout);
  } catch {
    throw new Error("Wrangler account check returned invalid JSON");
  }
  assert.equal(identity.loggedIn, true, "Wrangler is not authenticated");
  assert.ok(
    Array.isArray(identity.accounts) && identity.accounts.some((account) => account.id === accountId),
    "Wrangler login cannot access the approved production account",
  );
  console.log("PASS Wrangler access to approved production account");
}

function checkSafetySecrets() {
  // Inspect names only. Publishing the new AIGC controls without these
  // bindings would intentionally disable paid cloud AI (fail closed).
  const result = spawnSync(process.execPath, [wrangler, "secret", "list", "--config", "wrangler.toml", "--env", "production"], {
    env, encoding: "utf8", shell: false,
  });
  assert.equal(result.status, 0, "Could not confirm production safety credentials");
  let secrets;
  try { secrets = JSON.parse(result.stdout); }
  catch { throw new Error("Production secret inventory returned invalid JSON"); }
  assert.ok(Array.isArray(secrets), "Production secret inventory unavailable");
  const names = new Set(secrets.map(secret => secret?.name));
  for (const name of ["SEEAPI_API_KEY", "FAL_KEY", "WAFFO_MERCHANT_ID", "WAFFO_PRIVATE_KEY", "WAFFO_PROD_PRIVATE_KEY"]) {
    assert.ok(names.has(name), "Missing production Worker secret: " + name);
  }
  console.log("PASS production payment and content safety credential bindings exist (names only)");
}

function verify() { run(process.execPath, ["scripts/check-seo-export.mjs", "production"]); }
function build() { run(npm, ["run", "build"]); }

if (mode === "reject") {
  console.error("Ambiguous deployment disabled. Use npm run deploy:prod after approval.");
  process.exit(1);
}
assert.ok(["build", "verify", "deploy", "check-config"].includes(mode), "Unknown release action");
if (mode === "deploy") assert.equal(process.argv.length, 3, "Unexpected deploy arguments");
checkConfig();
if (mode === "build") build();
if (mode === "verify") verify();
if (mode === "deploy") {
  checkDeployOverrides();
  build();
  verify();
  checkConfig();
  checkAccount();
  checkSafetySecrets();
  run(process.execPath, [wrangler, "deploy", "--config", "wrangler.toml", "--env", "production", "--keep-vars", "--dry-run"]);
  checkConfig();
  checkAccount();
  checkSafetySecrets();
  run(process.execPath, [wrangler, "deploy", "--config", "wrangler.toml", "--env", "production", "--keep-vars"]);
}
