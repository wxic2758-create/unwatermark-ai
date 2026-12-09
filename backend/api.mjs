const SESSION_COOKIE = "shipsite_session";
const HINT_COOKIE = "shipsite_session_hint";
const OAUTH_STATE_COOKIE = "shipsite_oauth_state";
const SESSION_TTL_SECONDS = 30 * 24 * 3600;
const OAUTH_STATE_TTL_SECONDS = 600;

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
