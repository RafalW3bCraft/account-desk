import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createGoogleOAuth } from "../live/oauth.mjs";

test("Google OAuth uses PKCE, single-use state, secure token file and refresh", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "desk-oauth-"));
  const original = process.cwd();
  const realFetch = globalThis.fetch;
  process.chdir(dir);
  t.after(async () => { globalThis.fetch = realFetch; process.chdir(original); await rm(dir, { recursive: true, force: true }); });
  const env = { DESK_GOOGLE_CLIENT_ID: "client-123.apps.googleusercontent.com", DESK_GOOGLE_CLIENT_SECRET: "secret-value" };
  const oauth = createGoogleOAuth(env, 5173);
  assert.equal(oauth.configured(), true);
  const authUrl = new URL(oauth.startUrl());
  assert.equal(authUrl.hostname, "accounts.google.com");
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authUrl.searchParams.get("client_id"), env.DESK_GOOGLE_CLIENT_ID);
  const state = authUrl.searchParams.get("state");
  const challenge = authUrl.searchParams.get("code_challenge");
  let capturedVerifier = "", refreshes = 0, revoked = 0;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target === "https://oauth2.googleapis.com/token") {
      const body = new URLSearchParams(String(options.body));
      if (body.get("grant_type") === "authorization_code") {
        capturedVerifier = body.get("code_verifier");
        assert.equal(body.get("code"), "auth-code");
        assert.equal(body.get("client_secret"), "secret-value");
        return Response.json({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/gmail.readonly" });
      }
      if (body.get("grant_type") === "refresh_token") { refreshes++; return Response.json({ access_token: "access-2", expires_in: 3600 }); }
    }
    if (target === "https://openidconnect.googleapis.com/v1/userinfo") return Response.json({ email: "operator@example.test" });
    if (target === "https://oauth2.googleapis.com/revoke") { revoked++; return new Response("", { status: 200 }); }
    throw Error("Unexpected fetch " + target);
  };
  const bad = await oauth.handleCallback(new URL("http://127.0.0.1:5173/oauth/google/callback?code=x&state=wrong"));
  assert.equal(bad.ok, false);
  const result = await oauth.handleCallback(new URL(`http://127.0.0.1:5173/oauth/google/callback?code=auth-code&state=${state}`));
  assert.equal(result.ok, true);
  assert.equal(result.account, "operator@example.test");
  assert.equal(createHash("sha256").update(capturedVerifier).digest("base64url"), challenge);
  assert.equal((await oauth.handleCallback(new URL(`http://127.0.0.1:5173/oauth/google/callback?code=auth-code&state=${state}`))).ok, false);
  const tokenFile = join(dir, ".local", "oauth-google.json");
  assert.equal((await stat(tokenFile)).mode & 0o777, 0o600);
  const status = oauth.status();
  assert.equal(status.connected, true);
  assert.equal(status.account, "operator@example.test");
  assert.equal(await oauth.getToken(), "access-1");
  // Force expiry to exercise refresh.
  const stored = JSON.parse(await (await import("node:fs/promises")).readFile(tokenFile, "utf8"));
  stored.expires_at = Date.now() - 1000;
  await (await import("node:fs/promises")).writeFile(tokenFile, JSON.stringify(stored));
  const fresh = createGoogleOAuth(env, 5173);
  assert.equal(await fresh.getToken(), "access-2");
  assert.equal(refreshes, 1);
  await fresh.disconnect();
  assert.equal(revoked, 1);
  assert.equal(fresh.status().connected, false);
  assert.equal(oauth.configured(), true);
  const unconfigured = createGoogleOAuth({}, 5173);
  assert.equal(unconfigured.configured(), false);
  assert.equal(unconfigured.startUrl(), null);
});

test("workspace status reports OAuth connection state and connector metadata is owner-scoped", async (t) => {
  const { liveWorker } = await import("./helpers/live-worker.mjs");
  const worker = await liveWorker(t, { async invoke() { throw Error("No provider call expected"); } }, {
    DESK_LOCAL: true, DESK_OAUTH_CONFIGURED: true, DESK_OAUTH_CONNECTED: true, DESK_OAUTH_ACCOUNT: "operator@example.test",
  });
  const status = await (await worker.call({ op: "status" })).json();
  assert.deepEqual(status.oauth, { configured: true, connected: true, account: "operator@example.test", expired: false });
  assert.equal(status.google, false); // no token or oauth runtime flag in this fixture
  worker.db.prepare("INSERT INTO connector_meta(owner,provider,account,status,scopes,updated) VALUES('A','google','operator@example.test','connected','[\"gmail.readonly\"]',1)").run();
  const list = await (await worker.call({ op: "connector:list" })).json();
  assert.equal(list.connectors.length, 1);
  assert.deepEqual(list.connectors[0].scopes, ["gmail.readonly"]);
  assert.equal((await (await worker.call({ op: "connector:list" }, "other")).json()).connectors.length, 0);
});
