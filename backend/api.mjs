import * as conversion from './conversion.mjs';
import { cleanEvent, consentHeader, consentValue, productionOrigin } from "../lib/analytics-policy.mjs";
import { Buffer } from "node:buffer";
import { AI_STANDARD_WATERMARK_PROMPT, AI_PRO_WATERMARK_PROMPT } from "./prompt-policy.mjs";
import { ensurePrivacyRetention, prepareMediaLifecycleRecord, prepareAnalyticsRetentionRecord, isMediaExpired } from "./privacy-retention.mjs";
import { isOutputHeld, normalizeContactTopic, storeContactMessage } from "./safety-review.mjs";
import {
  WAFFO_PACK_CATALOG,
  createWaffoClient,
  ensurePaymentTables,
  ensureWaffoCatalog,
  handleWaffoWebhookEvent,
  resolveSiteOrigin,
  resolveWaffoMode,
  verifyWaffoWebhookRequest,
  waffoKeysBound,
} from "./waffo.mjs";
import {
  ensureSafetyTables,
  safetyConfigured,
  isRestricted,
  reserveSafetyAttempt,
  screenPrompt,
  recordNoPrompt,
  recordProviderBlock,
  recordSafetyFailure,
  screenImage,
  approvedImage,
  getSafetyDecision,
} from "./content-safety.mjs";

export { ensureWaffoCatalog };

const SESSION_COOKIE = "shipsite_session";
const HINT_COOKIE = "shipsite_session_hint";
const OAUTH_STATE_COOKIE = "shipsite_oauth_state";
const SESSION_TTL_SECONDS = 30 * 24 * 3600;
const OAUTH_STATE_TTL_SECONDS = 600;

const DEFAULT_FAL_MODEL_STANDARD = "fal-ai/flux-2/turbo/edit";
const DEFAULT_FAL_MODEL_PRO = "fal-ai/flux-pro/kontext";
const DEFAULT_FAL_MODEL_UPSCALE = "fal-ai/recraft/upscale/crisp";
const DEFAULT_AI_SIGNUP_CREDITS = 3;
const DEFAULT_AI_GLOBAL_DAILY_LIMIT = 200;
const AI_MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const AI_MAX_BODY_BYTES = 9 * 1024 * 1024;
const AI_MAX_MODERATED_RESULT_BYTES = 16 * 1024 * 1024;

const TIER_CREDITS = {
  standard: 1,
  pro_hd: 3,
  upscale: 1,
};
const HD_FALLBACK_REFUND_CREDITS = 1;

export const CREDIT_PACKS = [
  { id: "starter", name: "Starter", credits: 50, priceUsd: 4.99 },
  { id: "value", name: "Value", credits: 150, priceUsd: 9.99 },
  { id: "pro", name: "Pro Pack", credits: 500, priceUsd: 24.99 },
];

const AI_JOBS_EXTRA_COLUMNS = [
  ["tier", "TEXT NOT NULL DEFAULT 'standard'"],
  ["credits_cost", "INTEGER NOT NULL DEFAULT 1"],
  ["stage", "TEXT NOT NULL DEFAULT 'removing'"],
  ["upscale_request_id", "TEXT"],
  ["upscale_status_url", "TEXT"],
  ["upscale_response_url", "TEXT"],
  ["hd_fallback", "INTEGER NOT NULL DEFAULT 0"],
];

