import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { normalizeTeamDomain, resetAccessKeyCache, verifyAccessRequest } from "../functions/_lib/access.js";
import { AUD, TEAM, claims, makeKey, mockFetch, request, sign } from "../testing/access-jwt.js";

const env = { CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD };
const key = await makeKey("k1");
const otherKey = await makeKey("k1");
let mock;

beforeEach(() => {
  resetAccessKeyCache();
  mock = mockFetch([key]);
});

afterEach(() => mock.restore());

test("accepts a valid user JWT", async () => {
  const token = await sign(key, claims({ email: "user@example.invalid", sub: "user-1" }));
  const result = await verifyAccessRequest(request(token), env);
  assert.equal(result.ok, true);
});

test("accepts a service-token JWT with common_name and no email", async () => {
  const token = await sign(key, claims({ common_name: "client-id.access", sub: "" }));
  const result = await verifyAccessRequest(request(token), env);
  assert.equal(result.ok, true);
  assert.equal(result.claims.email, undefined);
});

test("rejects a missing header", async () => {
  assert.deepEqual(await verifyAccessRequest(request(null), env), { ok: false, reason: "missing" });
});

test("rejects when the team domain or audience is unset", async () => {
  const token = await sign(key, claims());
  for (const partial of [{}, { CF_ACCESS_AUD: AUD }, { CF_ACCESS_TEAM_DOMAIN: TEAM }, { CF_ACCESS_TEAM_DOMAIN: "not a host", CF_ACCESS_AUD: AUD }]) {
    assert.deepEqual(await verifyAccessRequest(request(token), partial), { ok: false, reason: "not-configured" });
  }
  assert.equal(mock.calls.certs, 0);
});

test("rejects a token signed by a different key with the same kid", async () => {
  const token = await sign(otherKey, claims());
  assert.equal((await verifyAccessRequest(request(token), env)).reason, "signature");
});

test("rejects a tampered payload", async () => {
  const token = await sign(key, claims());
  const [head, , sig] = token.split(".");
  const forged = Buffer.from(JSON.stringify(claims({ aud: [AUD], email: "evil@example.invalid" }))).toString("base64url");
  assert.equal((await verifyAccessRequest(request(`${head}.${forged}.${sig}`), env)).reason, "signature");
});

test("rejects alg none and HS256", async () => {
  const body = Buffer.from(JSON.stringify(claims())).toString("base64url");
  for (const alg of ["none", "HS256"]) {
    const head = Buffer.from(JSON.stringify({ alg, kid: "k1" })).toString("base64url");
    assert.equal((await verifyAccessRequest(request(`${head}.${body}.`), env)).reason, "alg");
  }
});

test("rejects wrong audience, wrong issuer, expired and future tokens", async () => {
  const now = Math.floor(Date.now() / 1000);
  const cases = [
    [claims({ aud: ["someone-else"] }), "audience"],
    [claims({ iss: "https://other-team.cloudflareaccess.com" }), "issuer"],
    [claims({ exp: now - 3600 }), "expired"],
    [claims({ nbf: now + 3600 }), "not-yet-valid"],
  ];
  for (const [payload, reason] of cases) {
    assert.equal((await verifyAccessRequest(request(await sign(key, payload)), env)).reason, reason);
  }
});

test("rejects garbage and unknown kids", async () => {
  assert.equal((await verifyAccessRequest(request("a.b"), env)).reason, "malformed");
  assert.equal((await verifyAccessRequest(request("!!.??.**"), env)).reason, "malformed");
  const token = await sign(await makeKey("unknown"), claims());
  assert.equal((await verifyAccessRequest(request(token), env)).reason, "unknown-key");
});

test("caches the JWKS between requests", async () => {
  const token = await sign(key, claims());
  await verifyAccessRequest(request(token), env);
  await verifyAccessRequest(request(token), env);
  await verifyAccessRequest(request(token), env);
  assert.equal(mock.calls.certs, 1);
});

test("refetches the JWKS after the TTL", async () => {
  const token = await sign(key, claims());
  const start = Date.now();
  await verifyAccessRequest(request(token), env, { now: start });
  await verifyAccessRequest(request(token), env, { now: start + 6 * 60 * 1000 });
  assert.equal(mock.calls.certs, 2);
});

test("fails closed when the certs endpoint is down", async () => {
  mock.restore();
  globalThis.fetch = async () => new Response("down", { status: 500 });
  const token = await sign(key, claims());
  assert.equal((await verifyAccessRequest(request(token), env)).reason, "certs-unavailable");
});

test("normalizes the team domain", () => {
  assert.equal(normalizeTeamDomain(`https://${TEAM}/`), TEAM);
  assert.equal(normalizeTeamDomain(TEAM.toUpperCase()), TEAM);
  assert.equal(normalizeTeamDomain("evil.example/path?x"), "");
  assert.equal(normalizeTeamDomain(""), "");
});
