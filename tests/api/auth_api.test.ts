// 로그인(Google·카카오·Apple OIDC)·세션·초대·구성원 관리 API 검사.
// 제공자 서버는 흉내 낸다: 테스트가 만든 RSA 키로 ID 토큰에 서명하고, fetch를 가로채 JWKS·토큰 응답을 돌려준다.
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiError, InviteCreated, InvitePreview, MeResponse, MembersResponse } from "../../shared/api";
import app from "../../worker/index";
import { clearJwksCache } from "../../worker/oidc";
import { sha256Hex } from "../../worker/session";
import { DAY, ago, ins, scalar, stamp } from "../schema/helpers";

const L = "a-ledger", P = "a-personal";
const ADMIN = "a-admin";
const ORIGIN = "http://localhost";
const SECRETS = {
  GOOGLE_CLIENT_ID: "google-client", GOOGLE_CLIENT_SECRET: "google-secret",
  KAKAO_CLIENT_ID: "kakao-rest-key", KAKAO_CLIENT_SECRET: "kakao-secret",
  APPLE_CLIENT_ID: "com.example.web", APPLE_TEAM_ID: "TEAM123456", APPLE_KEY_ID: "KEY1234567", APPLE_PRIVATE_KEY: "",
};

// ---------------------------------------------------------------- 가짜 제공자
let rsa: CryptoKeyPair;
let ecPublic: CryptoKey;
const KID = "test-kid";
const rsaPair = async () => (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (ch) => ch.charCodeAt(0));
const encJson = (o: object) => b64url(new TextEncoder().encode(JSON.stringify(o)));

async function idToken(claims: Record<string, unknown>, key = rsa.privateKey, kid = KID) {
  const input = `${encJson({ alg: "RS256", kid, typ: "JWT" })}.${encJson(claims)}`;
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(input)));
  return `${input}.${b64url(sig)}`;
}

/** 다음 토큰 요청에 돌려줄 ID 토큰의 주장(nonce는 로그인 시작 때 받은 값으로 채운다) */
let nextClaims: (nonce: string) => Record<string, unknown> = () => ({});
let lastNonce = "";
const tokenRequests: URLSearchParams[] = [];

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.endsWith("/oauth2/v3/certs") || url.endsWith("/auth/keys") || url === "https://kauth.kakao.com/.well-known/jwks.json") {
    const jwk = await crypto.subtle.exportKey("jwk", rsa.publicKey);
    return Response.json({ keys: [{ ...jwk, kid: KID, alg: "RS256", use: "sig" }] });
  }
  if (url === "https://oauth2.googleapis.com/token" || url === "https://appleid.apple.com/auth/token" || url === "https://kauth.kakao.com/oauth/token") {
    const form = new URLSearchParams(String(init?.body));
    tokenRequests.push(form);
    return Response.json({ id_token: await idToken(nextClaims(lastNonce)) });
  }
  return new Response("unexpected fetch", { status: 599 });
}

const googleClaims = (sub: string, extra: Record<string, unknown> = {}) => (nonce: string) => {
  const now = Math.floor(Date.now() / 1000);
  return { iss: "https://accounts.google.com", aud: SECRETS.GOOGLE_CLIENT_ID, sub, iat: now, exp: now + 600, nonce, email: `${sub}@example.com`, name: `구글 ${sub}`, ...extra };
};
const kakaoClaims = (sub: string, nickname = `카카오 ${sub}`) => (nonce: string) => {
  const now = Math.floor(Date.now() / 1000);
  return { iss: "https://kauth.kakao.com", aud: SECRETS.KAKAO_CLIENT_ID, sub, iat: now, exp: now + 600, auth_time: now, nonce, nickname };
};
const appleClaims = (sub: string) => (nonce: string) => {
  const now = Math.floor(Date.now() / 1000);
  return { iss: "https://appleid.apple.com", aud: SECRETS.APPLE_CLIENT_ID, sub, iat: now, exp: now + 600, nonce, email: `${sub}@privaterelay.appleid.com` };
};

