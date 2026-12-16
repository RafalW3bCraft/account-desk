// Local-only Google OAuth 2.0 Authorization Code flow with PKCE and a
// single-use state value. Tokens live in a private local file (mode 0600)
// outside SQLite and browser storage. Credentials are never logged.
import { randomBytes, createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { resolve } from "node:path";

const defaultScopes = [
  "openid", "email",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/documents",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
].join(" ");
const pending = new Map();
const b64url = (buffer) => buffer.toString("base64url");

export function createGoogleOAuth(env, port) {
  const tokenPath = resolve(".local/oauth-google.json");
  const clientId = env.DESK_GOOGLE_CLIENT_ID || "";
  const clientSecret = env.DESK_GOOGLE_CLIENT_SECRET || "";
  const redirectUri = env.DESK_OAUTH_REDIRECT || `http://127.0.0.1:${port}/oauth/google/callback`;
  const scopes = (env.DESK_GOOGLE_SCOPES || defaultScopes).trim();
  let cache = null;

  const configured = () => Boolean(clientId && redirectUri.startsWith("http://127.0.0.1"));
  function readTokens() {
    if (cache) return cache;
    if (!existsSync(tokenPath)) return null;
    try { cache = JSON.parse(readFileSync(tokenPath, "utf8")); } catch { cache = null; }
    return cache;
  }
  function writeTokens(tokens) {
    cache = tokens;
    mkdirSync(resolve(".local"), { recursive: true, mode: 0o700 });
    writeFileSync(tokenPath, JSON.stringify(tokens), { mode: 0o600 });
    try { chmodSync(tokenPath, 0o600); } catch {}
  }
  function clearTokens() {
    cache = null;
    if (existsSync(tokenPath)) rmSync(tokenPath, { force: true });
  }

  function startUrl() {
    if (!configured()) return null;
    for (const [key, value] of pending) if (Date.now() - value.created > 600000) pending.delete(key);
    const state = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(32));
    const challenge = b64url(createHash("sha256").update(verifier).digest());
    pending.set(state, { verifier, created: Date.now() });
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", scopes);
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "true");
    return url.href;
  }

  async function handleCallback(url) {
    const state = url.searchParams.get("state") || "";
    const code = url.searchParams.get("code") || "";
    const error = url.searchParams.get("error") || "";
    const entry = pending.get(state);
    pending.delete(state);
    if (!entry || Date.now() - entry.created > 600000) return { ok: false, error: "Sign-in state expired or was already used. Start again." };
    if (error) return { ok: false, error: "Google sign-in was cancelled or denied." };
    if (!code) return { ok: false, error: "Google did not return an authorization code." };
    const body = new URLSearchParams({
      code, client_id: clientId, redirect_uri: redirectUri, grant_type: "authorization_code", code_verifier: entry.verifier,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
    });
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body, signal: AbortSignal.timeout(15000), redirect: "error",
    });
    if (!response.ok) return { ok: false, error: "Google rejected the sign-in exchange. Check the OAuth client and redirect URI." };
    const data = await response.json();
    if (!data.access_token || !Number.isFinite(data.expires_in)) return { ok: false, error: "Google returned an incomplete token response." };
    let account = "";
    try {
      const info = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { authorization: "Bearer " + data.access_token, accept: "application/json" },
        signal: AbortSignal.timeout(10000), redirect: "error",
      });
      if (info.ok) account = String((await info.json()).email || "").slice(0, 254);
    } catch {}
    writeTokens({
      access_token: data.access_token,
      refresh_token: data.refresh_token || "",
      expires_at: Date.now() + Math.max(0, data.expires_in - 60) * 1000,
      scope: String(data.scope || scopes).slice(0, 2000),
      account,
    });
    return { ok: true, account, scope: String(data.scope || scopes) };
  }

  async function getToken() {
    const tokens = readTokens();
    if (!tokens) return null;
    if (tokens.access_token && tokens.expires_at > Date.now() + 15000) return tokens.access_token;
    if (!tokens.refresh_token) return null;
    try {
      const response = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({ client_id: clientId, grant_type: "refresh_token", refresh_token: tokens.refresh_token, ...(clientSecret ? { client_secret: clientSecret } : {}) }),
        signal: AbortSignal.timeout(15000), redirect: "error",
      });
      if (!response.ok) { tokens.expired = true; writeTokens(tokens); return null; }
      const data = await response.json();
      if (!data.access_token) return null;
      const next = { ...tokens, access_token: data.access_token, expires_at: Date.now() + Math.max(0, Number(data.expires_in || 3600) - 60) * 1000, expired: false };
      if (data.refresh_token) next.refresh_token = data.refresh_token;
      writeTokens(next);
      return next.access_token;
    } catch { return null; }
  }

  async function disconnect() {
    const tokens = readTokens();
    if (tokens) {
      const token = tokens.refresh_token || tokens.access_token;
      if (token) {
        try {
          await fetch("https://oauth2.googleapis.com/revoke", {
            method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10000), redirect: "error",
          });
        } catch {}
      }
    }
    clearTokens();
    return { disconnected: true };
  }

  function status() {
    const tokens = readTokens();
    return {
      configured: configured(),
      connected: Boolean(tokens && (tokens.access_token || tokens.refresh_token) && !tokens.expired),
      expired: Boolean(tokens?.expired),
      account: tokens?.account || "",
      scopes: tokens?.scope ? tokens.scope.split(/\s+/).filter(Boolean) : [],
      expiresAt: tokens?.expires_at || null,
      hasRefresh: Boolean(tokens?.refresh_token),
      redirectUri: configured() ? redirectUri : "",
    };
  }

  return { configured, startUrl, handleCallback, getToken, disconnect, status };
}
