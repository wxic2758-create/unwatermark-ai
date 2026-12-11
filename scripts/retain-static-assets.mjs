#!/usr/bin/env node
// Carry immutable browser assets through clean static exports. The live
// production site publishes the previous archive, so no runner cache or
// previous local dist directory is required. Never copy old pages or APIs.
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile, rename, copyFile, mkdtemp } from "node:fs/promises";
import { constants } from "node:fs";
import * as http from "node:http";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const HISTORY_PATH = "__shipsite/asset-history.json";
export const RETENTION_DAYS = 45;
const DAY = 86_400_000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;
const MAX_ASSETS = 10_000;
const MAX_TOTAL_BYTES = 250 * 1024 * 1024;
const STATIC_DIRS = ["_next/static", "__shipsite/static"];
const EXTENSIONS = /\.(?:css|js|mjs|woff2?|ttf|otf|eot|svg|png|jpe?g|webp|avif|gif|ico|wasm)$/i;

export function isRetainablePath(path) {
  if (typeof path !== "string" || path.length > 512 ||
      !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(path) ||
      path.split("/").some(part => part === "." || part === "..")) return false;
  // Next's immutable chunks and media. The build-ID manifests are also
  // immutable because their directory is unique to the generated release.
  if (/^_next\/static\/(chunks|media)\//.test(path)) return EXTENSIONS.test(path);
  if (/^_next\/static\/[A-Za-z0-9_-]{12,64}\/(?:_buildManifest|_ssgManifest|_clientMiddlewareManifest)\.js$/.test(path)) return true;
  return /^__shipsite\/static\/[A-Za-z0-9_-]+\.[0-9a-f]{16}\.(?:css|js)$/.test(path);
}

function digest(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
function today(now) { return now.toISOString().slice(0, 10); }
function dayNumber(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("invalid asset history date");
  const n = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(n) || today(new Date(n)) !== day) throw new Error("invalid asset history date: " + day);
  return n / DAY;
}

function parseIndex(raw, label, date) {
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error(label + ": invalid JSON"); }
  if (data?.version !== 1 || !Array.isArray(data.assets) || data.assets.length > MAX_ASSETS) {
    throw new Error(label + ": invalid asset history format");
  }
  const assets = new Map();
  for (const entry of data.assets) {
    if (!isRetainablePath(entry?.path) || !/^[0-9a-f]{64}$/.test(entry.sha256) ||
        !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > MAX_FILE_BYTES ||
        dayNumber(entry.lastSeen) > dayNumber(date) || assets.has(entry.path)) {
      throw new Error(label + ": invalid asset entry " + String(entry?.path));
    }
    assets.set(entry.path, { path: entry.path, sha256: entry.sha256, bytes: entry.bytes, lastSeen: entry.lastSeen });
  }
  const currentPaths = data.currentPaths ?? [];
  if (!Array.isArray(currentPaths) || new Set(currentPaths).size !== currentPaths.length ||
      currentPaths.some(path => !assets.has(path))) throw new Error(label + ": invalid currentPaths");
  return { assets, currentPaths: new Set(currentPaths) };
}