// ---------------------------------------------------------------- 요청 도우미
const testEnv = (extra: Record<string, unknown> = {}) => ({ ...env, ...SECRETS, ...extra }) as unknown as Env;

interface Res<T> { status: number; body: T; location: string | null; cookies: Record<string, string> }

async function send<T = unknown>(method: string, path: string, o: { body?: unknown; cookie?: string; devUser?: string; headers?: Record<string, string>; raw?: BodyInit } = {}): Promise<Res<T>> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.cookie) headers.Cookie = o.cookie;
  let body: BodyInit | undefined = o.raw;
  if (o.body !== undefined) {
    body = JSON.stringify(o.body);
    headers["Content-Type"] = "application/json";
  }
  const res = await app.fetch(new Request(`${ORIGIN}/api${path}`, { method, headers, body, redirect: "manual" }), testEnv(o.devUser ? { DEV_AUTH_USER_ID: o.devUser } : {}));
  const cookies: Record<string, string> = {};
  for (const sc of res.headers.getSetCookie()) {
    const [pair] = sc.split(";");
    const i = pair!.indexOf("=");
    cookies[pair!.slice(0, i)] = pair!.slice(i + 1);
  }
  const text = await res.text();
  let parsed: unknown = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed as T, location: res.headers.get("Location"), cookies };
}

/** 로그인 시작 → (제공자) → 콜백까지 한 번에. 돌아온 주소와 세션 쿠키를 준다 */
async function login(provider: "google" | "kakao" | "apple", claims: (nonce: string) => Record<string, unknown>, o: { invite?: string; intent?: "link"; cookie?: string; user?: string; tamperState?: boolean } = {}) {
  const q = new URLSearchParams();
  if (o.invite) q.set("invite", o.invite);
  if (o.intent) q.set("intent", o.intent);
  const start = await send("GET", `/auth/login/${provider}?${q}`, { cookie: o.cookie });
  expect(start.status).toBe(302);
  const to = new URL(start.location!);
  if (to.origin === ORIGIN) return { location: start.location!, session: undefined as string | undefined, to };
  lastNonce = to.searchParams.get("nonce")!;
  nextClaims = claims;
  const state = o.tamperState ? "forged" : to.searchParams.get("state")!;
  const cookie = [`__Host-oauth=${start.cookies["__Host-oauth"]}`, o.cookie].filter(Boolean).join("; ");
  const cb = provider !== "apple"
    ? await send("GET", `/auth/callback/${provider}?code=c0de&state=${state}`, { cookie })
    : await send("POST", "/auth/callback/apple", {
      cookie, headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://appleid.apple.com" },
      raw: new URLSearchParams({ code: "c0de", state, ...(o.user ? { user: o.user } : {}) }).toString(),
    });
  expect(cb.status).toBe(302);
  expect(cb.cookies["__Host-oauth"]).toBe(""); // 1회용 쿠키는 지운다
  const s = cb.cookies["__Host-session"];
  return { location: cb.location!, session: s ? `__Host-session=${s}` : undefined, to };
}

async function invite(ledger = L) {
  const r = await send<InviteCreated & ApiError>("POST", `/ledgers/${ledger}/invitations`, { body: { invitedEmail: "가족" }, devUser: ADMIN });
  return { ...r, token: r.status === 201 ? new URL(r.body.url).searchParams.get("invite")! : "" };
}
const me = (cookie: string) => send<MeResponse>("GET", "/me", { cookie });
const userCount = async () => Number(await scalar("SELECT count(*) FROM users"));

