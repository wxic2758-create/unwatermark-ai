import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const guard = join(repo, "scripts/release-guard.mjs");
const config = readFileSync(join(repo, "wrangler.toml"), "utf8");
const accountId = "3a3d021d510a1959014cd4cb6244763b";
const temp = spawnSync("mktemp", ["-d"], { encoding: "utf8" });
assert.equal(temp.status, 0, "mktemp -d failed");
const root = temp.stdout.trim();
assert.ok(root, "mktemp -d returned no directory");

function run(mode, cwd, env = {}) {
  return spawnSync(process.execPath, [guard, mode], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 30000,
  });
}

function expectFailure(label, result) {
  assert.notEqual(result.status, 0, `${label} unexpectedly passed: ${result.stdout}`);
  assert.equal(result.signal, null, `${label} was killed: ${result.error?.message}`);
  console.log("PASS", label);
}

function configCase(label, change) {
  writeFileSync(join(root, "wrangler.toml"), change(config));
  expectFailure(label, run("check-config", root));
}

try {
  writeFileSync(join(root, "wrangler.toml"), config);
  assert.equal(run("check-config", root).status, 0, "Approved config failed");
  console.log("PASS approved production config");

  configCase("wrong Worker name", (text) => text.replace(
    '[env.production]\nname = "shipsite-site-prj-75a3d991-2c1-unwatermark-ai"',
    '[env.production]\nname = "wrong-worker"',
  ));
  configCase("wrong production origin", (text) => text.replace(
    '[env.production.vars]\nNEXT_PUBLIC_SITE_URL = "https://dewatermarknow.com"',
    '[env.production.vars]\nNEXT_PUBLIC_SITE_URL = "https://wrong.example"',
  ));
  configCase("wrong production D1 ID", (text) => text.replace(
    'database_id = "0aaf2f2a-df6b-4406-b63c-f35f511a0916"',
    'database_id = "00000000-0000-0000-0000-000000000000"',
  ));
  configCase("wrong production account ID", (text) => text.replace(
    `[env.production]\nname = "shipsite-site-prj-75a3d991-2c1-unwatermark-ai"\naccount_id = "${accountId}"`,
    '[env.production]\nname = "shipsite-site-prj-75a3d991-2c1-unwatermark-ai"\naccount_id = "00000000000000000000000000000000"',
  ));
  configCase("missing production account ID", (text) => text.replace(
    `account_id = "${accountId}"\n`, "",
  ));
  configCase("top-level account ID affects preview", (text) => text.replace(
    'main = "worker.mjs"',
    'account_id = "00000000000000000000000000000000"\nmain = "worker.mjs"',
  ));
  configCase("wrong assets binding", (text) => text.replace(
    '[env.production.assets]\ndirectory = "dist"\nbinding = "ASSETS"',
    '[env.production.assets]\ndirectory = "dist"\nbinding = "WRONG"',
  ));
  configCase("missing production D1", (text) => text.replace(
    /\[\[env\.production\.d1_databases\]\][\s\S]*$/, "",
  ));
  configCase("second production D1 binding", (text) => text + '\n[[env.production.d1_databases]]\nbinding = "DB"\ndatabase_name = "other"\ndatabase_id = "00000000-0000-0000-0000-000000000000"\n');
  configCase("second production D1 with different binding", (text) => text + '\n[[env.production.d1_databases]]\nbinding = "OTHER"\ndatabase_name = "other"\ndatabase_id = "00000000-0000-0000-0000-000000000000"\n');
  configCase("duplicate binding key", (text) => text.replace(
    '[[env.production.d1_databases]]\nbinding = "DB"',
    '[[env.production.d1_databases]]\nbinding = "DB"\nbinding = "OTHER"',
  ));
  configCase("invalid TOML", (text) => text + "\n[env.production\n");

  const fixture = join(root, "deploy-fixture");
  mkdirSync(join(fixture, "scripts"), { recursive: true });
  mkdirSync(join(fixture, "node_modules/wrangler/bin"), { recursive: true });
  mkdirSync(join(fixture, "bin"), { recursive: true });
  writeFileSync(join(fixture, "wrangler.toml"), config);
  writeFileSync(join(fixture, "bin/npm"), `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.GUARD_TEST_LOG, "build\\n");
if (process.env.NEXT_PUBLIC_BUILD_ENV !== "production" || process.env.NEXT_PUBLIC_SITE_URL !== "https://dewatermarknow.com") process.exit(44);
if (process.env.FAIL_STEP === "build") process.exit(21);
`);
  chmodSync(join(fixture, "bin/npm"), 0o755);
  writeFileSync(join(fixture, "scripts/check-seo-export.mjs"), `import { appendFileSync } from "node:fs";
appendFileSync(process.env.GUARD_TEST_LOG, "verify\\n");
if (process.argv[2] !== "production" || process.env.NEXT_PUBLIC_BUILD_ENV !== "production") process.exit(44);
if (process.env.FAIL_STEP === "verify") process.exit(23);
`);
  writeFileSync(join(fixture, "node_modules/wrangler/bin/wrangler.js"), `const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
const log = process.env.GUARD_TEST_LOG;
if (process.env.CLOUDFLARE_ACCOUNT_ID !== "${accountId}" || process.env.CF_ACCOUNT_ID !== undefined) process.exit(44);
if (args[0] === "whoami") {
  const before = readFileSync(log, "utf8");
  appendFileSync(log, "whoami\\n");
  if (process.env.FAIL_STEP === "whoami") process.exit(27);
  const second = before.split("whoami").length > 1;
  const wrong = process.env.FAIL_STEP === "wrong-account" || (second && process.env.FAIL_STEP === "second-whoami");
  console.log(JSON.stringify({ loggedIn: true, accounts: [{ id: wrong ? "00000000000000000000000000000000" : "${accountId}" }] }));
} else if (args[0] === "secret" && args[1] === "list") {
  if (!args.includes("--env") || !args.includes("production")) process.exit(44);
  appendFileSync(log, "secret-list\\n");
  if (process.env.FAIL_STEP === "secret-list") process.exit(28);
  const names = ["FAL_KEY","WAFFO_MERCHANT_ID","WAFFO_PRIVATE_KEY"];
  if (process.env.FAIL_STEP !== "missing-live-key") names.push("WAFFO_PROD_PRIVATE_KEY");
  if (process.env.FAIL_STEP !== "missing-seeapi-key") names.push("SEEAPI_API_KEY");
  console.log(JSON.stringify(names.map(name => ({name, type:"secret_text"}))));
} else if (args[0] === "deploy") {
  if (!args.includes("--config") || !args.includes("wrangler.toml") || !args.includes("--env") || !args.includes("production")) process.exit(44);
  const dryRun = args.includes("--dry-run");
  appendFileSync(log, dryRun ? "dry-run\\n" : "deploy\\n");
  if (dryRun && process.env.FAIL_STEP === "dry-run") process.exit(25);
} else process.exit(44);
`);

  const log = join(fixture, "events.log");
  const baseEnv = { ...process.env, PATH: `${join(fixture, "bin")}:${process.env.PATH}`, GUARD_TEST_LOG: log };
  for (const key of ["CLOUDFLARE_ACCOUNT_ID", "CF_ACCOUNT_ID", "NEXT_PUBLIC_BUILD_ENV", "NEXT_PUBLIC_SITE_URL", "CLOUDFLARE_ENV", "FAIL_STEP"]) delete baseEnv[key];
  function deployCase(label, overrides, expectedEvents, success = false) {
    writeFileSync(log, "");
    const result = spawnSync(process.execPath, [guard, "deploy"], {
      cwd: fixture,
      env: { ...baseEnv, ...overrides },
      encoding: "utf8",
      timeout: 30000,
    });
    if (success) assert.equal(result.status, 0, `${label} failed: ${result.stderr}`);
    else expectFailure(label, result);
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").filter(Boolean), expectedEvents, `${label}: unexpected subprocess sequence`);
    if (success) console.log("PASS", label);
  }

  deployCase("conflicting CLOUDFLARE_ACCOUNT_ID", { CLOUDFLARE_ACCOUNT_ID: "00000000000000000000000000000000" }, []);
  deployCase("conflicting CF_ACCOUNT_ID", { CF_ACCOUNT_ID: "00000000000000000000000000000000" }, []);
  deployCase("conflicting build environment", { NEXT_PUBLIC_BUILD_ENV: "preview" }, []);
  deployCase("conflicting site URL", { NEXT_PUBLIC_SITE_URL: "https://wrong.example" }, []);
  deployCase("conflicting CLOUDFLARE_ENV", { CLOUDFLARE_ENV: "preview" }, []);
  deployCase("wrong logged-in account", { FAIL_STEP: "wrong-account" }, ["build", "verify", "whoami"]);
  deployCase("build subprocess failure", { FAIL_STEP: "build" }, ["build"]);
  deployCase("verify subprocess failure", { FAIL_STEP: "verify" }, ["build", "verify"]);
  deployCase("whoami subprocess failure", { FAIL_STEP: "whoami" }, ["build", "verify", "whoami"]);
  deployCase("missing production payment key blocks deployment", { FAIL_STEP: "missing-live-key" }, ["build", "verify", "whoami", "secret-list"]);
  deployCase("missing SeeAPI key blocks deployment", { FAIL_STEP: "missing-seeapi-key" }, ["build", "verify", "whoami", "secret-list"]);
  deployCase("secret list failure", { FAIL_STEP: "secret-list" }, ["build", "verify", "whoami", "secret-list"]);
  deployCase("dry-run subprocess failure", { FAIL_STEP: "dry-run" }, ["build", "verify", "whoami", "secret-list", "dry-run"]);
  deployCase("second account check failure", { FAIL_STEP: "second-whoami" }, ["build", "verify", "whoami", "secret-list", "dry-run", "whoami"]);
  deployCase("stubbed release sequence", {}, ["build", "verify", "whoami", "secret-list", "dry-run", "whoami", "secret-list", "deploy"], true);
} finally {
  rmSync(root, { recursive: true, force: true });
}