async function readOptional(path) {
  try { return await readFile(path); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
async function listCurrent(root) {
  const found = new Map();
  async function walk(path) {
    let entries;
    try { entries = await readdir(join(root, path), { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      const rel = path + "/" + entry.name;
      if (entry.isSymbolicLink()) throw new Error("unexpected symlink in static asset output: " + rel);
      if (entry.isDirectory()) await walk(rel);
      else if (entry.isFile() && isRetainablePath(rel)) found.set(rel, await readFile(join(root, rel)));
    }
  }
  for (const path of STATIC_DIRS) await walk(path);
  return found;
}

function assertBytes(entry, body, label) {
  if (body.length !== entry.bytes || digest(body) !== entry.sha256) {
    throw new Error(label + ": byte/hash mismatch for " + entry.path);
  }
}

// The history index exposes only public immutable files, not HTML, RSC
// payloads, API responses or any server-only state. All requests are pinned
// to the production origin; redirects would invalidate this guarantee.
async function fetchResponse(fetchImpl, origin, path) {
  const url = new URL(path, origin);
  if (url.origin !== origin || url.username || url.password) throw new Error("asset history: unexpected origin");
  // Do not drop history on temporary network or CDN errors. Retry twice
  // before failing the build, but never accept a response from another origin.
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = await fetchImpl(url.href, {
        redirect: "error", cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
        signal: AbortSignal.timeout(25_000),
      });
    } catch (error) {
      if (attempt === 2) throw new Error("asset history: request failed for " + path + ": " + error.message, { cause: error });
      continue;
    }
    if (res.url && new URL(res.url).origin !== origin) throw new Error("asset history: unexpected response origin");
    if (res.status >= 500 && attempt < 2) {
      await res.body?.cancel();
      continue;
    }
    return res;
  }
}

async function readBounded(res, max, label) {
  const stated = Number(res.headers.get("content-length"));
  if (stated > max) throw new Error(label + ": response too large");
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); throw new Error(label + ": response too large"); }
      parts.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(parts, size);
}
function contentType(res) { return (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase(); }
function expectedType(path, mime) {
  if (path.endsWith(".css")) return mime === "text/css";
  if (/\.(?:m?js)$/.test(path)) return ["text/javascript", "application/javascript", "application/x-javascript"].includes(mime);
  // For binary files the published SHA-256 is the decisive check.
  return Boolean(mime) && mime !== "text/html" && mime !== "application/json";
}
async function remoteAsset(fetchImpl, origin, entry) {
  const res = await fetchResponse(fetchImpl, origin, "/" + entry.path);
  if (!res.ok || !expectedType(entry.path, contentType(res))) {
    throw new Error("asset history: could not retrieve " + entry.path + " (HTTP " + res.status + ", " + contentType(res) + ")");
  }
  const body = await readBounded(res, Math.min(MAX_FILE_BYTES, entry.bytes), entry.path);
  assertBytes(entry, body, "production archive");
  return body;
}

function referencesInHtml(html, origin) {
  const refs = new Set();
  // Root-relative or absolute same-origin URLs from generated HTML, including
  // the Next flight payload. Never follow arbitrary links or third parties.
  for (const match of html.matchAll(/["']((?:https?:\/\/[A-Za-z0-9.:_-]+)?\/(?:_next\/static|__shipsite\/static)\/[A-Za-z0-9_./-]+)/g)) {
    const url = new URL(match[1], origin);
    const path = url.pathname.slice(1);
    if (url.origin === origin && isRetainablePath(path)) refs.add(path);
  }
  return refs;
}
async function bootstrapLive(fetchImpl, origin, paths, known) {
  const pathsFound = new Set();
  for (const path of paths) {
    const res = await fetchResponse(fetchImpl, origin, path);
    if (!res.ok || contentType(res) !== "text/html") throw new Error("asset history bootstrap: live page unavailable " + path + " (HTTP " + res.status + ")");
    const html = (await readBounded(res, MAX_MANIFEST_BYTES, path)).toString("utf8");
    for (const ref of referencesInHtml(html, origin)) pathsFound.add(ref);
  }
  if (!pathsFound.size) throw new Error("asset history bootstrap: no immutable references found on production");
  for (const path of pathsFound) {
    if (!known.has(path)) throw new Error("asset history bootstrap: live asset is not in the verified seed/current build: " + path + ". Capture the production asset set before deploying.");
  }
  // Even a familiar URL must still serve exactly the archived bytes.
  for (const path of pathsFound) await remoteAsset(fetchImpl, origin, known.get(path));
  return pathsFound;
}

export async function archiveStaticAssets({
  distDir = "dist", seedDir = "retained-assets", productionOrigin = "https://dewatermarknow.com",
  retentionDays = RETENTION_DAYS, now = new Date(), fetchImpl = fetch,
  bootstrapPaths = ["/"], offline = false,
} = {}) {
  const origin = new URL(productionOrigin).origin;
  if (origin !== productionOrigin || !origin.startsWith("https://")) throw new Error("asset history: expected HTTPS production origin");
  if (!Number.isInteger(retentionDays) || retentionDays < 30) throw new Error("asset history: retention must be at least 30 days");
  const date = today(now);
  const cutoff = dayNumber(date) - retentionDays;
  const fresh = await listCurrent(distDir);
  const localRaw = await readOptional(join(distDir, HISTORY_PATH));
  const local = localRaw ? parseIndex(localRaw, "local history", date) : null;
  // Idempotent if the postbuild step reruns on the same dist: don't renew
  // already-retained assets as if they were newly emitted by Next.
  const currentPaths = new Set([...fresh.keys()].filter(path => !local?.assets.has(path) || local.currentPaths.has(path)));
  if (!currentPaths.size) throw new Error("asset history: no current immutable build assets");
  const seedRaw = await readOptional(join(seedDir, "index.json"));
  const seed = seedRaw ? parseIndex(seedRaw, "seed archive", date) : null;
  const known = new Map();
  const entries = new Map();

  function merge(entry, active = false) {
    const existing = known.get(entry.path);
    if (existing && (existing.sha256 !== entry.sha256 || existing.bytes !== entry.bytes)) {
      throw new Error("asset history: immutable path collision: " + entry.path);
    }
    const latest = active ? date : existing && existing.lastSeen > entry.lastSeen ? existing.lastSeen : entry.lastSeen;
    const updated = { ...entry, lastSeen: latest };
    known.set(entry.path, updated);
    if (dayNumber(latest) >= cutoff) entries.set(entry.path, updated);
  }
  for (const entry of seed?.assets.values() ?? []) merge(entry);
  for (const [path, body] of fresh) {
    if (body.length > MAX_FILE_BYTES) throw new Error("asset history: asset exceeds size limit " + path);
    const record = local?.assets.get(path);
    if (record) assertBytes(record, body, "local history");
    merge({ path, bytes: body.length, sha256: digest(body), lastSeen: currentPaths.has(path) ? date : record.lastSeen });
  }

  let previous = null;
  if (!offline) {
    const res = await fetchResponse(fetchImpl, origin, "/" + HISTORY_PATH);
    if (res.status === 404) {
      await res.body?.cancel();
      // First rollout: the committed archive includes the exact current public
      // release. Do not silently bootstrap from an unrelated/unknown release.
      const live = await bootstrapLive(fetchImpl, origin, bootstrapPaths, known);
      for (const path of live) merge(known.get(path), true);
      console.log("retain-static-assets: verified production bootstrap (" + live.size + " referenced assets)");
    } else {
      if (!res.ok || contentType(res) !== "application/json") throw new Error("asset history: production index unavailable (HTTP " + res.status + ")");
      previous = parseIndex(await readBounded(res, MAX_MANIFEST_BYTES, HISTORY_PATH), "production history", date);
      for (const entry of previous.assets.values()) {
        // Assets of the still-current live version may have been deployed
        // months ago. Their retention clock starts when superseded, not built.
        if (previous.currentPaths.has(entry.path) || dayNumber(entry.lastSeen) >= cutoff) {
          merge(entry, previous.currentPaths.has(entry.path));
        }
      }
    }
  }
  if (entries.size > MAX_ASSETS || [...entries.values()].reduce((sum, entry) => sum + entry.bytes, 0) > MAX_TOTAL_BYTES) {
    throw new Error("asset history exceeds archive budget; use durable external storage before deploying");
  }
  const sorted = [...entries.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const manifest = { version: 1, assets: sorted, currentPaths: [...currentPaths].sort() };
  const manifestBody = JSON.stringify(manifest) + "\n";
  if (Buffer.byteLength(manifestBody) > MAX_MANIFEST_BYTES) throw new Error("asset history index exceeds size limit");

  // Stage and verify the entire restoration first. A failed download cannot
  // leave partial history in dist to be mistaken for a new release on retry.
  const pending = [...entries.values()].filter(entry => !fresh.has(entry.path));
  const count = pending.length;
  if (pending.length) {
    const staging = await mkdtemp(join(dirname(resolve(distDir)), ".asset-history-stage-"));
    const installed = [];
    let i = 0;
    async function restore() {
      while (i < pending.length) {
        const entry = pending[i++];
        let body;
        if (seed?.assets.has(entry.path)) {
          body = await readFile(join(seedDir, "files", entry.path));
          assertBytes(entry, body, "seed archive");
        } else {
          if (offline || !previous?.assets.has(entry.path)) throw new Error("asset history: no source for " + entry.path);
          body = await remoteAsset(fetchImpl, origin, entry);
        }
        const target = join(staging, entry.path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, body, { flag: "wx" });
      }
    }
    try {
      const results = await Promise.allSettled(Array.from({ length: Math.min(6, pending.length) }, restore));
      const failed = results.find(result => result.status === "rejected");
      if (failed) throw failed.reason;
      for (const entry of pending) {
        const target = join(distDir, entry.path);
        await mkdir(dirname(target), { recursive: true });
        await copyFile(join(staging, entry.path), target, constants.COPYFILE_EXCL);
        installed.push(target);
      }
    } catch (error) {
      await Promise.all(installed.map(target => rm(target, { force: true })));
      throw error;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  // Only remove expired files written by a prior run of this script in dist;
  // never delete a source file or a file emitted by the current export.
  for (const path of fresh.keys()) {
    if (!entries.has(path) && !currentPaths.has(path)) await rm(join(distDir, path));
  }
  const target = join(distDir, HISTORY_PATH);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target + ".tmp", manifestBody);
  await rename(target + ".tmp", target);
  console.log("retain-static-assets: " + currentPaths.size + " current, " + (entries.size - currentPaths.size) + " retained (" + count + " restored), " + retentionDays + "-day window" + (offline ? " — OFFLINE, NOT FOR DEPLOYMENT" : ""));
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    // Newer Node versions can honor the runner's standard HTTP(S) proxy
    // configuration for fetch. Keep compatibility with the project's Node
    // 22 minimum, where this API may not exist.
    if (process.env.HTTPS_PROXY || process.env.https_proxy) http.setGlobalProxyFromEnv?.();
    const config = JSON.parse(await readFile("lib/site-config.json", "utf8"));
    const paths = [...new Set(config.routes?.filter(route => route.publicExposure !== false).map(route => route.path) ?? ["/"])];
    await archiveStaticAssets({
      distDir: process.argv[2] ?? "dist",
      bootstrapPaths: paths,
    });
  } catch (error) {
    console.error("retain-static-assets: " + (error?.message ?? error));
    process.exitCode = 1;
  }
}