beforeAll(async () => {
  rsa = await rsaPair();
  const ec = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  ecPublic = ec.publicKey;
  const pkcs8 = new Uint8Array((await crypto.subtle.exportKey("pkcs8", ec.privateKey)) as ArrayBuffer);
  SECRETS.APPLE_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8)).replace(/(.{64})/g, "$1\n")}\n-----END PRIVATE KEY-----`;
  vi.stubGlobal("fetch", fakeFetch);

  await ins("users", { id: ADMIN, display_name: "관리자" });
  await ins("ledgers", { id: L, name: "우리 가족", kind: "SHARED", created_by: ADMIN });
  await ins("ledgers", { id: P, name: "개인", kind: "PERSONAL", created_by: ADMIN });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => clearJwksCache());

describe("로그인 수단 설정", () => {
  it("설정된 제공자만 켜진다", async () => {
    expect((await send("GET", "/auth/providers")).body).toEqual({ google: true, kakao: true, apple: true });
    const r = await app.fetch(new Request(`${ORIGIN}/api/auth/providers`), env as Env);
    expect(await r.json()).toEqual({ google: false, kakao: false, apple: false });
  });
  it("Google 인가 주소: state·nonce·PKCE(S256), 콜백 주소", async () => {
    const r = await send("GET", "/auth/login/google");
    const to = new URL(r.location!);
    expect(to.origin + to.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(to.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/google`);
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(to.searchParams.get("state")?.length).toBeGreaterThan(20);
    const pending = JSON.parse(decodeURIComponent(r.cookies["__Host-oauth"]!));
    expect(pending).toMatchObject({ provider: "google", intent: "login", state: to.searchParams.get("state"), nonce: to.searchParams.get("nonce") });
  });
});

describe("초대 → 로그인 → 승인", () => {
  let token = "", session = "";
  it("관리자가 초대 링크를 만들고, 미리보기는 로그인 없이 보인다", async () => {
    const r = await invite();
    expect(r.status).toBe(201);
    expect(r.body.url).toMatch(/^http:\/\/localhost\/\?invite=/);
    token = r.token;
    expect(await scalar("SELECT token_hash FROM invitations WHERE id=?", r.body.id)).toBe(await sha256Hex(token)); // 원문은 저장하지 않는다
    const p = await send<InvitePreview>("GET", `/invitations/${token}`);
    expect(p.body).toMatchObject({ ledgerName: "우리 가족", invitedBy: "관리자", status: "valid" });
    expect((await send("GET", "/invitations/nope")).status).toBe(404);
  });
  it("초대 없이 처음 보는 계정은 만들지 않는다", async () => {
    const n = await userCount();
    const r = await login("google", googleClaims("stranger"));
    expect(r.location).toBe("/?auth_error=no_account");
    expect(r.session).toBeUndefined();
    expect(await userCount()).toBe(n);
  });
  it("초대로 처음 로그인하면 사용자·로그인 수단이 생기고 승인 대기가 된다", async () => {
    const r = await login("google", googleClaims("g-kim"), { invite: token });
    expect(r.location).toBe("/?joined=1");
    session = r.session!;
    const m = await me(session);
    expect(m.status).toBe(200);
    expect(m.body).toMatchObject({ devAuth: false, ledgers: [], pending: [{ ledgerId: L, name: "우리 가족" }], identities: [{ provider: "google" }] });
    expect(m.body.user.displayName).toBe("구글 g-kim");
    // 승인 전에는 장부를 볼 수 없다
    expect((await send("GET", `/ledgers/${L}/accounts`, { cookie: session })).status).toBe(404);
    expect((await send<InvitePreview>("GET", `/invitations/${token}`)).body.status).toBe("used");
  });
  it("같은 초대를 다른 계정이 다시 쓰면 거절하고 사용자를 만들지 않는다", async () => {
    const n = await userCount();
    const r = await login("google", googleClaims("g-lee"), { invite: token });
    expect(r.location).toBe("/?auth_error=invite_used");
    expect(r.session).toBeUndefined();
    expect(await userCount()).toBe(n);
  });
  it("관리자가 승인하면 장부가 열린다", async () => {
    const list = await send<MembersResponse>("GET", `/ledgers/${L}/members`, { devUser: ADMIN });
    const pending = list.body.members.find((x) => x.status === "PENDING")!;
    expect(pending).toMatchObject({ name: "구글 g-kim", email: "g-kim@example.com", providers: ["GOOGLE"], isMe: false });
    expect(list.body.invitations[0]).toMatchObject({ status: "used", consumedBy: "구글 g-kim", invitedEmail: "가족" });
    const r = await send("POST", `/ledgers/${L}/members/${pending.id}`, { body: { action: "approve" }, devUser: ADMIN });
    expect(r.status).toBe(200);
    expect((await me(session)).body.ledgers).toMatchObject([{ id: L, role: "MEMBER" }]);
    expect(await scalar("SELECT count(*) FROM audit_logs WHERE action='MEMBER_APPROVE' AND entity_id=?", pending.id)).toBe(1);
  });
  it("일반 구성원은 활성 구성원만 보고, 이메일·초대 목록은 못 본다", async () => {
    const r = await send<MembersResponse>("GET", `/ledgers/${L}/members`, { cookie: session });
    expect(r.body.invitations).toEqual([]);
    expect(r.body.members.every((m) => m.status === "ACTIVE" && m.email === null)).toBe(true);
    expect((await send("POST", `/ledgers/${L}/invitations`, { body: {}, cookie: session })).status).toBe(403);
  });
  it("이미 연결된 계정으로 다시 로그인하면 기존 사용자 세션", async () => {
    const r = await login("google", googleClaims("g-kim"));
    expect(r.location).toBe("/?auth_ok=login");
    expect((await me(r.session!)).body.user.displayName).toBe("구글 g-kim");
  });
  it("이미 구성원인 사람이 새 초대를 쓰면 알려 주고 초대는 남겨 둔다", async () => {
    const inv = await invite();
    const r = await login("google", googleClaims("g-kim"), { invite: inv.token });
    expect(r.location).toBe("/?auth_error=already_member");
    expect((await send<InvitePreview>("GET", `/invitations/${inv.token}`)).body.status).toBe("valid");
  });
});

