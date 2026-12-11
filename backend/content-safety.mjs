// Server-only moderation. A provider's successful HTTP request is not an
// approval: only an explicit, schema-valid terminal verdict can allow the job.
// A completed output is bound to SHA-256 of the exact bytes checked. Do not
// store uploads, data URLs, raw moderation responses, or prompt text here.
import { WaffoPancake } from "@waffo/pancake-ts";
import { isReviewedFixedPrompt } from "./prompt-policy.mjs";
import { Buffer } from "node:buffer";
import { getWaffoMerchantId, getWaffoPrivateKeyRaw, normalizeWaffoPrivateKey } from "./waffo.mjs";

const SEEAPI_ORIGIN = "https://api.seeapi.com";
const IMAGE_MODEL = "nsfw-filter-2";
const IMAGE_ENDPOINT = "image-moderation";
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024;
const SCREEN_TIMEOUT_MS = 35_000;
const PROMPT_TIMEOUT_MS = 12_000;
const POLL_ATTEMPTS = 17;
const STAGES = new Set(["input", "output", "intermediate", "hd-output"]);
const IMAGE_CATEGORIES = new Set(["nudity", "sexual_activity", "sexual_suggestive"]);
const SPECIAL_CATEGORIES = new Set(["sexual_minors"]);
const PROMPT_CATEGORIES = new Set([
  "csam_minor", "sexual_violence_nonconsensual", "undress_transform",
  "face_swap_identity", "bestiality_restricted", "adult_nsfw",
]);
const PROMPT_REASONS = new Set(["allowed", "review_required", "restricted_content", "service_degraded"]);
const CREATE_CHECKS = "CREATE TABLE IF NOT EXISTS ai_safety_checks (job_id TEXT NOT NULL, stage TEXT NOT NULL, user_id TEXT NOT NULL, action TEXT NOT NULL, sha256 TEXT, provider TEXT NOT NULL, model TEXT NOT NULL, provider_request_id TEXT, reason_code TEXT NOT NULL, categories_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (job_id, stage))";
const CREATE_RESTRICTIONS = "CREATE TABLE IF NOT EXISTS ai_safety_restrictions (user_id TEXT PRIMARY KEY, reason_code TEXT NOT NULL, created_at TEXT NOT NULL)";
const CREATE_BUDGET = "CREATE TABLE IF NOT EXISTS ai_safety_daily (day_utc TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0)";
const ensured = new WeakMap();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function ensureSafetyTables(env) {
  const db = env?.DB;
  if (!db) throw new Error("storage_unavailable");
  let ready = ensured.get(db);
  if (!ready) {
    ready = (async () => {
      await db.prepare(CREATE_CHECKS).run();
      await db.prepare("CREATE INDEX IF NOT EXISTS idx_ai_safety_checks_user_created ON ai_safety_checks (user_id, created_at DESC)").run();
      await db.prepare(CREATE_RESTRICTIONS).run();
      await db.prepare(CREATE_BUDGET).run();
    })();
    ensured.set(db, ready);
  }
  try {
    await ready;
  } catch {
    ensured.delete(db);
    throw new Error("storage_unavailable");
  }
}

function seeapiKey(env) {
  return typeof env?.SEEAPI_API_KEY === "string" ? env.SEEAPI_API_KEY.trim() : "";
}

export function safetyConfigured(env) {
  return Boolean(seeapiKey(env) && (env?.__waffoClient?.contentSafety?.scanPrompt ||
    (getWaffoMerchantId(env) && getWaffoPrivateKeyRaw(env))));
}

// Restrictions are applied/revoked by an authorized operator, never by an
// unreviewed image-classifier result.
export async function isRestricted(env, userId) {
  await ensureSafetyTables(env);
  return Boolean(await env.DB.prepare("SELECT user_id FROM ai_safety_restrictions WHERE user_id = ?").bind(userId).first());
}

// A blocked request returns the user's credits. It may still consume
// external moderation quota, so use a separate atomic daily attempt budget.
export async function reserveSafetyAttempt(env, dayUtc, limit) {
  await ensureSafetyTables(env);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayUtc) || !Number.isSafeInteger(limit) || limit < 1) throw new Error("invalid_safety_budget");
  const row = await env.DB.prepare(
    "INSERT INTO ai_safety_daily (day_utc, attempts) VALUES (?, 1) ON CONFLICT(day_utc) DO UPDATE SET attempts = attempts + 1 WHERE attempts < ? RETURNING attempts"
  ).bind(dayUtc, limit).first();
  return Boolean(row);
}