const ensuredAiDbs = new WeakSet();
const ensuredEventsDbs = new WeakSet();

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes) {
  let binary = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) binary += String.fromCharCode(arr[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(str) {
  if (typeof str !== "string" || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  try {
    const binary = atob(str.replace(/-/g, "+").replace(/_/g, "/") + pad);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function randomToken(byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signPayload(payload, secret) {
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return `${body}.${toBase64Url(sig)}`;
}

async function verifyPayload(token, secret) {
  if (typeof token !== "string" || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sigStr] = parts;
  const sigBytes = fromBase64Url(sigStr);
  if (!sigBytes) return null;
  const key = await hmacKey(secret);
  const valid = await crypto.subtle.verify("HMAC", key, sigBytes, encoder.encode(body));
  if (!valid) return null;
  const raw = fromBase64Url(body);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(decoder.decode(raw));
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.exp === "number" && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function pkceChallenge(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(verifier));
  return toBase64Url(digest);
}

function parseCookies(request) {
  const header = request.headers.get("Cookie");
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function safeReturnTo(raw) {
  if (typeof raw !== "string") return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\") || /[\r\n\0]/.test(trimmed)) {
    return "/";
  }
  return trimmed;
}

function authReady(env) {
  return Boolean(
    typeof env?.GOOGLE_CLIENT_ID === "string" && env.GOOGLE_CLIENT_ID.trim()
    && typeof env?.GOOGLE_CLIENT_SECRET === "string" && env.GOOGLE_CLIENT_SECRET.trim()
    && typeof env?.SESSION_SECRET === "string" && env.SESSION_SECRET.trim(),
  );
}

function cookieAttr(name, value, options) {
  const parts = [`${name}=${value}`, `Path=${options.path ?? "/"}`, `SameSite=${options.sameSite ?? "Lax"}`];
  if (typeof options.maxAge === "number") parts.push(`Max-Age=${options.maxAge}`);
  if (options.httpOnly) parts.push("HttpOnly");
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

function clearAuthCookies(headers, secure) {
  headers.append("Set-Cookie", cookieAttr(SESSION_COOKIE, "", { path: "/", maxAge: 0, httpOnly: true, secure }));
  headers.append("Set-Cookie", cookieAttr(HINT_COOKIE, "", { path: "/", maxAge: 0, httpOnly: false, secure }));
}

async function readSession(request, env) {
  if (!env?.SESSION_SECRET) return null;
  const cookies = parseCookies(request);
  const raw = cookies[SESSION_COOKIE];
  if (!raw) return null;
  const session = await verifyPayload(raw, env.SESSION_SECRET);
  if (!session || typeof session.email !== "string" || !session.email) return null;
  return session;
}

function getFalKey(env) {
  return typeof env?.FAL_KEY === "string" ? env.FAL_KEY.trim() : "";
}

function sanitizeFalModel(rawValue, fallback) {
  const raw = typeof rawValue === "string" ? rawValue.trim().replace(/^\/+|\/+$/g, "") : "";
  if (!raw || raw.includes("..") || !/^[A-Za-z0-9._/-]+$/.test(raw)) {
    return fallback;
  }
  return raw;
}

function parsePositiveInt(value, fallback) {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function resolveAiConfig(env) {
  const standardModel = sanitizeFalModel(env?.FAL_MODEL_STANDARD, DEFAULT_FAL_MODEL_STANDARD);
  const proModel = sanitizeFalModel(env?.FAL_MODEL_PRO, DEFAULT_FAL_MODEL_PRO);
  const upscaleModel = sanitizeFalModel(env?.FAL_MODEL_UPSCALE, DEFAULT_FAL_MODEL_UPSCALE);
  const signupCredits = parsePositiveInt(env?.AI_SIGNUP_CREDITS, DEFAULT_AI_SIGNUP_CREDITS);
  const globalLimit = parsePositiveInt(env?.AI_GLOBAL_DAILY_LIMIT, DEFAULT_AI_GLOBAL_DAILY_LIMIT);
  return {
    standardModel,
    proModel,
    upscaleModel,
    signupCredits,
    globalLimit,
    tiers: {
      standard: { credits: TIER_CREDITS.standard, model: standardModel },
      pro_hd: { credits: TIER_CREDITS.pro_hd, model: proModel, includesHd: true },
      upscale: { credits: TIER_CREDITS.upscale, model: upscaleModel },
    },
    packs: CREDIT_PACKS,
  };
}

// The disclosed models and their safety fields are reviewed together.
// A different environment override must not bypass that review.
function reviewedAiModels(aiCfg) {
  return aiCfg.standardModel === DEFAULT_FAL_MODEL_STANDARD
    && aiCfg.proModel === DEFAULT_FAL_MODEL_PRO
    && aiCfg.upscaleModel === DEFAULT_FAL_MODEL_UPSCALE;
}
function safetyAttemptLimit(env, globalLimit) {
  return parsePositiveInt(env?.AI_SAFETY_DAILY_LIMIT, globalLimit * 2);
}

function contentSafetyError(decision) {
  if (decision?.reason === "moderation_capacity") return "safety_capacity_reached";
  return decision?.action === "block" ? "content_policy_violation" : decision?.reason === "unsupported_image" ? "unsupported_safety_image" : "safety_unavailable";
}

function falFlagged(result) {
  // Respect any provider-side NSFW warning as well as independent screening.
  return result?.has_nsfw_concepts === true
    || (Array.isArray(result?.has_nsfw_concepts) && result.has_nsfw_concepts.some(value => value !== false));
}

function falPolicyViolation(payload) {
  // Error shapes differ between queue status and the result endpoint.
  if (payload === "content_policy_violation") return true;
  if (!payload || typeof payload !== "object") return false;
  if (Array.isArray(payload)) return payload.some(falPolicyViolation);
  return payload.type === "content_policy_violation" || payload.code === "content_policy_violation"
    || falPolicyViolation(payload.detail) || falPolicyViolation(payload.error);
}

function finalSafetyStage(job) {
  if (job.tier === "pro_hd") return job.hd_fallback ? "intermediate" : "hd-output";
  return "output";
}

async function fallbackHasSafetyVeto(env, job) {
  if (!job.hd_fallback) return false;
  const final = await getSafetyDecision(env, job.id, "hd-output").catch(() => ({ action: "unavailable" }));
  return Boolean(final && final.action !== "allow");
}

function userIdForSession(session) {
  const raw = typeof session?.sub === "string" && session.sub.trim() ? session.sub.trim() : session?.email;
  return String(raw || "").trim();
}

function utcDayString(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function extractFalImageUrl(resultData) {
  return (
    resultData?.image?.url
    ?? resultData?.images?.[0]?.url
    ?? resultData?.output?.image?.url
    ?? resultData?.output?.images?.[0]?.url
    ?? ""
  );
}

export function isAllowedFalQueueUrl(raw) {
  if (typeof raw !== "string" || !raw) return false;
  try {
    const u = new URL(raw);
    return (
      u.protocol === "https:"
      && u.hostname.toLowerCase() === "queue.fal.run"
      && !u.username
      && !u.password
      && !u.port
    );
  } catch {
    return false;
  }
}

export function isAllowedFalImageUrl(raw) {
  if (typeof raw !== "string" || !raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    return (
      host === "fal.media"
      || host.endsWith(".fal.media")
      || host === "fal.ai"
      || host.endsWith(".fal.ai")
    );
  } catch {
    return false;
  }
}

export function validateImageDataUrl(raw) {
  if (typeof raw !== "string") {
    return { ok: false, error: "invalid_image", status: 400 };
  }
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(raw);
  if (!match) {
    return { ok: false, error: "invalid_image", status: 400 };
  }
  const b64 = match[2];
  if (b64.length === 0 || b64.length % 4 !== 0) {
    return { ok: false, error: "invalid_image", status: 400 };
  }
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const decodedBytes = Math.floor((b64.length * 3) / 4) - padding;
  if (decodedBytes <= 0) {
    return { ok: false, error: "invalid_image", status: 400 };
  }
  if (decodedBytes > AI_MAX_IMAGE_BYTES) {
    return { ok: false, error: "image_too_large", status: 413 };
  }
  return { ok: true, mime: `image/${match[1]}`, decodedBytes };
}

async function fetchAllowedUrl(rawUrl, init, validator) {
  let current = rawUrl;
  for (let hop = 0; hop < 4; hop += 1) {
    if (!validator(current)) {
      throw new Error("disallowed_url");
    }
    const res = await fetch(current, { ...init, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("Location");
      if (!location) return res;
      let next;
      try {
        next = new URL(location, current).toString();
      } catch {
        throw new Error("disallowed_url");
      }
      if (!validator(next)) {
        res.body?.cancel?.();
        throw new Error("disallowed_url");
      }
      res.body?.cancel?.();
      current = next;
      continue;
    }
    return res;
  }
  throw new Error("too_many_redirects");
}

async function ensureAiTables(env) {
  if (!env?.DB) throw new Error("db_unavailable");
  if (ensuredAiDbs.has(env.DB)) return;

  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS ai_usage_daily (user_id TEXT NOT NULL, day_utc TEXT NOT NULL, used_count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY (user_id, day_utc))",
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS ai_usage_global (day_utc TEXT PRIMARY KEY, used_count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)",
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS credit_wallets (user_id TEXT PRIMARY KEY, balance INTEGER NOT NULL DEFAULT 0, signup_granted INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)",
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS credit_ledger (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL, ref_id TEXT, created_at TEXT NOT NULL)",
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_credit_ledger_user_created ON credit_ledger (user_id, created_at DESC)",
  ).run();
  await env.DB.prepare(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_ledger_reason_ref ON credit_ledger (reason, ref_id) WHERE ref_id IS NOT NULL",
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS ai_jobs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, model TEXT NOT NULL, tier TEXT NOT NULL DEFAULT 'standard', credits_cost INTEGER NOT NULL DEFAULT 1, stage TEXT NOT NULL DEFAULT 'removing', fal_request_id TEXT, status_url TEXT NOT NULL, response_url TEXT NOT NULL, upscale_request_id TEXT, upscale_status_url TEXT, upscale_response_url TEXT, result_image_url TEXT, hd_fallback INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, error TEXT, refunded INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_ai_jobs_user_created ON ai_jobs (user_id, created_at DESC)",
  ).run();

  const colInfo = await env.DB.prepare("PRAGMA table_info(ai_jobs)").all();
  const existingCols = new Set((colInfo?.results ?? []).map((row) => String(row.name)));
  for (const [colName, colDef] of AI_JOBS_EXTRA_COLUMNS) {
    if (!existingCols.has(colName)) {
      try {
        await env.DB.prepare(`ALTER TABLE ai_jobs ADD COLUMN ${colName} ${colDef}`).run();
      } catch (err) {
        if (!String(err?.message ?? err).toLowerCase().includes("duplicate column")) {
          throw err;
        }
      }
    }
  }

  ensuredAiDbs.add(env.DB);
}

async function ensureEventsTable(env) {
  if (!env?.DB) throw new Error("db_unavailable");
  if (ensuredEventsDbs.has(env.DB)) return;
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS shipsite_events (id TEXT PRIMARY KEY, event TEXT NOT NULL, path TEXT NOT NULL, props TEXT NOT NULL DEFAULT '{}', referrer TEXT, created_at TEXT NOT NULL, name TEXT, occurred_at TEXT, sid TEXT NOT NULL DEFAULT '', shipsite_project_id TEXT)",
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_shipsite_events_event_created ON shipsite_events (event, created_at DESC)",
  ).run();
  ensuredEventsDbs.add(env.DB);
}

async function ensureUserWallet(env, userId, signupCredits) {
  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO credit_wallets (user_id, balance, signup_granted, updated_at) VALUES (?, 0, 0, ?)",
  ).bind(userId, nowIso).run();

  const granted = await env.DB.prepare(
    "UPDATE credit_wallets SET balance = balance + ?, signup_granted = 1, updated_at = ? WHERE user_id = ? AND signup_granted = 0 RETURNING balance",
  ).bind(signupCredits, nowIso, userId).first();

  if (granted && typeof granted.balance === "number") {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO credit_ledger (id, user_id, delta, reason, ref_id, created_at) VALUES (?, ?, ?, 'signup_bonus', ?, ?)",
    ).bind(crypto.randomUUID(), userId, signupCredits, `signup:${userId}`, nowIso).run();
    return { balance: granted.balance, grantedNow: true };
  }

  const row = await env.DB.prepare(
    "SELECT balance FROM credit_wallets WHERE user_id = ?",
  ).bind(userId).first();
  return { balance: Number(row?.balance ?? 0), grantedNow: false };
}

async function getUserBalance(env, userId) {
  const row = await env.DB.prepare(
    "SELECT balance FROM credit_wallets WHERE user_id = ?",
  ).bind(userId).first();
  return Number(row?.balance ?? 0);
}

async function reserveCreditsAndGlobalQuota(env, userId, dayUtc, creditsCost, signupCredits, globalLimit, jobId) {
  const wallet = await ensureUserWallet(env, userId, signupCredits);
  const nowIso = new Date().toISOString();

  await env.DB.prepare(
    "INSERT OR IGNORE INTO ai_usage_global (day_utc, used_count, updated_at) VALUES (?, 0, ?)",
  ).bind(dayUtc, nowIso).run();

  const globalRow = await env.DB.prepare(
    "UPDATE ai_usage_global SET used_count = used_count + 1, updated_at = ? WHERE day_utc = ? AND used_count < ? RETURNING used_count",
  ).bind(nowIso, dayUtc, globalLimit).first();

  if (!globalRow || typeof globalRow.used_count !== "number") {
    return {
      ok: false,
      reason: "global_limited",
      globalLimited: true,
      balance: wallet.balance,
    };
  }

  const deducted = await env.DB.prepare(
    "UPDATE credit_wallets SET balance = balance - ?, updated_at = ? WHERE user_id = ? AND balance >= ? RETURNING balance",
  ).bind(creditsCost, nowIso, userId, creditsCost).first();

  if (!deducted || typeof deducted.balance !== "number") {
    await env.DB.prepare(
      "UPDATE ai_usage_global SET used_count = CASE WHEN used_count > 0 THEN used_count - 1 ELSE 0 END, updated_at = ? WHERE day_utc = ?",
    ).bind(new Date().toISOString(), dayUtc).run();
    const currentBalance = await getUserBalance(env, userId);
    return {
      ok: false,
      reason: "insufficient_credits",
      balance: currentBalance,
      required: creditsCost,
    };
  }

  await env.DB.prepare(
    "INSERT OR IGNORE INTO credit_ledger (id, user_id, delta, reason, ref_id, created_at) VALUES (?, ?, ?, 'spend', ?, ?)",
  ).bind(crypto.randomUUID(), userId, -creditsCost, jobId, nowIso).run();

  return {
    ok: true,
    balance: deducted.balance,
  };
}

async function refundCreditsOnce(env, userId, amount, refId, dayUtc, { decrementGlobal = false } = {}) {
  if (!Number.isFinite(amount) || amount <= 0) {
    return { refundedNow: false, balance: await getUserBalance(env, userId) };
  }
  const nowIso = new Date().toISOString();
  const inserted = await env.DB.prepare(
    "INSERT OR IGNORE INTO credit_ledger (id, user_id, delta, reason, ref_id, created_at) VALUES (?, ?, ?, 'refund', ?, ?) RETURNING id",
  ).bind(crypto.randomUUID(), userId, amount, refId, nowIso).first();

  if (!inserted) {
    return { refundedNow: false, balance: await getUserBalance(env, userId) };
  }

  const walletRow = await env.DB.prepare(
    "UPDATE credit_wallets SET balance = balance + ?, updated_at = ? WHERE user_id = ? RETURNING balance",
  ).bind(amount, nowIso, userId).first();

  if (decrementGlobal && dayUtc) {
    await env.DB.prepare(
      "UPDATE ai_usage_global SET used_count = CASE WHEN used_count > 0 THEN used_count - 1 ELSE 0 END, updated_at = ? WHERE day_utc = ?",
    ).bind(nowIso, dayUtc).run();
  }

  const balance = typeof walletRow?.balance === "number" ? walletRow.balance : await getUserBalance(env, userId);
  return { refundedNow: true, balance };
}

async function failJobAndRefundOnce(env, job, status, errorCode, { allowCompletedVeto = false } = {}) {
  const nowIso = new Date().toISOString();
  const updated = await env.DB.prepare(
    "UPDATE ai_jobs SET status = ?, stage = 'failed', error = ?, result_image_url = NULL, refunded = 1, updated_at = ? WHERE id = ? AND user_id = ? AND refunded = 0 AND (status != 'COMPLETED' OR ? = 1) RETURNING id, credits_cost, created_at, hd_fallback",
  ).bind(status, errorCode, nowIso, job.id, job.user_id, allowCompletedVeto ? 1 : 0).first();

  if (updated) {
    const dayUtc = typeof updated.created_at === "string" && updated.created_at.length >= 10
      ? updated.created_at.slice(0, 10)
      : utcDayString();
    const cost = Math.max(1, Number(updated.credits_cost ?? job.credits_cost ?? 1) - (updated.hd_fallback ? HD_FALLBACK_REFUND_CREDITS : 0));
    const res = await refundCreditsOnce(env, job.user_id, cost, job.id, dayUtc, { decrementGlobal: true });
    return { refundedNow: res.refundedNow, balance: res.balance };
  }

  return { refundedNow: false, balance: await getUserBalance(env, job.user_id) };
}

async function completeWithHdFallbackOnce(env, job, fallbackImageUrl, errorCode) {
  const nowIso = new Date().toISOString();
  const updated = await env.DB.prepare(
    "UPDATE ai_jobs SET status = 'COMPLETED', stage = 'completed', result_image_url = ?, hd_fallback = 1, error = ?, updated_at = ? WHERE id = ? AND user_id = ? AND hd_fallback = 0 AND status NOT IN ('COMPLETED', 'FAILED', 'CANCELLED') AND refunded = 0 AND EXISTS (SELECT 1 FROM ai_safety_checks s WHERE s.job_id = ai_jobs.id AND s.stage = 'intermediate' AND s.action = 'allow') AND NOT EXISTS (SELECT 1 FROM ai_safety_checks s WHERE s.job_id = ai_jobs.id AND s.stage = 'hd-output') RETURNING id, created_at",
  ).bind(fallbackImageUrl, errorCode, nowIso, job.id, job.user_id).first();

  if (updated) {
    const dayUtc = typeof updated.created_at === "string" && updated.created_at.length >= 10
      ? updated.created_at.slice(0, 10)
      : utcDayString();
    const res = await refundCreditsOnce(
      env,
      job.user_id,
      HD_FALLBACK_REFUND_CREDITS,
      `${job.id}:hd_fallback`,
      dayUtc,
      { decrementGlobal: false },
    );
    return { fallbackApplied: true, balance: res.balance };
  }

  return { fallbackApplied: false, balance: await getUserBalance(env, job.user_id) };
}

export async function grantPurchasedCredits(env, { userId, packId, paymentRefId, credits } = {}) {
  const uid = String(userId || "").trim();
  const ref = String(paymentRefId || "").trim();
  if (!uid || !ref) {
    return { ok: false, error: "invalid_purchase_grant" };
  }
  const pack = packId ? CREDIT_PACKS.find((p) => p.id === packId) : null;
  const grantAmount = pack ? pack.credits : parsePositiveInt(credits, 0);
  if (grantAmount <= 0) {
    return { ok: false, error: "invalid_pack" };
  }

  await ensureAiTables(env);
  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO credit_wallets (user_id, balance, signup_granted, updated_at) VALUES (?, 0, 0, ?)",
  ).bind(uid, nowIso).run();

  const inserted = await env.DB.prepare(
    "INSERT OR IGNORE INTO credit_ledger (id, user_id, delta, reason, ref_id, created_at) VALUES (?, ?, ?, 'purchase', ?, ?) RETURNING id",
  ).bind(crypto.randomUUID(), uid, grantAmount, ref, nowIso).first();

  if (!inserted) {
    return {
      ok: true,
      applied: false,
      credits: grantAmount,
      balance: await getUserBalance(env, uid),
    };
  }

  const walletRow = await env.DB.prepare(
    "UPDATE credit_wallets SET balance = balance + ?, updated_at = ? WHERE user_id = ? RETURNING balance",
  ).bind(grantAmount, nowIso, uid).first();

  return {
    ok: true,
    applied: true,
    credits: grantAmount,
    balance: typeof walletRow?.balance === "number" ? walletRow.balance : await getUserBalance(env, uid),
  };
}

async function parseAiImageBody(request) {
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    return { ok: false, error: "unsupported_media_type", status: 415 };
  }
  const contentLength = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > AI_MAX_BODY_BYTES) {
    return { ok: false, error: "image_too_large", status: 413 };
  }
  const rawBody = await request.text();
  if (encoder.encode(rawBody).length > AI_MAX_BODY_BYTES) {
    return { ok: false, error: "image_too_large", status: 413 };
  }
  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { ok: false, error: "invalid_request", status: 400 };
  }
  // No free-form prompts, negative prompts, model overrides or arbitrary
  // generation controls are accepted from clients.
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
      || Object.keys(payload).some(name => !["imageDataUrl", "tier", "rightsConfirmed"].includes(name))) {
    return { ok: false, error: "invalid_request", status: 400 };
  }
  const imgCheck = validateImageDataUrl(payload?.imageDataUrl);
  if (!imgCheck.ok) {
    return { ok: false, error: imgCheck.error, status: imgCheck.status };
  }
  if (payload.rightsConfirmed !== true) return { ok: false, error: "rights_confirmation_required", status: 400 };
  return { ok: true, payload };
}

// Load the exact bytes to be screened. Do not trust upstream URL or MIME
// alone, and do not persist private photos in our database.
class OutputReadError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function fetchModerationImage(url) {
  if (!isAllowedFalImageUrl(url)) throw new OutputReadError("output_invalid_url");
  const signal = AbortSignal.timeout(25_000);
  let response;
  try {
    response = await fetchAllowedUrl(url, {
      method: "GET",
      signal,
      headers: { Accept: "image/png, image/jpeg, application/octet-stream", "Accept-Encoding": "identity" },
    }, isAllowedFalImageUrl);
  } catch {
    throw new OutputReadError(signal.aborted ? "output_fetch_timeout" : "output_fetch_failed");
  }
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new OutputReadError("output_http_failed");
  }
  const rawMime = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  // CDN metadata may use historical PNG/JPEG media-type aliases. Normalise
  // only recognised aliases, never relabel an actual unsupported image
  // format. Explicit image types must still agree with the bytes' signature.
  const declaredMime =
    ["image/png", "image/x-png", "application/x-png"].includes(rawMime) ? "image/png"
      : ["image/jpeg", "image/jpg", "image/x-jpeg", "image/x-jpg", "image/pjpeg", "application/x-jpeg"].includes(rawMime) ? "image/jpeg"
      : ["", "application/octet-stream", "binary/octet-stream", "application/x-octet-stream"].includes(rawMime) ? ""
      : null;
  // Unknown media types are not sent to moderation or delivered. Keep only a
  // short fixed diagnostic class (never persist provider-controlled headers).
  if (declaredMime === null) {
    await response.body.cancel().catch(() => {});
    const code = rawMime === "image/webp" ? "output_declared_webp"
      : rawMime === "image/gif" ? "output_declared_gif"
      : rawMime === "image/svg+xml" ? "output_declared_svg"
      : rawMime === "image/avif" ? "output_declared_avif"
      : rawMime === "image/heic" || rawMime === "image/heif" ? "output_declared_heif"
      : rawMime.startsWith("image/") ? "output_declared_other_image"
      : rawMime === "text/html" ? "output_declared_html"
      : rawMime === "application/json" ? "output_declared_json"
      : "output_declared_other_mime";
    throw new OutputReadError(code);
  }
  const advertisedSize = response.headers.get("Content-Length");
  if (advertisedSize !== null && (!/^\d+$/.test(advertisedSize) || Number(advertisedSize) > AI_MAX_MODERATED_RESULT_BYTES)) {
    await response.body.cancel().catch(() => {});
    throw new OutputReadError("output_size_limit");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > AI_MAX_MODERATED_RESULT_BYTES) {
        await reader.cancel().catch(() => {});
        throw new OutputReadError("output_size_limit");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof OutputReadError) throw error;
    throw new OutputReadError(signal.aborted ? "output_fetch_timeout" : "output_read_failed");
  } finally {
    reader.releaseLock();
  }
  if (!length) throw new OutputReadError("output_empty");
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const mime = png ? "image/png" : jpeg ? "image/jpeg" : null;
  if (!mime || (declaredMime.startsWith("image/") && declaredMime !== mime)) throw new OutputReadError("output_invalid_signature");
  const base64 = Buffer.from(bytes).toString("base64");
  return { bytes, mime, dataUrl: `data:${mime};base64,${base64}` };
}

