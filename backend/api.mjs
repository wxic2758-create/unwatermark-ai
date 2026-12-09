const SESSION_COOKIE = "shipsite_session";
const HINT_COOKIE = "shipsite_session_hint";
const OAUTH_STATE_COOKIE = "shipsite_oauth_state";
const SESSION_TTL_SECONDS = 30 * 24 * 3600;
const OAUTH_STATE_TTL_SECONDS = 600;

const DEFAULT_FAL_MODEL = "fal-ai/flux-pro/kontext";
const DEFAULT_AI_FREE_DAILY_LIMIT = 3;
const DEFAULT_AI_PAID_DAILY_LIMIT = 50;
const DEFAULT_AI_GLOBAL_DAILY_LIMIT = 200;
const AI_MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const AI_MAX_BODY_BYTES = 9 * 1024 * 1024;
const AI_WATERMARK_PROMPT =
  "Remove all visible watermarks, logos, semi-transparent text overlays, diagonal stamp patterns, and date stamps from this photo. Reconstruct the covered background, textures, lighting, and subject details naturally and seamlessly. Keep the rest of the original image completely unchanged.";

const ensuredAiDbs = new WeakSet();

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

function resolveFalModel(env) {
  const raw = typeof env?.FAL_MODEL === "string" ? env.FAL_MODEL.trim().replace(/^\/+|\/+$/g, "") : "";
  if (!raw || raw.includes("..") || !/^[A-Za-z0-9._/-]+$/.test(raw)) {
    return DEFAULT_FAL_MODEL;
  }
  return raw;
}

function parsePositiveInt(value, fallback) {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function aiLimitsFor(env, session) {
  const freeLimit = parsePositiveInt(env?.AI_FREE_DAILY_LIMIT, DEFAULT_AI_FREE_DAILY_LIMIT);
  const paidLimit = parsePositiveInt(env?.AI_PAID_DAILY_LIMIT, DEFAULT_AI_PAID_DAILY_LIMIT);
  const globalLimit = parsePositiveInt(env?.AI_GLOBAL_DAILY_LIMIT, DEFAULT_AI_GLOBAL_DAILY_LIMIT);
  const isPaid = Boolean(session?.subscription) || (typeof session?.plan === "string" && session.plan !== "free");
  return {
    userLimit: isPaid ? paidLimit : freeLimit,
    freeLimit,
    paidLimit,
    globalLimit,
  };
}

function userIdForSession(session) {
  const raw = typeof session?.sub === "string" && session.sub.trim() ? session.sub.trim() : session?.email;
  return String(raw || "").trim();
}

function utcDayString(date = new Date()) {
  return date.toISOString().slice(0, 10);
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
    "CREATE TABLE IF NOT EXISTS ai_jobs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, model TEXT NOT NULL, fal_request_id TEXT, status_url TEXT NOT NULL, response_url TEXT NOT NULL, result_image_url TEXT, status TEXT NOT NULL, error TEXT, refunded INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_ai_jobs_user_created ON ai_jobs (user_id, created_at DESC)",
  ).run();
  ensuredAiDbs.add(env.DB);
}

async function reserveAiQuota(env, userId, dayUtc, userLimit, globalLimit) {
  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO ai_usage_daily (user_id, day_utc, used_count, updated_at) VALUES (?, ?, 0, ?)",
  ).bind(userId, dayUtc, nowIso).run();

  const userRow = await env.DB.prepare(
    "UPDATE ai_usage_daily SET used_count = used_count + 1, updated_at = ? WHERE user_id = ? AND day_utc = ? AND used_count < ? RETURNING used_count",
  ).bind(nowIso, userId, dayUtc, userLimit).first();

  if (!userRow || typeof userRow.used_count !== "number") {
    return { ok: false, globalLimited: false, remaining: 0, limit: userLimit };
  }

  await env.DB.prepare(
    "INSERT OR IGNORE INTO ai_usage_global (day_utc, used_count, updated_at) VALUES (?, 0, ?)",
  ).bind(dayUtc, nowIso).run();

  const globalRow = await env.DB.prepare(
    "UPDATE ai_usage_global SET used_count = used_count + 1, updated_at = ? WHERE day_utc = ? AND used_count < ? RETURNING used_count",
  ).bind(nowIso, dayUtc, globalLimit).first();

  if (!globalRow || typeof globalRow.used_count !== "number") {
    await env.DB.prepare(
      "UPDATE ai_usage_daily SET used_count = CASE WHEN used_count > 0 THEN used_count - 1 ELSE 0 END, updated_at = ? WHERE user_id = ? AND day_utc = ?",
    ).bind(new Date().toISOString(), userId, dayUtc).run();
    return { ok: false, globalLimited: true, remaining: 0, limit: userLimit };
  }

  return {
    ok: true,
    usedCount: userRow.used_count,
    remaining: Math.max(0, userLimit - userRow.used_count),
    limit: userLimit,
  };
}