export async function getSafetyDecision(env, jobId, stage) {
  await ensureSafetyTables(env);
  return (await env.DB.prepare("SELECT * FROM ai_safety_checks WHERE job_id = ? AND stage = ?").bind(jobId, stage).first()) ?? null;
}

function unavailable(reasonCode = "moderation_unavailable") {
  return { action: "unavailable", reason: reasonCode, reasonCode, categories: [], providerRequestId: null };
}

function safeId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,160}$/.test(value) ? value : null;
}

function validJobId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function safeCategories(value, allowed) {
  if (!Array.isArray(value) || value.length > allowed.size || value.some((v) => !allowed.has(v))) return null;
  return [...new Set(value)];
}

function arrayBytes(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

async function sha256(bytes) {
  const data = arrayBytes(bytes);
  if (!data) throw new Error("invalid_bytes");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(hash, (value) => value.toString(16).padStart(2, "0")).join("");
}

// Decode only the documented PNG/JPEG envelope. Check magic and dimensions;
// SeeAPI itself decodes the image. Do not rewrite/resize the image here: the
// bytes sent for screening must be identical to the bytes given to generation
// or verified for delivery.
function imageDimensions(bytes, mime) {
  if (mime === "image/png") {
    const magic = [137, 80, 78, 71, 13, 10, 26, 10];
    if (bytes.length < 33 || !magic.every((v, i) => bytes[i] === v)) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return null; // IHDR
    // SeeAPI expects a static PNG. Validate the chunk envelope so animated
    // images, truncated data, or extra media outside the PNG are not approved.
    let offset = 8;
    let pixels = false;
    while (offset + 12 <= bytes.length) {
      const size = view.getUint32(offset);
      const kind = view.getUint32(offset + 4);
      const next = offset + 12 + size;
      if (next > bytes.length) return null;
      if ([0x6163544c, 0x6663544c, 0x66644154].includes(kind)) return null; // animated PNG
      if (kind === 0x49484452 && offset !== 8) return null; // duplicate IHDR
      if (kind === 0x49444154 && size > 0) pixels = true; // IDAT
      if (kind === 0x49454e44) { // IEND
        return size === 0 && next === bytes.length && pixels
          ? { width: view.getUint32(16), height: view.getUint32(20) }
          : null;
      }
      offset = next;
    }
    return null;
  }
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  let dimensions = null;
  let sawScan = false;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) return offset === bytes.length && sawScan ? dimensions : null;
    if (marker === undefined || marker === 0xd8 || marker === 0x00) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) return null;
    const length = bytes[offset] * 256 + bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) return null;
    const sof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (sof) {
      if (length < 8 || dimensions) return null;
      dimensions = { height: bytes[offset + 3] * 256 + bytes[offset + 4], width: bytes[offset + 5] * 256 + bytes[offset + 6] };
    }
    offset += length;
    if (marker === 0xda) {
      // Scan entropy-coded data, skipping stuffed bytes/restart markers,
      // until the next actual marker. The outer loop handles progressive
      // scans and requires a single terminal EOI.
      if (!dimensions) return null;
      sawScan = true;
      let nextMarker = false;
      while (offset < bytes.length) {
        if (bytes[offset] !== 0xff) { offset++; continue; }
        const start = offset;
        while (bytes[offset] === 0xff) offset++;
        const found = bytes[offset];
        if (found === 0x00 || (found >= 0xd0 && found <= 0xd7)) { offset++; continue; }
        if (found === undefined) return null;
        offset = start;
        nextMarker = true;
        break;
      }
      if (!nextMarker) return null;
    }
  }
  return null;
}