async function reviewOutput(env, job, stage, url, sourceResult) {
  if (falFlagged(sourceResult)) {
    // An upstream veto is decisive; don't forward flagged material.
    await recordProviderBlock(env, job.id, job.user_id, stage).catch(() => {});
    return { action: "block", error: "content_policy_violation" };
  }
  try {
    const image = await fetchModerationImage(url);
    const decision = await screenImage(env, job.id, job.user_id, stage, image.dataUrl);
    if (decision.action !== "allow") return { ...decision, error: contentSafetyError(decision) };
    return { action: "allow", ...image };
  } catch (error) {
    await recordSafetyFailure(env, job.id, job.user_id, stage, error instanceof OutputReadError ? error.code : "output_unavailable").catch(() => {});
    return { action: "unavailable", error: "safety_unavailable" };
  }
}

async function reviewInput(env, jobId, userId, imageDataUrl, prompt, dayUtc, globalLimit) {
  try {
    const safetyLimit = safetyAttemptLimit(env, globalLimit);
    if (!await reserveSafetyAttempt(env, dayUtc, safetyLimit)) {
      return { action: "unavailable", reason: "moderation_capacity" };
    }
    const promptDecision = prompt
      ? await screenPrompt(env, jobId, userId, prompt)
      : await recordNoPrompt(env, jobId, userId);
    if (promptDecision?.action !== "allow") return promptDecision;
    return await screenImage(env, jobId, userId, "input", imageDataUrl);
  } catch {
    return { action: "unavailable" };
  }
}