async function refundAiQuota(env, userId, dayUtc) {
  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    "UPDATE ai_usage_daily SET used_count = CASE WHEN used_count > 0 THEN used_count - 1 ELSE 0 END, updated_at = ? WHERE user_id = ? AND day_utc = ?",
  ).bind(nowIso, userId, dayUtc).run();
  await env.DB.prepare(
    "UPDATE ai_usage_global SET used_count = CASE WHEN used_count > 0 THEN used_count - 1 ELSE 0 END, updated_at = ? WHERE day_utc = ?",
  ).bind(nowIso, dayUtc).run();
}

async function failJobAndRefundOnce(env, job, status, errorCode) {
  const nowIso = new Date().toISOString();
  const updated = await env.DB.prepare(
    "UPDATE ai_jobs SET status = ?, error = ?, refunded = 1, updated_at = ? WHERE id = ? AND user_id = ? AND refunded = 0 RETURNING id, created_at",
  ).bind(status, errorCode, nowIso, job.id, job.user_id).first();
  if (updated) {
    const dayUtc = typeof updated.created_at === "string" && updated.created_at.length >= 10
      ? updated.created_at.slice(0, 10)
      : utcDayString();
    await refundAiQuota(env, job.user_id, dayUtc);
    return true;
  }
  return false;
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

  if (request.method === "POST" && request.headers.get("Origin") !== url.origin && p !== "/api/pay/webhook") {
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

  // --- Payments (not connected yet; never 500) ---
  if (p === "/api/pay/status" && isRead) {
    return reply({ keysBound: false, mode: "test" });
  }
  if (p.startsWith("/api/pay/")) {
    return err("payments_not_connected", 503);
  }

  // --- Batch entitlement check ---
  if (p === "/api/batch/access" || p === "/api/batch/export") {
    const session = await readSession(request, env);
    if (!session) return err("unauthenticated", 401);
    return reply({ error: "subscription_required", plan: session.plan || "free" }, 403);
  }

  // --- AI Auto Remove (fal.ai Queue API) ---
  if (p === "/api/ai/status") {
    if (!isRead) return err("method_not_allowed", 405);
    const configured = Boolean(getFalKey(env));
    const model = resolveFalModel(env);
    const session = await readSession(request, env);
    const signedIn = Boolean(session);
    const { userLimit, globalLimit } = aiLimitsFor(env, session);
    const dayUtc = utcDayString();

    let used = 0;
    let globalLimited = false;
    if (env?.DB) {
      try {
        await ensureAiTables(env);
        const globalRow = await env.DB.prepare(
          "SELECT used_count FROM ai_usage_global WHERE day_utc = ?",
        ).bind(dayUtc).first();
        globalLimited = Number(globalRow?.used_count ?? 0) >= globalLimit;
        if (signedIn) {
          const userId = userIdForSession(session);
          const userRow = await env.DB.prepare(
            "SELECT used_count FROM ai_usage_daily WHERE user_id = ? AND day_utc = ?",
          ).bind(userId, dayUtc).first();
          used = Number(userRow?.used_count ?? 0);
        }
      } catch {
        // Degrade gracefully on status read if D1 is momentarily unavailable
      }
    }

    const remaining = signedIn ? Math.max(0, userLimit - used) : 0;
    return reply({
      configured,
      signedIn,
      remaining,
      limit: userLimit,
      globalLimited,
      model,
    });
  }

  if (p === "/api/ai/remove-watermark") {
    if (request.method !== "POST") return err("method_not_allowed", 405);
    const key = getFalKey(env);
    if (!key) return err("ai_not_configured", 503);

    const session = await readSession(request, env);
    if (!session) return err("sign_in_required", 401);

    if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
      return err("unsupported_media_type", 415);
    }
    const contentLength = Number(request.headers.get("Content-Length"));
    if (Number.isFinite(contentLength) && contentLength > AI_MAX_BODY_BYTES) {
      return err("image_too_large", 413);
    }

    const rawBody = await request.text();
    if (encoder.encode(rawBody).length > AI_MAX_BODY_BYTES) {
      return err("image_too_large", 413);
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return err("invalid_request", 400);
    }

    const imgCheck = validateImageDataUrl(payload?.imageDataUrl);
    if (!imgCheck.ok) {
      return err(imgCheck.error, imgCheck.status);
    }

    if (!env?.DB) return err("storage_unavailable", 503);
    const userId = userIdForSession(session);
    const { userLimit, globalLimit } = aiLimitsFor(env, session);
    const dayUtc = utcDayString();
    const model = resolveFalModel(env);

    let reservation;
    try {
      await ensureAiTables(env);
      reservation = await reserveAiQuota(env, userId, dayUtc, userLimit, globalLimit);
    } catch {
      return err("storage_unavailable", 503);
    }

    if (!reservation.ok) {
      return reply(
        {
          error: "daily_limit_reached",
          remaining: 0,
          limit: reservation.limit,
          ...(reservation.globalLimited ? { globalLimited: true } : {}),
        },
        429,
      );
    }

    const queueEndpoint = `https://queue.fal.run/${model}`;
    let falResponse;
    try {
      falResponse = await fetch(queueEndpoint, {
        method: "POST",
        headers: {
          Authorization: `Key ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          image_url: payload.imageDataUrl,
          prompt: AI_WATERMARK_PROMPT,
          output_format: "png",
          safety_tolerance: "2",
        }),
      });
    } catch {
      await refundAiQuota(env, userId, dayUtc).catch(() => {});
      return err("ai_upstream_error", 502);
    }

    if (!falResponse.ok) {
      await refundAiQuota(env, userId, dayUtc).catch(() => {});
      return err("ai_upstream_error", 502);
    }

    let falData;
    try {
      falData = await falResponse.json();
    } catch {
      await refundAiQuota(env, userId, dayUtc).catch(() => {});
      return err("invalid_upstream_response", 502);
    }

    const statusUrl = typeof falData?.status_url === "string" ? falData.status_url : "";
    const responseUrl = typeof falData?.response_url === "string" ? falData.response_url : "";
    const falRequestId = typeof falData?.request_id === "string" ? falData.request_id : null;

    if (!isAllowedFalQueueUrl(statusUrl) || !isAllowedFalQueueUrl(responseUrl)) {
      await refundAiQuota(env, userId, dayUtc).catch(() => {});
      return err("invalid_upstream_response", 502);
    }

    const jobId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    try {
      await env.DB.prepare(
        "INSERT INTO ai_jobs (id, user_id, model, fal_request_id, status_url, response_url, result_image_url, status, error, refunded, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, 0, ?, ?)",
      ).bind(
        jobId,
        userId,
        model,
        falRequestId,
        statusUrl,
        responseUrl,
        "IN_QUEUE",
        nowIso,
        nowIso,
      ).run();
    } catch {
      await refundAiQuota(env, userId, dayUtc).catch(() => {});
      return err("storage_unavailable", 503);
    }

    return reply(
      {
        jobId,
        status: "IN_QUEUE",
        remaining: reservation.remaining,
        limit: reservation.limit,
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
      job = await env.DB.prepare("SELECT * FROM ai_jobs WHERE id = ?").bind(jobId).first();
    } catch {
      return err("storage_unavailable", 503);
    }

    if (!job) return err("job_not_found", 404);
    if (job.user_id !== userId) return err("forbidden", 403);
    if (job.status !== "COMPLETED" || !job.result_image_url) return err("job_not_ready", 409);
    if (!isAllowedFalImageUrl(job.result_image_url)) return err("invalid_result_url", 502);

    let imgRes;
    try {
      imgRes = await fetchAllowedUrl(job.result_image_url, { method: "GET" }, isAllowedFalImageUrl);
    } catch {
      return err("invalid_result_url", 502);
    }

    if (!imgRes.ok) return err("image_fetch_failed", 502);
    const rawType = (imgRes.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    const contentType =
      rawType === "image/png" || rawType === "image/jpeg" || rawType === "image/webp"
        ? rawType
        : "image/png";

    const headers = new Headers({
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    });
    return new Response(imgRes.body, { status: 200, headers });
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
      job = await env.DB.prepare("SELECT * FROM ai_jobs WHERE id = ?").bind(jobId).first();
    } catch {
      return err("storage_unavailable", 503);
    }

    if (!job) return err("job_not_found", 404);
    if (job.user_id !== userId) return err("forbidden", 403);

    if (job.status === "COMPLETED" && job.result_image_url) {
      return reply({
        jobId: job.id,
        status: "COMPLETED",
        imageUrl: `/api/ai/jobs/${job.id}/image`,
      });
    }
    if (job.status === "FAILED" || job.status === "CANCELLED") {
      return reply({
        jobId: job.id,
        status: job.status,
        error: job.error || "ai_job_failed",
        refunded: Boolean(job.refunded),
      });
    }

    const key = getFalKey(env);
    if (!key) return err("ai_not_configured", 503);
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
      if (statusRes.status === 404 || statusRes.status === 410 || statusRes.status === 422) {
        await failJobAndRefundOnce(env, job, "FAILED", "ai_job_failed").catch(() => {});
        return reply({
          jobId: job.id,
          status: "FAILED",
          error: "ai_job_failed",
          refunded: true,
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
    if (falStatus === "IN_QUEUE" || falStatus === "IN_PROGRESS") {
      if (job.status !== falStatus) {
        await env.DB.prepare(
          "UPDATE ai_jobs SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        ).bind(falStatus, new Date().toISOString(), job.id, userId).run().catch(() => {});
      }
      return reply({
        jobId: job.id,
        status: falStatus,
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
        if (resultRes.status >= 400 && resultRes.status < 500 && resultRes.status !== 429) {
          await failJobAndRefundOnce(env, job, "FAILED", "ai_job_failed").catch(() => {});
          return reply({
            jobId: job.id,
            status: "FAILED",
            error: "ai_job_failed",
            refunded: true,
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

      const rawImageUrl =
        resultData?.images?.[0]?.url
        ?? resultData?.image?.url
        ?? resultData?.output?.images?.[0]?.url
        ?? "";

      if (!isAllowedFalImageUrl(rawImageUrl)) {
        await failJobAndRefundOnce(env, job, "FAILED", "invalid_result_url").catch(() => {});
        return reply(
          {
            error: "invalid_result_url",
            jobId: job.id,
            status: "FAILED",
            refunded: true,
          },
          502,
        );
      }

      await env.DB.prepare(
        "UPDATE ai_jobs SET status = 'COMPLETED', result_image_url = ?, updated_at = ? WHERE id = ? AND user_id = ?",
      ).bind(rawImageUrl, new Date().toISOString(), job.id, userId).run();

      return reply({
        jobId: job.id,
        status: "COMPLETED",
        imageUrl: `/api/ai/jobs/${job.id}/image`,
      });
    }

    if (falStatus === "FAILED" || falStatus === "CANCELLED" || falStatus === "CANCELED" || falStatus === "ERROR") {
      const normalized = falStatus === "CANCELLED" || falStatus === "CANCELED" ? "CANCELLED" : "FAILED";
      await failJobAndRefundOnce(env, job, normalized, "ai_job_failed").catch(() => {});
      return reply({
        jobId: job.id,
        status: normalized,
        error: "ai_job_failed",
        refunded: true,
      });
    }

    return reply({
      jobId: job.id,
      status: job.status || "IN_QUEUE",
    });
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
    || Object.keys(data).some((k) => !["email", "message"].includes(k))
    || typeof data.email !== "string"
    || data.email.length > 254
    || !/^\S+@\S+\.\S+$/.test(data.email)
    || typeof data.message !== "string"
    || !data.message.trim()
    || data.message.trim().length > 4000
  ) {
    return err("invalid_request", 400);
  }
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
    await env.DB.prepare("INSERT INTO shipsite_contact_messages VALUES(?,?,?,?)").bind(
      crypto.randomUUID(),
      p,
      JSON.stringify({ email: data.email, message: data.message.trim() }),
      new Date().toISOString(),
    ).run();
    return reply({ ok: true });
  } catch {
    return err("storage_unavailable", 503);
  }
}
