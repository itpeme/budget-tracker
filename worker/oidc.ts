// Google·카카오·Apple OpenID Connect: 인가 주소, 코드 교환, ID 토큰 검증(서명·iss·aud·exp·nonce).
// 비밀 값은 Workers Secrets(로컬은 .dev.vars)에서만 읽는다.
import { randomToken, sha256B64url } from "./session";

export type Provider = "google" | "kakao" | "apple";
export type ProviderCode = "GOOGLE" | "KAKAO" | "APPLE";
export const PROVIDER_CODE: Record<Provider, ProviderCode> = { google: "GOOGLE", kakao: "KAKAO", apple: "APPLE" };
export const PROVIDERS = Object.keys(PROVIDER_CODE) as Provider[];
export const providerOf = (code: string): Provider | null => PROVIDERS.find((p) => PROVIDER_CODE[p] === code) ?? null;

export interface AuthSecrets {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** 카카오 REST API 키(client_id) */
  KAKAO_CLIENT_ID?: string;
  /** 카카오 콘솔에서 Client Secret을 켰을 때만 */
  KAKAO_CLIENT_SECRET?: string;
  /** Apple Services ID(웹 로그인용 client_id) */
  APPLE_CLIENT_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  /** Apple에서 받은 .p8 키(PEM 전체) */
  APPLE_PRIVATE_KEY?: string;
}

interface ProviderConfig {
  authorize: string;
  token: string;
  jwks: string;
  issuers: string[];
  scope: string;
  /** PKCE 사용(Apple 웹 흐름은 client_secret JWT로 대신한다) */
  pkce: boolean;
  /** Apple은 이름·이메일을 요청하면 form_post로 돌아온다 */
  formPost: boolean;
}

const CONFIG: Record<Provider, ProviderConfig> = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    jwks: "https://www.googleapis.com/oauth2/v3/certs",
    issuers: ["https://accounts.google.com", "accounts.google.com"],
    scope: "openid email profile",
    pkce: true,
    formPost: false,
  },
  kakao: {
    authorize: "https://kauth.kakao.com/oauth/authorize",
    token: "https://kauth.kakao.com/oauth/token",
    jwks: "https://kauth.kakao.com/.well-known/jwks.json",
    issuers: ["https://kauth.kakao.com"],
    // 이메일은 비즈 앱 심사가 필요해 요청하지 않는다(별명만)
    scope: "openid profile_nickname",
    pkce: true,
    formPost: false,
  },
  apple: {
    authorize: "https://appleid.apple.com/auth/authorize",
    token: "https://appleid.apple.com/auth/token",
    jwks: "https://appleid.apple.com/auth/keys",
    issuers: ["https://appleid.apple.com"],
    scope: "name email",
    pkce: false,
    formPost: true,
  },
};

export function configured(env: AuthSecrets): Record<Provider, boolean> {
  return {
    google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    kakao: !!env.KAKAO_CLIENT_ID,
    apple: !!(env.APPLE_CLIENT_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY),
  };
}

export function clientId(p: Provider, env: AuthSecrets): string {
  return ({ google: env.GOOGLE_CLIENT_ID, kakao: env.KAKAO_CLIENT_ID, apple: env.APPLE_CLIENT_ID })[p] ?? "";
}

export const redirectUri = (p: Provider, origin: string) => `${origin}/api/auth/callback/${p}`;

/** 로그인 시작 시 브라우저 쿠키에만 남기는 값(state는 주소에도 실려 돌아와 쿠키와 비교한다) */
export interface PendingLogin {
  provider: Provider;
  state: string;
  nonce: string;
  verifier: string | null;
  intent: "login" | "link";
  /** 초대 링크로 들어온 경우 초대 토큰 */
  invite: string | null;
  created: number;
}

export async function beginLogin(p: Provider, env: AuthSecrets, origin: string, intent: PendingLogin["intent"], invite: string | null) {
  const cfg = CONFIG[p];
  const pending: PendingLogin = {
    provider: p, state: randomToken(), nonce: randomToken(), verifier: cfg.pkce ? randomToken(48) : null, intent, invite, created: Date.now(),
  };
  const q = new URLSearchParams({
    client_id: clientId(p, env), redirect_uri: redirectUri(p, origin), response_type: "code", scope: cfg.scope,
    state: pending.state, nonce: pending.nonce,
  });
  if (cfg.formPost) q.set("response_mode", "form_post");
  if (pending.verifier) {
    q.set("code_challenge", await sha256B64url(pending.verifier));
    q.set("code_challenge_method", "S256");
  }
  if (p === "google") q.set("prompt", "select_account");
  return { url: `${cfg.authorize}?${q}`, pending };
}