async function submitToFalQueue(model, bodyObj, key) {
  const queueEndpoint = `https://queue.fal.run/${model}`;
  let falResponse;
  try {
    falResponse = await fetch(queueEndpoint, {
      method: "POST",
      headers: {
        Authorization: `Key ${key}`,
        "Content-Type": "application/json",
        "X-Fal-Store-IO": "0",
        "X-Fal-Object-Lifecycle-Preference": JSON.stringify({ expiration_duration_seconds: 86400 }),
      },
      body: JSON.stringify(bodyObj),
      // Reject redirect responses via the !ok check below; never follow them.
      // redirect:"error" is unavailable on our Workers compatibility date.
      redirect: "manual",
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    return { ok: false, error: "ai_upstream_error" };
  }

  if (!falResponse.ok) {
    if (falResponse.status === 422) {
      // Do not log the upstream response: it may echo the user's image data.
      const details = await falResponse.json().catch(() => null);
      if (falPolicyViolation(details)) {
        return { ok: false, error: "content_policy_violation" };
      }
    }
    return { ok: false, error: "ai_upstream_error" };
  }

  let falData;
  try {
    falData = await falResponse.json();
  } catch {
    return { ok: false, error: "invalid_upstream_response" };
  }

  const statusUrl = typeof falData?.status_url === "string" ? falData.status_url : "";
  const responseUrl = typeof falData?.response_url === "string" ? falData.response_url : "";
  const falRequestId = typeof falData?.request_id === "string" ? falData.request_id : null;

  if (!isAllowedFalQueueUrl(statusUrl) || !isAllowedFalQueueUrl(responseUrl)) {
    return { ok: false, error: "invalid_upstream_response" };
  }

  return { ok: true, statusUrl, responseUrl, falRequestId };
}

export async function api(request, env, url) {
  const p = url.pathname;
  const secure = url.protocol === "https:";
  const reply = (body, status = 200, extraHeaders) => {
    const headers = new Headers(extraHeaders);
    headers.set("Cache-Control", "no-store");
    return Response.json(body, { status, headers });
  };
  const err = (name, status, extraHeaders) => reply({ error: name }, status, extraHeaders);

  const isWebhookPath = p === "/api/pay/webhook" || p === "/api/webhooks/waffo";
  if (request.method === "POST" && request.headers.get("Origin") !== url.origin && !isWebhookPath) {
    return err("invalid_origin", 403);
  }

  // --- Google OAuth & session endpoints ---
  const isRead = request.method === "GET" || request.method === "HEAD";
  if (p === "/api/auth/config" && isRead) {
    return reply({ sign_in_ready: authReady(env), provider: "google" });
  }

  if (p === "/api/auth/google/start" && isRead) {
    if (!authReady(env)) return err("google_not_connected", 503);
    const returnTo = safeReturnTo(url.searchParams.get("returnTo"));
    const state = randomToken(24);
    const verifier = randomToken(32);
    const challenge = await pkceChallenge(verifier);
    const signedState = await signPayload(
      { state, verifier, returnTo, exp: Date.now() + OAUTH_STATE_TTL_SECONDS * 1000 },
      env.SESSION_SECRET,
    );
    const redirectUri = new URL("/api/auth/google/callback", url.origin).toString();
    const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authUrl.searchParams.set("client_id", env.GOOGLE_CLIENT_ID.trim());
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("prompt", "select_account");

    const headers = new Headers({ Location: authUrl.toString(), "Cache-Control": "no-store" });
    headers.append(
      "Set-Cookie",
      cookieAttr(OAUTH_STATE_COOKIE, signedState, {
        path: "/api/auth/google/callback",
        maxAge: OAUTH_STATE_TTL_SECONDS,
        httpOnly: true,
        secure,
      }),
    );
    return new Response(null, { status: 302, headers });
  }

  if (p === "/api/auth/google/callback" && request.method === "GET") {
    if (!authReady(env)) return err("google_not_connected", 503);
    const cookies = parseCookies(request);
    const oauthState = await verifyPayload(cookies[OAUTH_STATE_COOKIE], env.SESSION_SECRET);
    const returnTo = safeReturnTo(oauthState?.returnTo);
    const redirectBack = (extraHeaders) => {
      const headers = new Headers(extraHeaders);
      headers.set("Location", new URL(returnTo, url.origin).toString());
      headers.set("Cache-Control", "no-store");
      headers.append(
        "Set-Cookie",
        cookieAttr(OAUTH_STATE_COOKIE, "", {
          path: "/api/auth/google/callback",
          maxAge: 0,
          httpOnly: true,
          secure,
        }),
      );
      return new Response(null, { status: 302, headers });
    };

    if (url.searchParams.get("error")) return redirectBack();
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code || !state || !oauthState || state !== oauthState.state) return redirectBack();

    try {
      const redirectUri = new URL("/api/auth/google/callback", url.origin).toString();
      const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
          code,
          client_id: env.GOOGLE_CLIENT_ID.trim(),
          client_secret: env.GOOGLE_CLIENT_SECRET.trim(),
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
          code_verifier: oauthState.verifier,
        }),
      });
      if (!tokenResponse.ok) return redirectBack();
      const tokenData = await tokenResponse.json();
      if (!tokenData?.access_token) return redirectBack();

      const profileResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: "application/json" },
      });
      if (!profileResponse.ok) return redirectBack();
      const profile = await profileResponse.json();
      const email = typeof profile?.email === "string" ? profile.email.trim() : "";
      if (!email) return redirectBack();

      const sessionPayload = {
        sub: typeof profile.sub === "string" ? profile.sub : email,
        email,
        name: typeof profile.name === "string" && profile.name.trim() ? profile.name.trim() : null,
        picture: typeof profile.picture === "string" && /^https:\/\//.test(profile.picture) ? profile.picture : null,
        plan: "free",
        subscription: false,
        iat: Date.now(),
        exp: Date.now() + SESSION_TTL_SECONDS * 1000,
      };
      const signedSession = await signPayload(sessionPayload, env.SESSION_SECRET);
      const headers = new Headers();
      headers.append(
        "Set-Cookie",
        cookieAttr(SESSION_COOKIE, signedSession, {
          path: "/",
          maxAge: SESSION_TTL_SECONDS,
          httpOnly: true,
          secure,
        }),
      );
      headers.append(
        "Set-Cookie",
        cookieAttr(HINT_COOKIE, "1", {
          path: "/",
          maxAge: SESSION_TTL_SECONDS,
          httpOnly: false,
          secure,
        }),
      );
      return redirectBack(headers);
    } catch {
      return redirectBack();
    }
  }

  if (p === "/api/auth/me" && isRead) {
    const session = await readSession(request, env);
    if (!session) {
      const headers = new Headers();
      const cookies = parseCookies(request);
      if (cookies[HINT_COOKIE]) clearAuthCookies(headers, secure);
      return reply({ signedIn: false, account: null }, 401, headers);
    }
    return reply({
      signedIn: true,
      user: {
        email: session.email,
        name: session.name ?? null,
        picture: session.picture ?? null,
      },
      plan: session.plan || "free",
      subscription: Boolean(session.subscription),
    });
  }

  if (p === "/api/auth/logout" && request.method === "POST") {
    const headers = new Headers();
    clearAuthCookies(headers, secure);
    return reply({ ok: true }, 200, headers);
  }

  // --- Payments & Credit Packs (Waffo Pancake) ---
  if (p === "/api/pay/status") {
    if (!isRead) return err("method_not_allowed", 405);
    const mode = resolveWaffoMode(env);
    const keysBound = waffoKeysBound(env);
    const ready = keysBound && env.WAFFO_CHECKOUT_PAUSED !== "true" && await ensureWaffoCatalog(env, mode).then(() => true, () => false);
    return reply({
      keysBound,
      ready,
      provider: "waffo",
      mode,
      packs: CREDIT_PACKS,
    });
  }

  if (p === "/api/pay/order") {
    if (!isRead) return err("method_not_allowed", 405);
    const session = await readSession(request, env);
    if (!session) return err("sign_in_required", 401);
    const orderId = url.searchParams.get("order");
    if (!/^dwn_[0-9a-f]{32}$/.test(orderId || "")) return err("invalid_order", 400);
    if (!env?.DB) return err("storage_unavailable", 503);
    const row = await env.DB.prepare(
      "SELECT status, credits FROM payment_orders WHERE id = ? AND mode = ? AND user_id = ? AND provider = 'waffo'",
    ).bind(orderId, resolveWaffoMode(env), userIdForSession(session)).first();
    if (!row) return err("order_not_found", 404);
    return reply({ status: row.status, credits: row.status === "paid" ? row.credits : 0 });
  }

  if (isWebhookPath) {
    if (request.method !== "POST") return err("method_not_allowed", 405);
    if (!env?.DB) return err("storage_unavailable", 503);

    const mode = resolveWaffoMode(env);
    const rawBody = await request.text();
    const sigHeader = request.headers.get("X-Waffo-Signature");

    let event;
    try {
      event = verifyWaffoWebhookRequest(rawBody, sigHeader, env, mode);
    } catch {
      return err("invalid_signature", 400);
    }

    try {
      await ensureAiTables(env);
      await ensurePaymentTables(env);
      await ensureEventsTable(env);
      const result = await handleWaffoWebhookEvent(env, mode, event);
      if (!result.ok) {
        return err(result.error || "webhook_rejected", result.status || 400);
      }
      return reply(
        result.duplicate ? { message: "success", duplicate: true } : { message: "success" },
        200,
      );
    } catch {
      console.error("waffo_webhook_processing_error");
      return err("storage_unavailable", 500);
    }
  }

  if (p === "/api/pay/checkout") {
    // A maintenance release can pause new purchases without dropping live callbacks.
    if (env?.WAFFO_CHECKOUT_PAUSED === "true") return err("checkout_paused", 503);
    if (!waffoKeysBound(env)) {
      return reply({ error: "payments_not_connected", packs: CREDIT_PACKS }, 503);
    }
    if (request.method !== "POST") return err("method_not_allowed", 405);

    const session = await readSession(request, env);
    if (!session) {
      return reply(
        {
          error: "sign_in_required",
          loginUrl: "/api/auth/google/start?returnTo=%2Fpricing%2F",
        },
        401,
      );
    }

    if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
      return err("unsupported_media_type", 415);
    }

    let payload;
    try {
      payload = await request.json();
    } catch {
      return err("invalid_request", 400);
    }

    const packId = typeof payload?.packId === "string" ? payload.packId.trim() : "";
    if (!Object.hasOwn(WAFFO_PACK_CATALOG, packId)) return err("invalid_pack", 400);
    const packSpec = WAFFO_PACK_CATALOG[packId];

    if (!env?.DB) return err("storage_unavailable", 503);

    const mode = resolveWaffoMode(env);
    const userId = userIdForSession(session);
    const userEmail = session.email;
    const siteOrigin = resolveSiteOrigin(env);

    let client;
    let catalog;
    try {
      await ensureAiTables(env);
      await ensurePaymentTables(env);
      client = createWaffoClient(env);
      catalog = await ensureWaffoCatalog(env, mode);
    } catch {
      console.error("waffo_catalog_init_failed");
      return err("payment_provider_error", 502);
    }

    const productId = catalog?.products?.[packId];
    if (!productId) {
      return err("payment_provider_error", 502);
    }

    const orderId = `dwn_${crypto.randomUUID().replace(/-/g, "")}`;
    const nowIso = new Date().toISOString();

    try {
      await env.DB.prepare(
        "INSERT INTO payment_orders (id, provider, mode, user_id, pack_id, credits, amount_usd, waffo_session_id, waffo_order_id, status, created_at, updated_at) VALUES (?, 'waffo', ?, ?, ?, ?, ?, NULL, NULL, 'pending', ?, ?)",
      ).bind(
        orderId,
        mode,
        userId,
        packSpec.id,
        packSpec.credits,
        packSpec.amountUsd,
        nowIso,
        nowIso,
      ).run();
    } catch {
      return err("storage_unavailable", 503);
    }

    let checkoutSession;
    try {
      checkoutSession = await client.checkout.authenticated.create(
        {
          productId,
          currency: "USD",
          buyerIdentity: userId,
          buyerEmail: userEmail,
          lockBuyerEmail: true,
          allowPromotionCodes: false,
          orderMerchantExternalId: orderId,
          successUrl: `${siteOrigin}/?payment=return&order=${encodeURIComponent(orderId)}`,
          metadata: {
            orderId,
            userId,
            packId: packSpec.id,
            credits: String(packSpec.credits),
          },
        },
        { idempotencyKey: `checkout-${orderId}` },
      );
      const destination = new URL(checkoutSession.checkoutUrl);
      if (!["https://pancake.waffo.ai", "https://checkout.waffo.ai"].includes(destination.origin)
        || !checkoutSession.sessionId || !destination.hash.startsWith("#token=")
        || (mode === "prod" && (destination.pathname.includes("/test/") || destination.searchParams.get("testMode") === "true"))) {
        throw new Error("unexpected_checkout_destination");
      }
      // Only expose the checkout after we have durably linked it to this account.
      await env.DB.prepare(
        "UPDATE payment_orders SET waffo_session_id = ?, updated_at = ? WHERE id = ?",
      ).bind(checkoutSession.sessionId, new Date().toISOString(), orderId).run();
    } catch {
      console.error("waffo_checkout_create_failed");
      await env.DB.prepare(
        "UPDATE payment_orders SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'pending'",
      ).bind(new Date().toISOString(), orderId).run().catch(() => {});
      return err("checkout_create_failed", 502);
    }

    await conversion.checkout(request,env,mode,orderId,packId);
    return reply({
      checkoutUrl: checkoutSession.checkoutUrl,
      sessionId: checkoutSession.sessionId,
      orderId,
      mode,
    });
  }

  if (p.startsWith("/api/pay/")) {
    return err("not_found", 404);
  }

  // --- Batch entitlement check ---
  if (p === "/api/batch/access" || p === "/api/batch/export") {
    const session = await readSession(request, env);
    if (!session) return err("unauthenticated", 401);
    return reply({ error: "subscription_required", plan: session.plan || "free" }, 403);
  }

  // --- AI Multi-Tier Credits & Queue API ---
  if (p === "/api/ai/status") {
    if (!isRead) return err("method_not_allowed", 405);
    const aiCfg = resolveAiConfig(env);
    const configured = Boolean(getFalKey(env) && safetyConfigured(env) && reviewedAiModels(aiCfg));
    const session = await readSession(request, env);
    const signedIn = Boolean(session);
    const dayUtc = utcDayString();

    let balance = 0;
    let globalLimited = false;
    if (env?.DB) {
      try {
        await ensureAiTables(env);
        const globalRow = await env.DB.prepare(
          "SELECT used_count FROM ai_usage_global WHERE day_utc = ?",
        ).bind(dayUtc).first();
        globalLimited = Number(globalRow?.used_count ?? 0) >= aiCfg.globalLimit;
        await ensureSafetyTables(env);
        const safetyBudget = await env.DB.prepare("SELECT attempts FROM ai_safety_daily WHERE day_utc = ?").bind(dayUtc).first();
        globalLimited ||= Number(safetyBudget?.attempts ?? 0) >= safetyAttemptLimit(env, aiCfg.globalLimit);
        if (signedIn) {
          const userId = userIdForSession(session);
          const wallet = await ensureUserWallet(env, userId, aiCfg.signupCredits);
          balance = wallet.balance;
        }
      } catch {
        // Degrade gracefully on status read if D1 is momentarily unavailable
      }
    }

    return reply({
      configured,
      signedIn,
      balance,
      signupCredits: aiCfg.signupCredits,
      tiers: aiCfg.tiers,
      packs: aiCfg.packs,
      globalLimited,
    });
  }

  if (p === "/api/ai/remove-watermark") {
    if (request.method !== "POST") return err("method_not_allowed", 405);
    const key = getFalKey(env);
    if (!key) return err("ai_not_configured", 503);
    if (!safetyConfigured(env)) return err("safety_unavailable", 503);

    const session = await readSession(request, env);
    if (!session) return err("sign_in_required", 401);

    const parsed = await parseAiImageBody(request);
    if (!parsed.ok) return err(parsed.error, parsed.status);

    const rawTier = parsed.payload?.tier === undefined ? "standard" : parsed.payload.tier;
    if (rawTier !== "standard" && rawTier !== "pro_hd") {
      return err("invalid_tier", 400);
    }
    const tier = rawTier;

    if (!env?.DB) return err("storage_unavailable", 503);
    const userId = userIdForSession(session);
    const aiCfg = resolveAiConfig(env);
    if (!reviewedAiModels(aiCfg)) return err("safety_unavailable", 503);
    const dayUtc = utcDayString();
    const creditsCost = TIER_CREDITS[tier];
    const model = tier === "pro_hd" ? aiCfg.proModel : aiCfg.standardModel;
    const jobId = crypto.randomUUID();

    let reservation;
    try {
      await ensureAiTables(env);
      await ensureSafetyTables(env);
      await ensurePrivacyRetention(env);
      if (await isRestricted(env, userId)) return err("ai_access_restricted", 403);
      reservation = await reserveCreditsAndGlobalQuota(
        env,
        userId,
        dayUtc,
        creditsCost,
        aiCfg.signupCredits,
        aiCfg.globalLimit,
        jobId,
      );
    } catch {
      return err("storage_unavailable", 503);
    }

    if (!reservation.ok) {
      if (reservation.reason === "global_limited") {
        return reply(
          {
            error: "daily_limit_reached",
            globalLimited: true,
            balance: reservation.balance,
          },
          429,
        );
      }
      return reply(
        {
          error: "insufficient_credits",
          balance: reservation.balance,
          required: creditsCost,
        },
        402,
      );
    }

    // Confirmed image rights and fixed server instruction only. No request
    // reaches the generation provider without both safety decisions.
    const prompt = tier === "pro_hd" ? AI_PRO_WATERMARK_PROMPT : AI_STANDARD_WATERMARK_PROMPT;
    const inputDecision = await reviewInput(env, jobId, userId, parsed.payload.imageDataUrl, prompt, dayUtc, aiCfg.globalLimit);
    if (inputDecision?.action !== "allow") {
      const error = contentSafetyError(inputDecision);
      const restored = await refundCreditsOnce(env, userId, creditsCost, jobId, dayUtc, { decrementGlobal: true }).catch(() => null);
      return reply({ error, jobId, ...(restored ? { balance: restored.balance, refunded: true } : {}) },
        error === "content_policy_violation" || error === "unsupported_safety_image" ? 422 : error === "safety_capacity_reached" ? 429 : 503);
    }

    const falBody =
      tier === "standard"
        ? {
            image_urls: [parsed.payload.imageDataUrl],
            prompt: AI_STANDARD_WATERMARK_PROMPT,
            output_format: "png",
            enable_safety_checker: true,
          }
        : {
            image_url: parsed.payload.imageDataUrl,
            prompt: AI_PRO_WATERMARK_PROMPT,
            output_format: "png",
            safety_tolerance: "1",
          };

    const submit = await submitToFalQueue(model, falBody, key);
    if (!submit.ok) {
      if (submit.error === "content_policy_violation") await recordProviderBlock(env, jobId, userId, tier === "pro_hd" ? "intermediate" : "output").catch(() => {});
      await refundCreditsOnce(env, userId, creditsCost, jobId, dayUtc, { decrementGlobal: true }).catch(() => {});
      return err(submit.error, submit.error === "content_policy_violation" ? 422 : 502);
    }

    const nowIso = new Date().toISOString();
    try {
      await env.DB.batch([env.DB.prepare(
        "INSERT INTO ai_jobs (id, user_id, model, tier, credits_cost, stage, fal_request_id, status_url, response_url, upscale_request_id, upscale_status_url, upscale_response_url, result_image_url, hd_fallback, status, error, refunded, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'removing', ?, ?, ?, NULL, NULL, NULL, NULL, 0, 'IN_QUEUE', NULL, 0, ?, ?)",
      ).bind(
        jobId,
        userId,
        model,
        tier,
        creditsCost,
        submit.falRequestId,
        submit.statusUrl,
        submit.responseUrl,
        nowIso,
        nowIso,
      ), prepareMediaLifecycleRecord(env, jobId, nowIso)]);
    } catch {
      await refundCreditsOnce(env, userId, creditsCost, jobId, dayUtc, { decrementGlobal: true }).catch(() => {});
      return err("storage_unavailable", 503);
    }

    return reply(
      {
        jobId,
        tier,
        status: "IN_QUEUE",
        stage: "removing",
        creditsCost,
        balance: reservation.balance,
      },
      202,
    );
  }

  if (p === "/api/ai/upscale") {
    if (request.method !== "POST") return err("method_not_allowed", 405);
    const key = getFalKey(env);
    if (!key) return err("ai_not_configured", 503);
    if (!safetyConfigured(env)) return err("safety_unavailable", 503);

    const session = await readSession(request, env);
    if (!session) return err("sign_in_required", 401);

    const parsed = await parseAiImageBody(request);
    if (!parsed.ok) return err(parsed.error, parsed.status);

    if (!env?.DB) return err("storage_unavailable", 503);
    const userId = userIdForSession(session);
    const aiCfg = resolveAiConfig(env);
    if (!reviewedAiModels(aiCfg)) return err("safety_unavailable", 503);
    const dayUtc = utcDayString();
    const creditsCost = TIER_CREDITS.upscale;
    const model = aiCfg.upscaleModel;
    const jobId = crypto.randomUUID();

    let reservation;
    try {
      await ensureAiTables(env);
      await ensureSafetyTables(env);
      await ensurePrivacyRetention(env);
      if (await isRestricted(env, userId)) return err("ai_access_restricted", 403);
      reservation = await reserveCreditsAndGlobalQuota(
        env,
        userId,
        dayUtc,
        creditsCost,
        aiCfg.signupCredits,
        aiCfg.globalLimit,
        jobId,
      );
    } catch {
      return err("storage_unavailable", 503);
    }

    if (!reservation.ok) {
      if (reservation.reason === "global_limited") {
        return reply(
          {
            error: "daily_limit_reached",
            globalLimited: true,
            balance: reservation.balance,
          },
          429,
        );
      }
      return reply(
        {
          error: "insufficient_credits",
          balance: reservation.balance,
          required: creditsCost,
        },
        402,
      );
    }

    const inputDecision = await reviewInput(env, jobId, userId, parsed.payload.imageDataUrl, null, dayUtc, aiCfg.globalLimit);
    if (inputDecision?.action !== "allow") {
      const error = contentSafetyError(inputDecision);
      const restored = await refundCreditsOnce(env, userId, creditsCost, jobId, dayUtc, { decrementGlobal: true }).catch(() => null);
      return reply({ error, jobId, ...(restored ? { balance: restored.balance, refunded: true } : {}) },
        error === "content_policy_violation" || error === "unsupported_safety_image" ? 422 : error === "safety_capacity_reached" ? 429 : 503);
    }

    const submit = await submitToFalQueue(model, { image_url: parsed.payload.imageDataUrl, enable_safety_checker: true }, key);
    if (!submit.ok) {
      if (submit.error === "content_policy_violation") await recordProviderBlock(env, jobId, userId, "output").catch(() => {});
      await refundCreditsOnce(env, userId, creditsCost, jobId, dayUtc, { decrementGlobal: true }).catch(() => {});
      return err(submit.error, submit.error === "content_policy_violation" ? 422 : 502);
    }

    const nowIso = new Date().toISOString();
    try {
      await env.DB.batch([env.DB.prepare(
        "INSERT INTO ai_jobs (id, user_id, model, tier, credits_cost, stage, fal_request_id, status_url, response_url, upscale_request_id, upscale_status_url, upscale_response_url, result_image_url, hd_fallback, status, error, refunded, created_at, updated_at) VALUES (?, ?, ?, 'upscale', ?, 'upscaling', ?, ?, ?, NULL, NULL, NULL, NULL, 0, 'IN_QUEUE', NULL, 0, ?, ?)",
      ).bind(
        jobId,
        userId,
        model,
        creditsCost,
        submit.falRequestId,
        submit.statusUrl,
        submit.responseUrl,
        nowIso,
        nowIso,
      ), prepareMediaLifecycleRecord(env, jobId, nowIso)]);
    } catch {
      await refundCreditsOnce(env, userId, creditsCost, jobId, dayUtc, { decrementGlobal: true }).catch(() => {});
      return err("storage_unavailable", 503);
    }

    return reply(
      {
        jobId,
        tier: "upscale",
        status: "IN_QUEUE",
        stage: "upscaling",
        creditsCost,
        balance: reservation.balance,
      },
      202,
    );
  }

  const aiJobImageMatch = /^\/api\/ai\/jobs\/([A-Za-z0-9_-]{1,128})\/image$/.exec(p);
  if (aiJobImageMatch) {
    if (!isRead) return err("method_not_allowed", 405);
    const session = await readSession(request, env);
    if (!session) return err("sign_in_required", 401);
    if (!env?.DB) return err("storage_unavailable", 503);

    const jobId = aiJobImageMatch[1];
    const userId = userIdForSession(session);
    let job;
    try {
      await ensureAiTables(env);
      await ensureSafetyTables(env);
      await ensurePrivacyRetention(env);
      job = await env.DB.prepare("SELECT * FROM ai_jobs WHERE id = ?").bind(jobId).first();
    } catch {
      return err("storage_unavailable", 503);
    }

    if (!job) return err("job_not_found", 404);
    if (job.user_id !== userId) return err("forbidden", 403);
    try { if (await isMediaExpired(env, job.id)) return err("result_expired", 410); }
    catch { return err("storage_unavailable", 503); }
    if (job.status !== "COMPLETED" || !job.result_image_url) return err("job_not_ready", 409);
    // A verified human violation may withdraw an already approved result.
    // A public report alone never creates a hold.
    try { if (await isOutputHeld(env, job.id)) return err("result_not_screened", 409); }
    catch { return err("safety_unavailable", 503); }
    const stage = finalSafetyStage(job);
    const decision = await getSafetyDecision(env, job.id, stage).catch(() => null);
    if (decision?.action !== "allow" || await fallbackHasSafetyVeto(env, job)) return err("result_not_screened", 409);
    if (!isAllowedFalImageUrl(job.result_image_url)) return err("invalid_result_url", 502);

    let image;
    try {
      image = await fetchModerationImage(job.result_image_url);
      if (!await approvedImage(env, job.id, stage, image.bytes) || await fallbackHasSafetyVeto(env, job) ||
          await isOutputHeld(env, job.id)) return err("result_not_screened", 409);
    } catch {
      return err("invalid_result_url", 502);
    }

    try { if (await isMediaExpired(env, job.id)) return err("result_expired", 410); }
    catch { return err("storage_unavailable", 503); }
    const headers = new Headers({
      "Content-Type": image.mime,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    });
    await conversion.firstUse(request,env,job,userId);
    return new Response(request.method === "HEAD" ? null : image.bytes, { status: 200, headers });
  }

  const aiJobMatch = /^\/api\/ai\/jobs\/([A-Za-z0-9_-]{1,128})$/.exec(p);
  if (aiJobMatch) {
    if (!isRead) return err("method_not_allowed", 405);
    const session = await readSession(request, env);
    if (!session) return err("sign_in_required", 401);
    if (!env?.DB) return err("storage_unavailable", 503);

    const jobId = aiJobMatch[1];
    const userId = userIdForSession(session);
    let job;
    try {
      await ensureAiTables(env);
      await ensureSafetyTables(env);
      await ensurePrivacyRetention(env);
      job = await env.DB.prepare("SELECT * FROM ai_jobs WHERE id = ?").bind(jobId).first();
    } catch {
      return err("storage_unavailable", 503);
    }

    if (!job) return err("job_not_found", 404);
    if (job.user_id !== userId) return err("forbidden", 403);

    const jobTier = job.tier || "standard";
    const jobStage = job.stage || (jobTier === "upscale" ? "upscaling" : "removing");
    const expireIfNecessary = async () => {
      try {
        if (!await isMediaExpired(env, job.id)) return null;
        const currentJob = await env.DB.prepare("SELECT * FROM ai_jobs WHERE id = ?").bind(job.id).first();
        if (!currentJob) return err("job_not_found", 404);
        // Completed jobs are not retroactively refunded just because the
        // user did not download within the media-availability window.
        if (!["COMPLETED", "FAILED", "CANCELLED"].includes(currentJob.status)) {
          await failJobAndRefundOnce(env, currentJob, "FAILED", "result_expired");
        }
        const latest = await env.DB.prepare("SELECT status, refunded, error FROM ai_jobs WHERE id = ?").bind(job.id).first();
        const balance = await getUserBalance(env, userId);
        return reply({ jobId: job.id, tier: jobTier, status: "FAILED", stage: "failed",
          error: latest?.status === "COMPLETED" ? "result_expired" : (latest?.error || "result_expired"),
          refunded: Boolean(latest?.refunded), balance });
      } catch { return err("storage_unavailable", 503); }
    };
    const expired = await expireIfNecessary();
    if (expired) return expired;
    try {
      const held = await isOutputHeld(env, job.id);
      const running = !["COMPLETED", "FAILED", "CANCELLED"].includes(job.status);
      if (held || (running && await isRestricted(env, userId))) {
        const error = held ? "content_policy_violation" : "ai_access_restricted";
        if (running) {
          await failJobAndRefundOnce(env, job, "FAILED", error);
        }
        const latest = await env.DB.prepare("SELECT status, refunded FROM ai_jobs WHERE id = ?").bind(job.id).first();
        const balance = await getUserBalance(env, userId);
        return reply({ jobId: job.id, tier: jobTier, status: "FAILED", stage: "failed", error,
          refunded: Boolean(latest?.refunded), balance });
      }
    } catch {
      return err("safety_unavailable", 503);
    }

    if (job.status === "COMPLETED" && job.result_image_url) {
      const approved = await getSafetyDecision(env, job.id, finalSafetyStage(job)).catch(() => null);
      if (approved?.action !== "allow" || await fallbackHasSafetyVeto(env, job)) return err("result_not_screened", 409);
      const balance = await getUserBalance(env, userId);
      return reply({
        jobId: job.id,
        tier: jobTier,
        status: "COMPLETED",
        stage: "completed",
        imageUrl: `/api/ai/jobs/${job.id}/image`,
        balance,
        ...(job.hd_fallback ? { hdFallback: true } : {}),
      });
    }
    if (job.status === "FAILED" || job.status === "CANCELLED") {
      const balance = await getUserBalance(env, userId);
      return reply({
        jobId: job.id,
        tier: jobTier,
        status: job.status,
        stage: "failed",
        error: job.error || "ai_job_failed",
        refunded: Boolean(job.refunded),
        balance,
      });
    }

    const key = getFalKey(env);
    if (!key) return err("ai_not_configured", 503);
    const failModeration = async (error) => {
      const failed = await failJobAndRefundOnce(env, job, "FAILED", error, { allowCompletedVeto: error === "content_policy_violation" }).catch(() => null);
      if (!failed) return err("storage_unavailable", 503);
      const latest = await env.DB.prepare("SELECT * FROM ai_jobs WHERE id = ?").bind(job.id).first().catch(() => null);
      // A completed, already reviewed competing poll must not be rewritten.
      if (latest?.status === "COMPLETED") return reply({ jobId: job.id, status: "IN_PROGRESS", stage: "checking", balance: failed.balance });
      return reply({
        jobId: job.id,
        tier: jobTier,
        status: "FAILED",
        stage: "failed",
        error,
        refunded: Boolean(latest?.refunded),
        balance: failed.balance,
      });
    };
    const providerVeto = async (stage) => {
      await recordProviderBlock(env, job.id, job.user_id, stage).catch(() => {});
      return failModeration("content_policy_violation");
    };
    if (!safetyConfigured(env) || !reviewedAiModels(resolveAiConfig(env))) {
      return failModeration("safety_unavailable");
    }
    // Jobs started before the safety rollout are not eligible for new
    // generation or delivery without their input authorization record.
    const initialReview = await getSafetyDecision(env, job.id, "input").catch(() => null);
    if (initialReview?.action !== "allow") return failModeration("safety_unavailable");

    // --- Pro HD Step 2: Upscaling stage ---
    if (jobTier === "pro_hd" && jobStage === "upscaling") {
      const fallbackUrl = typeof job.result_image_url === "string" ? job.result_image_url : "";
      const degradeToStep1 = async (reasonCode) => {
        const expiredBeforeFallback = await expireIfNecessary();
        if (expiredBeforeFallback) return expiredBeforeFallback;
        // If another poll began final-output screening, do not race it into
        // a technical fallback; a policy veto takes priority.
        const finalDecision = await getSafetyDecision(env, job.id, "hd-output").catch(() => ({ action: "unavailable" }));
        if (finalDecision?.action === "block") return failModeration("content_policy_violation");
        if (finalDecision?.action === "unavailable") return failModeration("safety_unavailable");
        if (finalDecision) return reply({ jobId: job.id, tier: jobTier, status: "IN_PROGRESS", stage: "checking", balance: await getUserBalance(env, userId) });
        if (!isAllowedFalImageUrl(fallbackUrl)) {
          const failRes = await failJobAndRefundOnce(env, job, "FAILED", reasonCode).catch(() => ({ balance: 0 }));
          return reply({
            jobId: job.id,
            tier: jobTier,
            status: "FAILED",
            stage: "failed",
            error: reasonCode,
            refunded: true,
            balance: failRes.balance,
          });
        }
        try {
          const intermediate = await fetchModerationImage(fallbackUrl);
          if (!await approvedImage(env, job.id, "intermediate", intermediate.bytes)) {
            return failModeration("safety_unavailable");
          }
        } catch {
          return failModeration("safety_unavailable");
        }
        const fb = await completeWithHdFallbackOnce(env, job, fallbackUrl, reasonCode);
        if (!fb.fallbackApplied) {
          return reply({ jobId: job.id, status: "IN_PROGRESS", stage: "checking", balance: fb.balance });
        }
        return reply({
          jobId: job.id,
          tier: jobTier,
          status: "COMPLETED",
          stage: "completed",
          imageUrl: `/api/ai/jobs/${job.id}/image`,
          hdFallback: true,
          balance: fb.balance,
        });
      };

      if (!isAllowedFalQueueUrl(job.upscale_status_url) || !isAllowedFalQueueUrl(job.upscale_response_url)) {
        // A separate poll may be submitting the second stage at this moment.
        if (!job.upscale_status_url && !job.upscale_response_url
            && Date.now() - Date.parse(job.updated_at) < 120_000) {
          return reply({ jobId: job.id, tier: jobTier, status: "ENHANCING_HD", stage: "upscaling", balance: await getUserBalance(env, userId) });
        }
        return degradeToStep1("upscale_invalid_url");
      }

      let upStatusRes;
      try {
        upStatusRes = await fetchAllowedUrl(
          job.upscale_status_url,
          {
            method: "GET",
            headers: { Authorization: `Key ${key}`, Accept: "application/json" },
          },
          isAllowedFalQueueUrl,
        );
      } catch {
        return degradeToStep1("upscale_upstream_error");
      }

      if (!upStatusRes.ok) {
        if (upStatusRes.status === 422 && falPolicyViolation(await upStatusRes.json().catch(() => null))) {
          return providerVeto("hd-output");
        }
        if (upStatusRes.status === 429 || upStatusRes.status >= 500) {
          return err("ai_upstream_error", 502);
        }
        return degradeToStep1("upscale_failed");
      }

      let upStatusData;
      try {
        upStatusData = await upStatusRes.json();
      } catch {
        return degradeToStep1("upscale_invalid_response");
      }

      const upFalStatus = String(upStatusData?.status || "").toUpperCase();
      if (falPolicyViolation(upStatusData)) return providerVeto("hd-output");
      if (upFalStatus === "IN_QUEUE" || upFalStatus === "IN_PROGRESS") {
        const balance = await getUserBalance(env, userId);
        return reply({
          jobId: job.id,
          tier: jobTier,
          status: "ENHANCING_HD",
          stage: "upscaling",
          balance,
          ...(typeof upStatusData?.queue_position === "number" ? { queuePosition: upStatusData.queue_position } : {}),
        });
      }

      if (upFalStatus === "COMPLETED") {
        let upResultRes;
        try {
          upResultRes = await fetchAllowedUrl(
            job.upscale_response_url,
            {
              method: "GET",
              headers: { Authorization: `Key ${key}`, Accept: "application/json" },
            },
            isAllowedFalQueueUrl,
          );
        } catch {
          return degradeToStep1("upscale_result_error");
        }

        if (!upResultRes.ok) {
          if (upResultRes.status === 422 && falPolicyViolation(await upResultRes.json().catch(() => null))) {
            return providerVeto("hd-output");
          }
          if (upResultRes.status === 429 || upResultRes.status >= 500) {
            return err("ai_upstream_error", 502);
          }
          return degradeToStep1("upscale_result_failed");
        }

        let upResultData;
        try {
          upResultData = await upResultRes.json();
        } catch {
          return degradeToStep1("upscale_invalid_response");
        }

        const hdImageUrl = extractFalImageUrl(upResultData);
        if (falPolicyViolation(upResultData) || falFlagged(upResultData)) return providerVeto("hd-output");
        if (!isAllowedFalImageUrl(hdImageUrl)) {
          return degradeToStep1("upscale_invalid_result_url");
        }
        const expiredBeforeReview = await expireIfNecessary();
        if (expiredBeforeReview) return expiredBeforeReview;
        const hdReview = await reviewOutput(env, job, "hd-output", hdImageUrl, upResultData);
        if (hdReview.action !== "allow") return failModeration(hdReview.error);
        const expiredAfterReview = await expireIfNecessary();
        if (expiredAfterReview) return expiredAfterReview;
        const finished = await env.DB.prepare(
          "UPDATE ai_jobs SET status = 'COMPLETED', stage = 'completed', result_image_url = ?, updated_at = ? WHERE id = ? AND user_id = ? AND stage = 'upscaling' AND refunded = 0 AND status NOT IN ('COMPLETED', 'FAILED', 'CANCELLED') AND EXISTS (SELECT 1 FROM ai_safety_checks s WHERE s.job_id = ai_jobs.id AND s.stage = 'hd-output' AND s.action = 'allow') RETURNING id",
        ).bind(hdImageUrl, new Date().toISOString(), job.id, userId).first();

        const balance = await getUserBalance(env, userId);
        if (!finished) return reply({ jobId: job.id, status: "IN_PROGRESS", stage: "checking", balance });
        return reply({
          jobId: job.id,
          tier: jobTier,
          status: "COMPLETED",
          stage: "completed",
          imageUrl: `/api/ai/jobs/${job.id}/image`,
          balance,
        });
      }

      if (upFalStatus === "FAILED" || upFalStatus === "CANCELLED" || upFalStatus === "CANCELED" || upFalStatus === "ERROR") {
        return degradeToStep1("upscale_failed");
      }

      const balance = await getUserBalance(env, userId);
      return reply({
        jobId: job.id,
        tier: jobTier,
        status: "ENHANCING_HD",
        stage: "upscaling",
        balance,
      });
    }

    // --- Step 1 (standard, pro_hd removing, or standalone upscale) ---
    if (!isAllowedFalQueueUrl(job.status_url) || !isAllowedFalQueueUrl(job.response_url)) {
      return err("invalid_upstream_url", 502);
    }

    let statusRes;
    try {
      statusRes = await fetchAllowedUrl(
        job.status_url,
        {
          method: "GET",
          headers: { Authorization: `Key ${key}`, Accept: "application/json" },
        },
        isAllowedFalQueueUrl,
      );
    } catch {
      return err("ai_upstream_error", 502);
    }

    if (!statusRes.ok) {
      if (statusRes.status === 422 && falPolicyViolation(await statusRes.json().catch(() => null))) {
        return providerVeto(jobTier === "pro_hd" ? "intermediate" : "output");
      }
      if (statusRes.status === 404 || statusRes.status === 410 || statusRes.status === 422) {
        const failRes = await failJobAndRefundOnce(env, job, "FAILED", "ai_job_failed").catch(() => ({ balance: 0 }));
        return reply({
          jobId: job.id,
          tier: jobTier,
          status: "FAILED",
          stage: "failed",
          error: "ai_job_failed",
          refunded: true,
          balance: failRes.balance,
        });
      }
      return err("ai_upstream_error", 502);
    }

    let statusData;
    try {
      statusData = await statusRes.json();
    } catch {
      return err("invalid_upstream_response", 502);
    }

    const falStatus = String(statusData?.status || "").toUpperCase();
    if (falPolicyViolation(statusData)) return providerVeto(jobTier === "pro_hd" ? "intermediate" : "output");
    if (falStatus === "IN_QUEUE" || falStatus === "IN_PROGRESS") {
      if (job.status !== falStatus) {
        await env.DB.prepare(
          "UPDATE ai_jobs SET status = ?, updated_at = ? WHERE id = ? AND user_id = ? AND stage = ? AND refunded = 0 AND status NOT IN ('COMPLETED', 'FAILED', 'CANCELLED')",
        ).bind(falStatus, new Date().toISOString(), job.id, userId, jobStage).run().catch(() => {});
      }
      const balance = await getUserBalance(env, userId);
      return reply({
        jobId: job.id,
        tier: jobTier,
        status: falStatus,
        stage: jobStage,
        balance,
        ...(typeof statusData?.queue_position === "number" ? { queuePosition: statusData.queue_position } : {}),
      });
    }

    if (falStatus === "COMPLETED") {
      let resultRes;
      try {
        resultRes = await fetchAllowedUrl(
          job.response_url,
          {
            method: "GET",
            headers: { Authorization: `Key ${key}`, Accept: "application/json" },
          },
          isAllowedFalQueueUrl,
        );
      } catch {
        return err("ai_upstream_error", 502);
      }

      if (!resultRes.ok) {
        if (resultRes.status === 422 && falPolicyViolation(await resultRes.json().catch(() => null))) {
          return providerVeto(jobTier === "pro_hd" ? "intermediate" : "output");
        }
        if (resultRes.status >= 400 && resultRes.status < 500 && resultRes.status !== 429) {
          const failRes = await failJobAndRefundOnce(env, job, "FAILED", "ai_job_failed").catch(() => ({ balance: 0 }));
          return reply({
            jobId: job.id,
            tier: jobTier,
            status: "FAILED",
            stage: "failed",
            error: "ai_job_failed",
            refunded: true,
            balance: failRes.balance,
          });
        }
        return err("ai_upstream_error", 502);
      }

      let resultData;
      try {
        resultData = await resultRes.json();
      } catch {
        return err("invalid_upstream_response", 502);
      }

      const rawImageUrl = extractFalImageUrl(resultData);
      if (falPolicyViolation(resultData) || falFlagged(resultData)) return providerVeto(jobTier === "pro_hd" ? "intermediate" : "output");
      if (!isAllowedFalImageUrl(rawImageUrl)) {
        const failRes = await failJobAndRefundOnce(env, job, "FAILED", "invalid_result_url").catch(() => ({ balance: 0 }));
        return reply(
          {
            error: "invalid_result_url",
            jobId: job.id,
            tier: jobTier,
            status: "FAILED",
            stage: "failed",
            refunded: true,
            balance: failRes.balance,
          },
          502,
        );
      }

      const expiredBeforeReview = await expireIfNecessary();
      if (expiredBeforeReview) return expiredBeforeReview;
      const reviewed = await reviewOutput(env, job, jobTier === "pro_hd" ? "intermediate" : "output", rawImageUrl, resultData);
      if (reviewed.action !== "allow") return failModeration(reviewed.error);
      const expiredAfterReview = await expireIfNecessary();
      if (expiredAfterReview) return expiredAfterReview;

      // Single-stage jobs (standard & standalone upscale) finish right here
      if (jobTier !== "pro_hd") {
        const finished = await env.DB.prepare(
          "UPDATE ai_jobs SET status = 'COMPLETED', stage = 'completed', result_image_url = ?, updated_at = ? WHERE id = ? AND user_id = ? AND refunded = 0 AND status NOT IN ('COMPLETED', 'FAILED', 'CANCELLED') AND EXISTS (SELECT 1 FROM ai_safety_checks s WHERE s.job_id = ai_jobs.id AND s.stage = 'output' AND s.action = 'allow') RETURNING id",
        ).bind(rawImageUrl, new Date().toISOString(), job.id, userId).first();

        const balance = await getUserBalance(env, userId);
        if (!finished) return reply({ jobId: job.id, status: "IN_PROGRESS", stage: "checking", balance });
        return reply({
          jobId: job.id,
          tier: jobTier,
          status: "COMPLETED",
          stage: "completed",
          imageUrl: `/api/ai/jobs/${job.id}/image`,
          balance,
        });
      }

      // Pro HD Step 1 finished -> chain Step 2 (HD Upscale)
      try {
        if (await isOutputHeld(env, job.id)) return failModeration("content_policy_violation");
        if (await isRestricted(env, userId)) return failModeration("ai_access_restricted");
      } catch { return failModeration("safety_unavailable"); }
      const nowIso = new Date().toISOString();
      const claimed = await env.DB.prepare(
        "UPDATE ai_jobs SET result_image_url = ?, status = 'ENHANCING_HD', stage = 'upscaling', updated_at = ? WHERE id = ? AND user_id = ? AND stage = 'removing' AND refunded = 0 AND status NOT IN ('COMPLETED', 'FAILED', 'CANCELLED') AND EXISTS (SELECT 1 FROM ai_safety_checks s WHERE s.job_id = ai_jobs.id AND s.stage = 'intermediate' AND s.action = 'allow') RETURNING id",
      ).bind(rawImageUrl, nowIso, job.id, userId).first();

      if (!claimed) {
        const balance = await getUserBalance(env, userId);
        return reply({
          jobId: job.id,
          tier: jobTier,
          status: "ENHANCING_HD",
          stage: "upscaling",
          balance,
        });
      }

      const aiCfg = resolveAiConfig(env);
      // Upscale the same bytes that were independently screened, not a
      // mutable third-party URL that could later return different content.
      const expiredBeforeUpscale = await expireIfNecessary();
      if (expiredBeforeUpscale) return expiredBeforeUpscale;
      const upSubmit = await submitToFalQueue(aiCfg.upscaleModel, { image_url: reviewed.dataUrl, enable_safety_checker: true }, key);
      const expiredAfterUpscaleSubmit = await expireIfNecessary();
      if (expiredAfterUpscaleSubmit) return expiredAfterUpscaleSubmit;
      if (!upSubmit.ok) {
        if (upSubmit.error === "content_policy_violation") {
          await recordProviderBlock(env, job.id, userId, "hd-output").catch(() => {});
          return failModeration("content_policy_violation");
        }
        const fb = await completeWithHdFallbackOnce(env, job, rawImageUrl, "upscale_submit_failed");
        if (!fb.fallbackApplied) {
          return reply({ jobId: job.id, status: "IN_PROGRESS", stage: "checking", balance: fb.balance });
        }
        return reply({
          jobId: job.id,
          tier: jobTier,
          status: "COMPLETED",
          stage: "completed",
          imageUrl: `/api/ai/jobs/${job.id}/image`,
          hdFallback: true,
          balance: fb.balance,
        });
      }

      await env.DB.prepare(
        "UPDATE ai_jobs SET upscale_request_id = ?, upscale_status_url = ?, upscale_response_url = ?, updated_at = ? WHERE id = ? AND user_id = ? AND refunded = 0 AND status NOT IN ('COMPLETED', 'FAILED', 'CANCELLED')",
      ).bind(
        upSubmit.falRequestId,
        upSubmit.statusUrl,
        upSubmit.responseUrl,
        new Date().toISOString(),
        job.id,
        userId,
      ).run();

      const balance = await getUserBalance(env, userId);
      return reply({
        jobId: job.id,
        tier: jobTier,
        status: "ENHANCING_HD",
        stage: "upscaling",
        balance,
      });
    }

    if (falStatus === "FAILED" || falStatus === "CANCELLED" || falStatus === "CANCELED" || falStatus === "ERROR") {
      const normalized = falStatus === "CANCELLED" || falStatus === "CANCELED" ? "CANCELLED" : "FAILED";
      const failRes = await failJobAndRefundOnce(env, job, normalized, "ai_job_failed").catch(() => ({ balance: 0 }));
      return reply({
        jobId: job.id,
        tier: jobTier,
        status: normalized,
        stage: "failed",
        error: "ai_job_failed",
        refunded: true,
        balance: failRes.balance,
      });
    }

    const balance = await getUserBalance(env, userId);
    return reply({
      jobId: job.id,
      tier: jobTier,
      status: job.status || "IN_QUEUE",
      stage: jobStage,
      balance,
    });
  }

  // --- First-party funnel events ---
  if (p === "/api/_site/events") {
    const enabled = env?.SHIPSITE_ENVIRONMENT === "production" && env.NEXT_PUBLIC_SITE_URL === productionOrigin &&
      url.origin === productionOrigin && request.headers.get(consentHeader) === consentValue &&
      request.headers.get("Sec-GPC") !== "1" && request.headers.get("DNT") !== "1";
    if (request.method === "HEAD") {
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store", ...(enabled ? { [consentHeader]: consentValue } : {}) } });
    }
    if (request.method !== "POST") return err("method_not_allowed", 405);
    if (!enabled) return err("analytics_disabled", 403);
    if (request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      return err("unsupported_media_type", 415);
    }
    if (Number(request.headers.get("Content-Length")) > 8192) return err("body_too_large", 413);
    if (!request.body) return err("invalid_request", 400);
    const reader = request.body.getReader();
    const chunks = [];
    let size = 0;
    let payload;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 8192) {
          await reader.cancel();
          return err("body_too_large", 413);
        }
        chunks.push(value);
      }
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return err("invalid_request", 400);
    } finally {
      reader.releaseLock();
    }
    const clean = cleanEvent(payload);
    if (!clean) return err("invalid_event", 400);
    if (!env?.DB) return err("storage_unavailable", 503);
    try {
      await ensureEventsTable(env);
      await ensurePrivacyRetention(env);
      const eventId = 'evt_' + crypto.randomUUID().replaceAll('-', '').slice(-16);
      const createdAt = new Date().toISOString();
      // Keep the legacy names and the existing retention job. The Worker
      // stamps the actual production project, independent of any browser input.
      const props = { ...clean.props, ...conversion.probe(request) };
      if (['paywall_shown','cta_click'].includes(clean.event)) Object.assign(props, conversion.offer(props.pack));
      await env.DB.batch([env.DB.prepare(
        "INSERT INTO shipsite_events (id,event,path,props,referrer,created_at,name,occurred_at,shipsite_project_id) VALUES (?,?,?,?,?,?,?,?,?)",
      ).bind(eventId, clean.event, clean.path, JSON.stringify(props), clean.referrer, createdAt,
        clean.event, createdAt, conversion.project), prepareAnalyticsRetentionRecord(env, eventId, createdAt)]);
      return reply({ ok: true }, 200, env.ANALYTICS_PLAUSIBLE_ENABLED === "true" ? { "X-Analytics-Plausible": "enabled-v1" } : {});
    } catch {
      return err("storage_unavailable", 503);
    }
  }

  // --- Contact form ---
  if (p !== "/api/_site/contact") return err("not_found", 404);
  if (request.method !== "POST") return err("method_not_allowed", 405);
  if (!request.headers.get("Content-Type")?.startsWith("application/json")) return err("unsupported_media_type", 415);
  if (Number(request.headers.get("Content-Length")) > 16384) return err("body_too_large", 413);
  const raw = await request.text();
  if (encoder.encode(raw).length > 16384) return err("body_too_large", 413);
  let data;
  try { data = JSON.parse(raw); } catch { return err("invalid_request", 400); }
  if (
    !data
    || Object.keys(data).some((k) => !["email", "message", "topic", "jobReference"].includes(k))
    || typeof data.email !== "string"
    || data.email.length > 254
    || !/^\S+@\S+\.\S+$/.test(data.email)
    || typeof data.message !== "string"
    || !data.message.trim()
    || data.message.trim().length > 4000
  ) {
    return err("invalid_request", 400);
  }
  const topic = normalizeContactTopic(data);
  if (!topic) return err("invalid_request", 400);
  try {
    const now = Date.now();
    const visitor = Array.from(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", encoder.encode(`${Math.floor(now / 3600000)}:${request.headers.get("CF-Connecting-IP")}`)),
      ),
    ).join("-");
    await env.DB.prepare("DELETE FROM contact_limits WHERE expires < ?").bind(now).run();
    const limit = await env.DB.prepare(
      "INSERT INTO contact_limits VALUES(?,?,1) ON CONFLICT(visitor) DO UPDATE SET count=count+1 RETURNING count",
    ).bind(visitor, now + 3600000).first();
    if (limit.count > 5) return err("rate_limited", 429);
    const caseReference = await storeContactMessage(env, p, data, topic, now);
    return reply({ ok: true, ...(caseReference ? { caseReference } : {}) });
  } catch {
    return err("storage_unavailable", 503);
  }
}