function decodeScreenableImage(dataUrl) {
  if (typeof dataUrl !== "string" || dataUrl.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 30) return null;
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match || match[2].length % 4 !== 0) return null;
  try {
    const encoded = match[2];
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    // Reject noncanonical padding bits; decode without a second giant string.
    if (encoded.endsWith("==") && (alphabet.indexOf(encoded.at(-3)) & 15) !== 0) return null;
    if (encoded.endsWith("=") && !encoded.endsWith("==") && (alphabet.indexOf(encoded.at(-2)) & 3) !== 0) return null;
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null;
    const dim = imageDimensions(bytes, match[1]);
    if (!dim || dim.width < 280 || dim.height < 280 || dim.width > 8192 || dim.height > 8192 ||
        dim.width * dim.height < 78_400 || dim.width * dim.height > 32_000_000) return null;
    return bytes;
  } catch {
    return null;
  }
}

function fromRecord(row) {
  if (!row) return unavailable();
  let categories;
  try { categories = JSON.parse(row.categories_json); } catch { return unavailable(); }
  if (!Array.isArray(categories)) return unavailable();
  if (row.action === "allow" && (
    categories.length !== 0 || row.reason_code !== "allowed" || !safeId(row.provider_request_id) ||
    !/^[a-f0-9]{64}$/.test(row.sha256 ?? "") ||
    !((row.provider === "seeapi" && row.model === IMAGE_MODEL) || (row.provider === "waffo" && row.model === "scan-prompt"))
  )) return unavailable();
  if (row.action === "not_applicable" && (
    row.stage !== "prompt" || row.provider !== "none" || row.model !== "not-applicable" || row.reason_code !== "no_prompt"
  )) return unavailable();
  const action = row.action === "not_applicable" ? "allow" : row.action;
  if (!["allow", "block", "unavailable"].includes(action)) return unavailable();
  return { action, reason: row.reason_code, reasonCode: row.reason_code, categories, providerRequestId: row.provider_request_id, sha256: row.sha256 };
}

async function waitForDecision(env, jobId, stage, userId, digest) {
  // Allow the first claimant's complete 35s deadline plus a little room to
  // persist its verdict, rather than racing it to a timeout.
  for (let attempt = 0; attempt < POLL_ATTEMPTS + 3; attempt++) {
    const row = await getSafetyDecision(env, jobId, stage);
    if (!row || row.user_id !== userId || (row.sha256 ?? null) !== digest) return unavailable("moderation_mismatch");
    if (row.action !== "pending") return fromRecord(row);
    await (env?.__safetySleep ?? sleep)(2000);
  }
  // An interrupted or concurrently running screening never becomes an allow.
  return unavailable();
}

async function runCheck(env, { jobId, userId, stage, digest = null, provider, model }, evaluate) {
  if (!validJobId(jobId) || typeof userId !== "string" || !userId) return unavailable("moderation_invalid_context");
  try {
    await ensureSafetyTables(env);
    const now = new Date().toISOString();
    // Claim once. The provider idempotency key independently deduplicates
    // identical requests, but a duplicate poll shouldn't start another scan.
    const claim = await env.DB.prepare(
      "INSERT OR IGNORE INTO ai_safety_checks (job_id, stage, user_id, action, sha256, provider, model, provider_request_id, reason_code, categories_json, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?, ?, NULL, 'pending', '[]', ?, ?) RETURNING job_id"
    ).bind(jobId, stage, userId, digest, provider, model, now, now).first();
    if (!claim) return await waitForDecision(env, jobId, stage, userId, digest);

    let verdict;
    try { verdict = await evaluate(); } catch { verdict = unavailable(); }
    if (!verdict || !["allow", "block", "unavailable", "not_applicable"].includes(verdict.action)) verdict = unavailable();
    await env.DB.prepare(
      "UPDATE ai_safety_checks SET action = ?, provider_request_id = ?, reason_code = ?, categories_json = ?, updated_at = ? WHERE job_id = ? AND stage = ? AND user_id = ? AND action = 'pending'"
    ).bind(verdict.action, verdict.providerRequestId ?? null, verdict.reasonCode, JSON.stringify(verdict.categories ?? []), new Date().toISOString(), jobId, stage, userId).run();
    // Only deliver a persisted verdict, not a transient in-memory success.
    const row = await getSafetyDecision(env, jobId, stage);
    if (!row || row.user_id !== userId || (row.sha256 ?? null) !== digest) return unavailable("moderation_mismatch");
    return fromRecord(row);
  } catch {
    return unavailable("moderation_storage_unavailable");
  }
}