// ---------------------------------------------------------------- JWT
const dec = new TextDecoder();
function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
}
const b64urlText = (s: string) => dec.decode(b64urlBytes(s));
const toB64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export interface IdClaims {
  iss: string;
  aud: string | string[];
  sub: string;
  exp: number;
  iat: number;
  nonce?: string;
  email?: string;
  name?: string;
  /** 카카오 */
  nickname?: string;
}

type Jwk = JsonWebKey & { kid?: string; alg?: string };
const jwksCache = new Map<string, { keys: Jwk[]; at: number }>();

async function jwks(url: string, refresh: boolean): Promise<Jwk[]> {
  const hit = jwksCache.get(url);
  if (hit && !refresh && Date.now() - hit.at < 3_600_000) return hit.keys;
  const res = await fetch(url);
  if (!res.ok) throw new AuthError("jwks_unavailable");
  const keys = ((await res.json()) as { keys: Jwk[] }).keys;
  jwksCache.set(url, { keys, at: Date.now() });
  return keys;
}

export class AuthError extends Error {}

/** ID 토큰 서명(RS256)과 주장(iss·aud·exp·iat·nonce)을 확인한다 */
export async function verifyIdToken(p: Provider, token: string, env: AuthSecrets, nonce: string, now = Date.now()): Promise<IdClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError("bad_token");
  const [h, b, sig] = parts as [string, string, string];
  const header = JSON.parse(b64urlText(h)) as { alg?: string; kid?: string };
  if (header.alg !== "RS256" || !header.kid) throw new AuthError("bad_token");

  const cfg = CONFIG[p];
  let jwk = (await jwks(cfg.jwks, false)).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await jwks(cfg.jwks, true)).find((k) => k.kid === header.kid); // 키 교체 직후
  if (!jwk) throw new AuthError("unknown_key");
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(sig), new TextEncoder().encode(`${h}.${b}`));
  if (!ok) throw new AuthError("bad_signature");

  const c = JSON.parse(b64urlText(b)) as IdClaims;
  const sec = Math.floor(now / 1000);
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!cfg.issuers.includes(c.iss)) throw new AuthError("bad_issuer");
  if (!aud.includes(clientId(p, env))) throw new AuthError("bad_audience");
  if (typeof c.exp !== "number" || c.exp < sec - 60) throw new AuthError("expired");
  if (typeof c.iat !== "number" || c.iat > sec + 300) throw new AuthError("bad_iat");
  if (!c.nonce || c.nonce !== nonce) throw new AuthError("bad_nonce");
  if (typeof c.sub !== "string" || !c.sub) throw new AuthError("bad_token");
  return c;
}

/** Apple 토큰 요청용 client_secret: 팀 키(.p8, ES256)로 서명한 5분짜리 JWT */
async function appleClientSecret(env: AuthSecrets): Promise<string> {
  const pem = (env.APPLE_PRIVATE_KEY ?? "").replace(/\\n/g, "\n");
  const der = b64urlBytes(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "").replace(/\+/g, "-").replace(/\//g, "_"));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: object) => toB64url(new TextEncoder().encode(JSON.stringify(o)));
  const input = `${enc({ alg: "ES256", kid: env.APPLE_KEY_ID })}.${enc({ iss: env.APPLE_TEAM_ID, iat: now, exp: now + 300, aud: "https://appleid.apple.com", sub: env.APPLE_CLIENT_ID })}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(input)));
  return `${input}.${toB64url(sig)}`;
}

/** 인가 코드 → ID 토큰(검증까지) */
export async function exchangeCode(p: Provider, code: string, pending: PendingLogin, env: AuthSecrets, origin: string): Promise<IdClaims> {
  const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri(p, origin), client_id: clientId(p, env) });
  if (p === "google") form.set("client_secret", env.GOOGLE_CLIENT_SECRET ?? "");
  else if (p === "apple") form.set("client_secret", await appleClientSecret(env));
  else if (env.KAKAO_CLIENT_SECRET) form.set("client_secret", env.KAKAO_CLIENT_SECRET);
  if (pending.verifier) form.set("code_verifier", pending.verifier);
  const res = await fetch(CONFIG[p].token, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: form });
  if (!res.ok) throw new AuthError("token_exchange_failed");
  const body = (await res.json()) as { id_token?: string };
  if (!body.id_token) throw new AuthError("no_id_token");
  return verifyIdToken(p, body.id_token, env, pending.nonce);
}

/** 테스트용: JWKS 캐시 비우기 */
export function clearJwksCache() {
  jwksCache.clear();
}