describe("로그인한 사용자가 초대 링크를 열 때", () => {
  it("지금 계정으로 참여 요청하고, 두 번째는 409", async () => {
    await ins("users", { id: "a-solo", display_name: "혼자" });
    const { id, token } = { id: crypto.randomUUID(), token: crypto.randomUUID() };
    await ins("auth_sessions", { id, user_id: "a-solo", token_hash: await sha256Hex(token), expires_at: stamp(new Date(Date.now() + DAY)) });
    const cookie = `__Host-session=${token}`;
    const inv = await invite();
    expect((await send("POST", `/invitations/${inv.token}/accept`, { body: {}, cookie })).status).toBe(204);
    expect((await me(cookie)).body.pending).toEqual([{ ledgerId: L, name: "우리 가족" }]);
    const again = await send<ApiError & { code: string }>("POST", `/invitations/${inv.token}/accept`, { body: {}, cookie });
    expect([again.status, again.body.code]).toEqual([409, "invite_used"]);
    expect((await send("POST", `/invitations/${inv.token}/accept`, { body: {} })).status).toBe(401);
  });
});

describe("검증 실패", () => {
  it("state가 다르면 거절", async () => {
    expect((await login("google", googleClaims("x1"), { tamperState: true })).location).toBe("/?auth_error=state");
  });
  it("nonce·audience·만료·서명이 틀리면 거절", async () => {
    const cases: ((n: string) => Record<string, unknown>)[] = [
      (n) => ({ ...googleClaims("x2")(n), nonce: "other" }),
      (n) => ({ ...googleClaims("x2")(n), aud: "someone-else" }),
      (n) => ({ ...googleClaims("x2")(n), exp: Math.floor(Date.now() / 1000) - 3600 }),
      (n) => ({ ...googleClaims("x2")(n), iss: "https://evil.example" }),
    ];
    for (const c of cases) expect((await login("google", c)).location).toBe("/?auth_error=verify");
    const other = await rsaPair();
    const realSign = idToken;
    const forged = vi.fn(async (_i: RequestInfo | URL, init?: RequestInit) => {
      tokenRequests.push(new URLSearchParams(String(init?.body)));
      return Response.json({ id_token: await realSign(googleClaims("x3")(lastNonce), other.privateKey) });
    });
    vi.stubGlobal("fetch", (i: RequestInfo | URL, init?: RequestInit) => (String(i).includes("/token") ? forged(i, init) : fakeFetch(i, init)));
    try {
      expect((await login("google", googleClaims("x3"))).location).toBe("/?auth_error=verify");
    } finally {
      vi.stubGlobal("fetch", fakeFetch);
    }
  });
  it("제공자에서 취소하면 cancelled", async () => {
    const start = await send("GET", "/auth/login/google");
    const state = new URL(start.location!).searchParams.get("state");
    const r = await send("GET", `/auth/callback/google?error=access_denied&state=${state}`, { cookie: `__Host-oauth=${start.cookies["__Host-oauth"]}` });
    expect(r.location).toBe("/?auth_error=cancelled");
  });
  it("교차 출처 쓰기는 여전히 막고, Apple 콜백만 예외", async () => {
    const r = await send("POST", "/auth/logout", { body: {}, headers: { Origin: "https://evil.example" } });
    expect(r.status).toBe(403);
  });
});