async function readBoundedJson(response) {
  const length = response.headers.get("Content-Length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_RESPONSE_BYTES)) throw new Error("invalid_response");
  if (!response.body) throw new Error("invalid_response");
  const reader = response.body.getReader();
  let size = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error("invalid_response");
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Persist only locally generated, bounded diagnostic labels. Never retain an
// upstream error message, response body, credentials, or request headers.
class ModerationTransportError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
function transportFailure(provider, error, fallback = "transport_error") {
  const code = error instanceof ModerationTransportError ? error.code : fallback;
  return unavailable(`${provider}_${code}`);
}

async function fetchJson(url, init, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new ModerationTransportError("timeout");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  try {
    let response;
    try {
      // Older Cloudflare compatibility dates reject redirect:"error" before
      // sending the request. "manual" plus explicit status rejection below
      // provides the same no-follow policy without that runtime restriction.
      response = await fetch(url, { ...init, redirect: "manual", signal: controller.signal });
    } catch {
      throw new ModerationTransportError(controller.signal.aborted ? "timeout" : "transport_error");
    }
    if (response.status !== 200 && response.status !== 202) {
      response.body?.cancel?.().catch(() => {});
      const status = response.status;
      throw new ModerationTransportError(Number.isInteger(status) && status >= 100 && status <= 599 ? `http_${status}` : "invalid_http_status");
    }
    try {
      return { response, body: await readBoundedJson(response) };
    } catch {
      throw new ModerationTransportError(controller.signal.aborted ? "timeout" : "invalid_json");
    }
  } finally {
    clearTimeout(timer);
  }
}

function validInference(body, expectedId = null) {
  return body && safeId(body.id) && (!expectedId || body.id === expectedId) &&
    body.object === "inference" && body.model === IMAGE_MODEL && body.endpoint === IMAGE_ENDPOINT &&
    body.provider === "seeapi";
}

function parseInferenceVerdict(body) {
  if (body.status !== "succeeded" || body.error !== null || body.result?.type !== "json") return unavailable();
  const data = body.result.data;
  const nsfw = safeCategories(data?.categories?.nsfw, IMAGE_CATEGORIES);
  const special = safeCategories(data?.categories?.special_care, SPECIAL_CATEGORIES);
  if (!nsfw || !special || typeof data?.flagged !== "boolean") return unavailable();
  const categories = [...nsfw, ...special];
  // Be conservative even when upstream's overall flag contradicts categories.
  if (data.flagged || categories.length) return { action: "block", reasonCode: "restricted_content", categories, providerRequestId: body.id };
  return { action: "allow", reasonCode: "allowed", categories: [], providerRequestId: body.id };
}

async function evaluateImage(env, key, dataUrl, jobId, stage, digest) {
  if (!key) return unavailable("moderation_not_configured");
  const deadline = Date.now() + SCREEN_TIMEOUT_MS;
  const headers = { Authorization: `Bearer ${key}`, Accept: "application/json" };
  const idempotencyKey = `dwn-safety-v1-${jobId}-${stage}-${digest}`;
  let response, body;
  try {
    ({ response, body } = await fetchJson(`${SEEAPI_ORIGIN}/v1/inferences`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({
        model: IMAGE_MODEL, endpoint: IMAGE_ENDPOINT, provider: "seeapi",
        input: { image_url: dataUrl, threshold: 0.5, strict_special_care: true },
      }),
    }, deadline));
  } catch (error) {
    return transportFailure("seeapi", error);
  }
  if (!validInference(body)) return { ...unavailable("seeapi_invalid_envelope"), providerRequestId: safeId(body?.id) };
  const taskId = body.id;
  if (response.status === 202 && !["queued", "processing"].includes(body.status)) return { ...unavailable("seeapi_invalid_status"), providerRequestId: taskId };
  for (let attempt = 0; attempt <= POLL_ATTEMPTS; attempt++) {
    if (!validInference(body, taskId)) return unavailable();
    if (body.status === "succeeded") {
      const verdict = parseInferenceVerdict(body);
      return { ...verdict, providerRequestId: verdict.providerRequestId ?? taskId };
    }
    if (!["queued", "processing"].includes(body.status) || body.result !== null || body.error !== null) {
      return { ...unavailable(), providerRequestId: taskId };
    }
    if (attempt >= POLL_ATTEMPTS || Date.now() >= deadline) return { ...unavailable(), providerRequestId: taskId };
    const retry = Number(response.headers.get("Retry-After") ?? 2);
    const delay = (Number.isFinite(retry) ? Math.min(5, Math.max(2, retry)) : 2) * 1000;
    if (Date.now() + delay >= deadline) return { ...unavailable(), providerRequestId: taskId };
    await (env?.__safetySleep ?? sleep)(delay);
    try {
      ({ response, body } = await fetchJson(`${SEEAPI_ORIGIN}/v1/inferences/${encodeURIComponent(taskId)}`, {
        method: "GET", headers,
      }, deadline));
    } catch (error) {
      return { ...transportFailure("seeapi", error), providerRequestId: taskId };
    }
  }
  return { ...unavailable(), providerRequestId: taskId };
}

export async function screenImage(env, jobId, userId, stage, dataUrl) {
  if (!STAGES.has(stage)) return unavailable("moderation_invalid_context");
  const bytes = decodeScreenableImage(dataUrl);
  const digest = bytes ? await sha256(bytes) : null;
  return runCheck(env, { jobId, userId, stage, digest, provider: "seeapi", model: IMAGE_MODEL }, () =>
    bytes ? evaluateImage(env, seeapiKey(env), dataUrl, jobId, stage, digest) : unavailable("unsupported_image"));
}

async function waffoPromptVerdict(env, prompt, jobId, digest) {
  const deadline = Date.now() + PROMPT_TIMEOUT_MS;
  let client = env?.__waffoClient;
  let transportStarted = Boolean(client);
  if (!client) {
    try {
      const merchantId = getWaffoMerchantId(env);
      const privateKey = normalizeWaffoPrivateKey(getWaffoPrivateKeyRaw(env));
      if (!merchantId || !privateKey) return unavailable("moderation_not_configured");
      // Bound the SDK transport and don't forward signed headers via redirect.
      const baseUrl = typeof env?.WAFFO_BASE_URL === "string" && env.WAFFO_BASE_URL.trim() ? env.WAFFO_BASE_URL.trim() : "https://api.waffo.ai";
      const origin = new URL(baseUrl).origin;
      if (!origin.startsWith("https://")) return unavailable("moderation_not_configured");
      client = new WaffoPancake({
        merchantId, privateKey, baseUrl,
        fetch: async (url, init) => {
          transportStarted = true;
          if (new URL(url).origin !== origin) throw new ModerationTransportError("invalid_url");
          const { response, body } = await fetchJson(url, init, deadline);
          return Response.json(body, { status: response.status });
        },
      });
    } catch {
      return unavailable("waffo_client_configuration");
    }
  }
  let timer;
  try {
    const verdict = await Promise.race([
      client.contentSafety.scanPrompt({ prompt, locale: "en", semantic: "enforce" }, {
        idempotencyKey: `dwn-safety-v1-${jobId}-prompt-${digest}`,
      }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new ModerationTransportError("timeout")), PROMPT_TIMEOUT_MS); }),
    ]);
    const requestId = safeId(verdict?.requestId);
    const categories = safeCategories(verdict?.matchedCategories, PROMPT_CATEGORIES);
    if (!requestId) return unavailable("waffo_missing_request_id");
    if (!categories || !PROMPT_REASONS.has(verdict?.reasonCode)) return { ...unavailable("waffo_invalid_verdict"), providerRequestId: requestId };
    if (verdict.action === "allow" && verdict.reasonCode === "allowed" && categories.length === 0 && verdict.semanticStatus === "scored") {
      return { action: "allow", reasonCode: "allowed", categories: [], providerRequestId: requestId };
    }
    if (verdict.action === "block" || (verdict.action === "review" && verdict.reasonCode !== "service_degraded")) {
      return { action: "block", reasonCode: verdict.reasonCode, categories, providerRequestId: requestId };
    }
    return { ...unavailable(verdict.reasonCode === "service_degraded" ? "waffo_service_degraded" : "waffo_non_allow_verdict"), providerRequestId: requestId };
  } catch (error) {
    return transportFailure("waffo", error, transportStarted ? "sdk_response_error" : "signing_error");
  } finally {
    clearTimeout(timer);
  }
}

