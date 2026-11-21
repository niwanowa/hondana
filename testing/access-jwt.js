// Test-only Access stand-in: an RSA key pair, a JWKS, and a signer.
export const TEAM = "example-team.cloudflareaccess.com";
export const AUD = "test-audience-value";

function b64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

export async function makeKey(kid = "test-kid") {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { kid, privateKey: pair.privateKey, jwk: { kty: "RSA", kid, alg: "RS256", use: "sig", n: jwk.n, e: jwk.e } };
}

export async function sign(key, claims, header = {}) {
  const head = b64url(JSON.stringify({ alg: "RS256", kid: key.kid, typ: "JWT", ...header }));
  const body = b64url(JSON.stringify(claims));
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(signature))}`;
}

export function claims(extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  return { iss: `https://${TEAM}`, aud: [AUD], iat: now, nbf: now, exp: now + 600, ...extra };
}

export function request(token, url = "https://hondana.example/api/books") {
  const headers = new Headers();
  if (token) headers.set("Cf-Access-Jwt-Assertion", token);
  return new Request(url, { headers });
}

// Replaces fetch so the certs URL serves the given keys; other URLs go to `next`.
export function mockFetch(keys, next) {
  const original = globalThis.fetch;
  const calls = { certs: 0 };
  globalThis.fetch = async (url, init) => {
    if (String(url) === `https://${TEAM}/cdn-cgi/access/certs`) {
      calls.certs += 1;
      return Response.json({ keys: keys.map((key) => key.jwk) });
    }
    if (next) return next(url, init);
    throw new Error(`unexpected fetch ${url}`);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}