describe("카카오", () => {
  it("인가 주소: openid 범위, nonce, PKCE, GET 콜백", async () => {
    const r = await send("GET", "/auth/login/kakao");
    const to = new URL(r.location!);
    expect(to.origin + to.pathname).toBe("https://kauth.kakao.com/oauth/authorize");
    expect(to.searchParams.get("client_id")).toBe(SECRETS.KAKAO_CLIENT_ID);
    expect(to.searchParams.get("scope")).toBe("openid profile_nickname");
    expect(to.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/kakao`);
    expect(to.searchParams.get("nonce")).toBeTruthy();
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(to.searchParams.has("response_mode")).toBe(false);
  });
  it("초대로 처음 로그인: 별명이 이름, 이메일 없음, client_secret·code_verifier 전달", async () => {
    const inv = await invite();
    tokenRequests.length = 0;
    const r = await login("kakao", kakaoClaims("k-100", "엄마"), { invite: inv.token });
    expect(r.location).toBe("/?joined=1");
    const m = await me(r.session!);
    expect(m.body).toMatchObject({ user: { displayName: "엄마", email: null }, identities: [{ provider: "kakao" }] });
    const form = tokenRequests.at(-1)!;
    expect([form.get("client_id"), form.get("client_secret"), !!form.get("code_verifier")]).toEqual([SECRETS.KAKAO_CLIENT_ID, "kakao-secret", true]);
    expect(await scalar("SELECT provider FROM auth_identities WHERE provider_subject='k-100'")).toBe("KAKAO");
  });
  it("Client Secret을 끄면 보내지 않는다", async () => {
    tokenRequests.length = 0;
    const start = await app.fetch(new Request(`${ORIGIN}/api/auth/login/kakao`, { redirect: "manual" }), testEnv({ KAKAO_CLIENT_SECRET: undefined }));
    const to = new URL(start.headers.get("Location")!);
    lastNonce = to.searchParams.get("nonce")!;
    nextClaims = kakaoClaims("k-100");
    const oauth = start.headers.getSetCookie()[0]!.split(";")[0]!;
    const cb = await app.fetch(new Request(`${ORIGIN}/api/auth/callback/kakao?code=x&state=${to.searchParams.get("state")}`, { headers: { Cookie: oauth }, redirect: "manual" }),
      testEnv({ KAKAO_CLIENT_SECRET: undefined }));
    expect(cb.headers.get("Location")).toBe("/?auth_ok=login");
    expect(tokenRequests.at(-1)!.has("client_secret")).toBe(false);
  });
  it("다른 앱 키(aud)나 발급자의 토큰은 거절", async () => {
    expect((await login("kakao", (n) => ({ ...kakaoClaims("k-200")(n), aud: "other-app" }))).location).toBe("/?auth_error=verify");
    expect((await login("kakao", (n) => ({ ...kakaoClaims("k-200")(n), iss: "https://accounts.google.com" }))).location).toBe("/?auth_error=verify");
  });
  it("스키마: KAKAO는 허용, 모르는 제공자는 거절", async () => {
    await expect(ins("auth_identities", { id: "n1", user_id: ADMIN, provider: "NAVER", provider_subject: "n1" })).rejects.toThrow(/CHECK constraint failed/);
  });
});

describe("Apple", () => {
  it("form_post 콜백, client_secret(ES256) 서명, 처음 동의 때 받은 이름", async () => {
    const inv = await invite();
    tokenRequests.length = 0;
    const r = await login("apple", appleClaims("a-park"), { invite: inv.token, user: JSON.stringify({ name: { firstName: "지민", lastName: "박" } }) });
    expect(r.to.searchParams.get("response_mode")).toBe("form_post");
    expect(r.location).toBe("/?joined=1");
    expect((await me(r.session!)).body.user.displayName).toBe("박지민");
    // client_secret은 팀 키로 서명한 JWT
    const secret = tokenRequests.at(-1)!.get("client_secret")!;
    const [h, b, s] = secret.split(".") as [string, string, string];
    expect(JSON.parse(new TextDecoder().decode(b64urlBytes(h)))).toEqual({ alg: "ES256", kid: SECRETS.APPLE_KEY_ID });
    expect(JSON.parse(new TextDecoder().decode(b64urlBytes(b)))).toMatchObject({ iss: SECRETS.APPLE_TEAM_ID, sub: SECRETS.APPLE_CLIENT_ID, aud: "https://appleid.apple.com" });
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, ecPublic, b64urlBytes(s), new TextEncoder().encode(`${h}.${b}`))).toBe(true);
  });
});

describe("로그인 수단 연결·해제", () => {
  let session = "";
  beforeAll(async () => {
    const inv = await invite();
    session = (await login("google", googleClaims("g-choi"), { invite: inv.token })).session!;
  });
  it("로그인하지 않았으면 연결할 수 없다", async () => {
    expect((await send("GET", "/auth/login/apple?intent=link")).location).toBe("/?auth_error=link_needs_login");
  });
  it("다른 사용자의 계정은 연결할 수 없다(이메일이 같아도 자동 병합 없음)", async () => {
    const r = await login("apple", appleClaims("a-park"), { intent: "link", cookie: session });
    expect(r.location).toBe("/?auth_error=identity_in_use#settings");
  });
  it("Apple을 연결하면 두 수단으로 같은 사용자에 로그인된다", async () => {
    const r = await login("apple", appleClaims("a-choi"), { intent: "link", cookie: session });
    expect(r.location).toBe("/?auth_ok=linked#settings");
    expect((await me(session)).body.identities.map((i) => i.provider)).toEqual(["apple", "google"]);
    const again = await login("apple", appleClaims("a-choi"));
    expect((await me(again.session!)).body.user.displayName).toBe("구글 g-choi");
  });
  it("같은 제공자를 두 개 연결할 수 없다", async () => {
    const r = await login("google", googleClaims("g-choi-2"), { intent: "link", cookie: session });
    expect(r.location).toBe("/?auth_error=provider_already_linked#settings");
  });
  it("해제는 하나를 남길 때까지만", async () => {
    expect((await send("DELETE", "/auth/identities/apple", { cookie: session })).status).toBe(204);
    const last = await send<ApiError>("DELETE", "/auth/identities/google", { cookie: session });
    expect(last.status).toBe(409);
    expect((await me(session)).body.identities).toHaveLength(1);
  });
  it("개발용 접속에서 연결하면 실제 세션도 만든다", async () => {
    const start = await send("GET", "/auth/login/apple?intent=link", { devUser: ADMIN });
    const to = new URL(start.location!);
    lastNonce = to.searchParams.get("nonce")!;
    nextClaims = appleClaims("a-admin");
    const cb = await send("POST", "/auth/callback/apple", {
      devUser: ADMIN, cookie: `__Host-oauth=${start.cookies["__Host-oauth"]}`,
      headers: { "Content-Type": "application/x-www-form-urlencoded" }, raw: `code=x&state=${to.searchParams.get("state")}`,
    });
    expect(cb.location).toBe("/?auth_ok=linked#settings");
    const m = await me(`__Host-session=${cb.cookies["__Host-session"]}`);
    expect(m.body).toMatchObject({ devAuth: false, user: { id: ADMIN } });
  });
});

describe("세션", () => {
  const mint = async (user: string, createdAgoMs = 0, expiresInMs = 15 * 60_000) => {
    const token = crypto.randomUUID() + crypto.randomUUID();
    const id = crypto.randomUUID();
    await ins("auth_sessions", { id, user_id: user, token_hash: await sha256Hex(token), expires_at: stamp(new Date(Date.now() + expiresInMs)), created_at: stamp(ago(createdAgoMs)) });
    return { id, token };
  };
  it("1회용 연결 링크(claim)는 정식 세션으로 바뀌고 다시 쓸 수 없다", async () => {
    const { id, token } = await mint(ADMIN);
    const r = await send("GET", `/auth/claim?token=${token}`);
    expect(r.location).toBe("/?auth_ok=claimed#settings");
    expect(r.cookies["__Host-session"]).toBeTruthy();
    expect(await scalar("SELECT revoked_at IS NOT NULL FROM auth_sessions WHERE id=?", id)).toBe(1);
    expect((await send("GET", `/auth/claim?token=${token}`)).location).toBe("/?auth_error=claim_invalid");
    expect((await me(`__Host-session=${r.cookies["__Host-session"]}`)).body.user.id).toBe(ADMIN);
  });
  it("만료된 세션·없는 토큰은 401", async () => {
    const { token } = await mint(ADMIN, 0, -1000);
    expect((await me(`__Host-session=${token}`)).status).toBe(401);
    expect((await me("__Host-session=nothing")).status).toBe(401);
  });
  it("7일이 지난 세션은 새 토큰으로 회전하고 이전 것은 폐기", async () => {
    const { id, token } = await mint(ADMIN, 8 * DAY, 20 * DAY);
    const r = await me(`__Host-session=${token}`);
    expect(r.status).toBe(200);
    expect(r.cookies["__Host-session"]).toBeTruthy();
    expect(r.cookies["__Host-session"]).not.toBe(token);
    expect(await scalar("SELECT revoked_at IS NOT NULL FROM auth_sessions WHERE id=?", id)).toBe(1);
  });
  it("로그아웃하면 세션을 폐기하고 쿠키를 지운다", async () => {
    const { token } = await mint(ADMIN, 0, DAY);
    const r = await send("POST", "/auth/logout", { body: {}, cookie: `__Host-session=${token}` });
    expect(r.status).toBe(204);
    expect(r.cookies["__Host-session"]).toBe("");
    expect((await me(`__Host-session=${token}`)).status).toBe(401);
  });
  it("세션 쿠키 속성: __Host-, HttpOnly, Secure, SameSite=Lax", async () => {
    const { token } = await mint(ADMIN);
    const res = await app.fetch(new Request(`${ORIGIN}/api/auth/claim?token=${token}`, { redirect: "manual" }), testEnv());
    const sc = res.headers.getSetCookie().find((c) => c.startsWith("__Host-session="))!;
    expect(sc).toMatch(/; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
  });
  it("개발용 사용자는 localhost에서만 인정", async () => {
    const r = await app.fetch(new Request("https://budget.example.com/api/me"), testEnv({ DEV_AUTH_USER_ID: ADMIN }));
    expect(r.status).toBe(401);
  });
});

describe("구성원·초대 관리", () => {
  it("마지막 관리자는 일반 구성원으로 바꿀 수 없다", async () => {
    const list = await send<MembersResponse>("GET", `/ledgers/${L}/members`, { devUser: ADMIN });
    const self = list.body.members.find((m) => m.isMe)!;
    const r = await send<ApiError>("POST", `/ledgers/${L}/members/${self.id}`, { body: { action: "make_member" }, devUser: ADMIN });
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/마지막 관리자/);
  });
  it("관리자를 한 명 더 두면 역할을 넘길 수 있고, 내보낸 구성원은 장부를 못 본다", async () => {
    const list = await send<MembersResponse>("GET", `/ledgers/${L}/members`, { devUser: ADMIN });
    const kim = list.body.members.find((m) => m.name === "구글 g-kim")!;
    expect((await send("POST", `/ledgers/${L}/members/${kim.id}`, { body: { action: "make_admin" }, devUser: ADMIN })).body).toEqual({ status: "ACTIVE", role: "ADMIN" });
    expect((await send("POST", `/ledgers/${L}/members/${kim.id}`, { body: { action: "make_member" }, devUser: ADMIN })).status).toBe(200);
    expect((await send("POST", `/ledgers/${L}/members/${kim.id}`, { body: { action: "remove" }, devUser: ADMIN })).status).toBe(200);
    expect((await send("POST", `/ledgers/${L}/members/${kim.id}`, { body: { action: "approve" }, devUser: ADMIN })).status).toBe(409);
    const s = await login("google", googleClaims("g-kim"));
    expect((await send("GET", `/ledgers/${L}/accounts`, { cookie: s.session })).status).toBe(404);
  });
  it("승인 대기 구성원은 거절할 수 있다", async () => {
    const inv = await invite();
    await login("google", googleClaims("g-jung"), { invite: inv.token });
    const list = await send<MembersResponse>("GET", `/ledgers/${L}/members`, { devUser: ADMIN });
    const jung = list.body.members.find((m) => m.name === "구글 g-jung")!;
    expect(jung.status).toBe("PENDING");
    expect((await send("POST", `/ledgers/${L}/members/${jung.id}`, { body: { action: "reject" }, devUser: ADMIN })).body).toMatchObject({ status: "REJECTED" });
  });
  it("알 수 없는 작업은 400", async () => {
    const list = await send<MembersResponse>("GET", `/ledgers/${L}/members`, { devUser: ADMIN });
    for (const action of ["toString", "delete", 1])
      expect((await send("POST", `/ledgers/${L}/members/${list.body.members[0]!.id}`, { body: { action }, devUser: ADMIN })).status).toBe(400);
  });
  it("초대 폐기: 미리보기·로그인 모두 막히고, 두 번 폐기는 409", async () => {
    const inv = await invite();
    expect((await send("POST", `/ledgers/${L}/invitations/${inv.body.id}/revoke`, { body: {}, devUser: ADMIN })).status).toBe(204);
    expect((await send<InvitePreview>("GET", `/invitations/${inv.token}`)).body.status).toBe("revoked");
    expect((await login("google", googleClaims("g-yoon"), { invite: inv.token })).location).toBe("/?auth_error=invite_revoked");
    expect((await send("POST", `/ledgers/${L}/invitations/${inv.body.id}/revoke`, { body: {}, devUser: ADMIN })).status).toBe(409);
  });
  it("개인 장부에는 초대할 수 없다", async () => {
    const r = await invite(P);
    expect(r.status).toBe(422);
  });
});