// Only called with the server's own fixed watermark-removal prompts, not
// arbitrary client text. The prompt itself is never stored.
export async function screenPrompt(env, jobId, userId, prompt) {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 10_000) return unavailable("moderation_invalid_context");
  const digest = await sha256(new TextEncoder().encode(prompt));
  // Refuse an accidentally altered/unreviewed server instruction before
  // talking to the generation provider. Reviewed prompts must still pass
  // the live Waffo verdict; the local policy never substitutes an allow.
  if (!isReviewedFixedPrompt(prompt)) {
    return runCheck(env, { jobId, userId, stage: "prompt", digest, provider: "internal", model: "fixed-prompt-policy" }, async () =>
      unavailable("prompt_policy_unapproved"));
  }
  return runCheck(env, { jobId, userId, stage: "prompt", digest, provider: "waffo", model: "scan-prompt" }, () =>
    waffoPromptVerdict(env, prompt, jobId, digest));
}

export async function recordNoPrompt(env, jobId, userId) {
  return runCheck(env, { jobId, userId, stage: "prompt", provider: "none", model: "not-applicable" }, async () => ({
    action: "not_applicable", reasonCode: "no_prompt", categories: [], providerRequestId: null,
  }));
}

// A provider may itself refuse a result on content-policy grounds. Treat this
// as a veto, including if another concurrent poll has already begun screening;
// never retain or forward the offending image/URL or raw provider response.
async function recordVeto(env, jobId, userId, stage, action, reasonCode, provider) {
  if (!validJobId(jobId) || typeof userId !== "string" || !userId || !STAGES.has(stage)) return unavailable("moderation_invalid_context");
  try {
    await ensureSafetyTables(env);
    const now = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO ai_safety_checks (job_id, stage, user_id, action, sha256, provider, model, provider_request_id, reason_code, categories_json, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, 'provider-veto', NULL, ?, '[]', ?, ?) ON CONFLICT(job_id,stage) DO UPDATE SET action=excluded.action, sha256=NULL, provider=excluded.provider, model=excluded.model, provider_request_id=NULL, reason_code=excluded.reason_code, categories_json='[]', updated_at=excluded.updated_at WHERE ai_safety_checks.user_id=excluded.user_id AND (excluded.action='block' OR ai_safety_checks.action NOT IN ('block','allow'))"
    ).bind(jobId, stage, userId, action, provider, reasonCode, now, now).run();
    const row = await getSafetyDecision(env, jobId, stage);
    if (!row || row.user_id !== userId || !["block", "unavailable"].includes(row.action)) return unavailable("moderation_mismatch");
    return fromRecord(row);
  } catch {
    // A failed log must still prevent the upstream content from being delivered.
    return { ...unavailable("moderation_storage_unavailable"), action };
  }
}

