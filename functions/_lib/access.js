// Verifies the Cloudflare Access JWT that Access adds to every request it lets
// through (Cf-Access-Jwt-Assertion). The function fails closed: without a
// configured team domain and audience, or without a valid token, it rejects.
//
// Service tokens also receive this JWT (with common_name and no email), so no
// identity claim is required beyond a valid signature, issuer, audience and time.

const JWKS_TTL_MS = 5 * 60 * 1000;
// After an unknown kid forces a refetch, wait this long before forcing another.
const JWKS_FORCED_REFRESH_MS = 30 * 1000;
const JWKS_TIMEOUT_MS = 5000;
const CLOCK_SKEW_S = 60;
const TEAM_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const jwksCache = new Map();

export function resetAccessKeyCache() {
  jwksCache.clear();
}

export function normalizeTeamDomain(value) {
  if (typeof value !== "string") return "";
  const host = value.trim().toLowerCase().replace(/^https:\/\//, "").replace(/\/+$/, "");
  return TEAM_DOMAIN.test(host) ? host : "";
}

function base64UrlToBytes(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value)) {
    throw new Error("bad base64url");
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeJson(segment) {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(segment)));
}

async function fetchKeys(teamDomain) {
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`certs ${response.status}`);
  const body = await response.json();
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  return keys.filter((key) => key && key.kty === "RSA" && typeof key.kid === "string");
}

async function keysFor(teamDomain, now, { force = false } = {}) {
  const entry = jwksCache.get(teamDomain);
  const fresh = entry && now - entry.fetchedAt < JWKS_TTL_MS;
  const forcedRecently = entry && now - entry.fetchedAt < JWKS_FORCED_REFRESH_MS;
  if (entry && (fresh && !force || force && forcedRecently)) return entry.keys;
  const keys = await fetchKeys(teamDomain);
  jwksCache.set(teamDomain, { keys, fetchedAt: now });
  return keys;
}

async function verifySignature(jwk, signingInput, signature) {
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, new TextEncoder().encode(signingInput));
}

// Returns { ok: true, claims } or { ok: false, reason }. Reasons are short
// codes, safe to log; they never contain the token.
export async function verifyAccessRequest(request, env, { now = Date.now() } = {}) {
  const teamDomain = normalizeTeamDomain(env?.CF_ACCESS_TEAM_DOMAIN);
  const audience = typeof env?.CF_ACCESS_AUD === "string" ? env.CF_ACCESS_AUD.trim() : "";
  if (!teamDomain || !audience) return { ok: false, reason: "not-configured" };

  const token = request?.headers?.get?.("Cf-Access-Jwt-Assertion");
  if (!token) return { ok: false, reason: "missing" };

  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };

  let header;
  let claims;
  let signature;
  try {
    header = decodeJson(parts[0]);
    claims = decodeJson(parts[1]);
    signature = base64UrlToBytes(parts[2]);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (header?.alg !== "RS256" || typeof header.kid !== "string") return { ok: false, reason: "alg" };

  let key;
  try {
    key = (await keysFor(teamDomain, now)).find((item) => item.kid === header.kid);
    if (!key) key = (await keysFor(teamDomain, now, { force: true })).find((item) => item.kid === header.kid);
  } catch {
    return { ok: false, reason: "certs-unavailable" };
  }
  if (!key) return { ok: false, reason: "unknown-key" };

  let valid = false;
  try {
    valid = await verifySignature(key, `${parts[0]}.${parts[1]}`, signature);
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "signature" };

  const nowS = Math.floor(now / 1000);
  if (claims?.iss !== `https://${teamDomain}`) return { ok: false, reason: "issuer" };
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(audience)) return { ok: false, reason: "audience" };
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S <= nowS) return { ok: false, reason: "expired" };
  if (typeof claims.nbf === "number" && claims.nbf - CLOCK_SKEW_S > nowS) return { ok: false, reason: "not-yet-valid" };

  return { ok: true, claims };
}