export function recordProviderBlock(env, jobId, userId, stage) {
  return recordVeto(env, jobId, userId, stage, "block", "upstream_policy_violation", "fal");
}

export function recordSafetyFailure(env, jobId, userId, stage, reason) {
  // Only short built-in reason labels, not error strings or provider data.
  const code = new Set([
    "output_unavailable", "output_invalid_url", "output_fetch_timeout",
    "output_fetch_failed", "output_http_failed", "output_unsupported_mime",
    "output_declared_webp", "output_declared_gif", "output_declared_svg",
    "output_declared_avif", "output_declared_heif", "output_declared_other_image",
    "output_declared_html", "output_declared_json", "output_declared_other_mime",
    "output_size_limit", "output_read_failed", "output_empty", "output_invalid_signature",
  ]).has(reason) ? reason : "moderation_unavailable";
  return recordVeto(env, jobId, userId, stage, "unavailable", code, "internal");
}

export async function approvedImage(env, jobId, stage, bytes) {
  if (!STAGES.has(stage)) return false;
  try {
    const data = arrayBytes(bytes);
    if (!data || !data.byteLength || data.byteLength > MAX_IMAGE_BYTES) return false;
    const row = await getSafetyDecision(env, jobId, stage);
    return Boolean(row?.action === "allow" && fromRecord(row).action === "allow" && row.provider === "seeapi" && row.model === IMAGE_MODEL &&
      /^[a-f0-9]{64}$/.test(row.sha256 ?? "") && safeId(row.provider_request_id) &&
      row.sha256 === await sha256(data));
  } catch {
    return false;
  }
}
