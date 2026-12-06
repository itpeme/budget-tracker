// 로그인: Google·카카오·Apple OIDC, 로그아웃, 1회용 연결 링크(관리 도구로 발급), 로그인 수단 연결·해제, 초대 미리보기.
// 원칙(설계서 §8): 이메일이 같아도 자동 병합하지 않는다. 새 사용자는 초대 링크로만 만든다.
// 다른 로그인 수단은 이미 로그인한 상태에서 '연결'로만 붙인다.
import { type Context, Hono } from "hono";
import type { ApiError, AuthProvidersResponse, InvitePreview } from "../shared/api";
import { type AppEnv, currentUser, requireUser } from "./auth";
import { type AuthSecrets, AuthError, PROVIDERS, PROVIDER_CODE, type PendingLogin, type Provider, beginLogin, configured, exchangeCode } from "./oidc";
import { SESSION_COOKIE, clearCookie, findSession, readCookie, revokeSession, setCookie, sha256Hex, startSession } from "./session";

export const authRoutes = new Hono<AppEnv>();

const OAUTH_COOKIE = "__Host-oauth";
const OAUTH_MAX_AGE = 600;
const secrets = (c: Context<AppEnv>) => c.env as unknown as AuthSecrets;
const isProvider = (p: string | undefined): p is Provider => PROVIDERS.includes(p as Provider);
const origin = (c: Context<AppEnv>) => new URL(c.req.url).origin;

/** 로그인 결과를 쿼리로 붙여 앱으로 돌려보낸다(화면이 한국어 문장으로 바꿔 보여 준다) */
const back = (c: Context<AppEnv>, query: string, hash = "") => c.redirect(`/?${query}${hash}`, 302);

authRoutes.get("/providers", (c) => c.json<AuthProvidersResponse>(configured(secrets(c))));

/** 로그인 시작: state·nonce·PKCE 값을 짧게 사는 쿠키에 두고 제공자로 보낸다 */
authRoutes.get("/login/:provider", async (c) => {
  const p = c.req.param("provider");
  if (!isProvider(p) || !configured(secrets(c))[p]) return back(c, "auth_error=not_configured");
  const intent = c.req.query("intent") === "link" ? "link" : "login";
  if (intent === "link" && !(await currentUser(c))) return back(c, "auth_error=link_needs_login");
  const invite = c.req.query("invite") || null;
  const { url, pending } = await beginLogin(p, secrets(c), origin(c), intent, invite);
  // Apple은 다른 사이트에서 POST로 돌아오므로 SameSite=None이어야 쿠키가 실린다(state와 대조해 위조를 막는다)
  setCookie(c, OAUTH_COOKIE, JSON.stringify(pending), { maxAge: OAUTH_MAX_AGE, sameSite: "None" });
  return c.redirect(url, 302);
});

// Google·카카오는 GET으로 돌아온다
const getCallback = (p: Provider) => (c: Context<AppEnv>) => finish(c, p, { code: c.req.query("code"), state: c.req.query("state"), error: c.req.query("error") });
authRoutes.get("/callback/google", getCallback("google"));
authRoutes.get("/callback/kakao", getCallback("kakao"));

authRoutes.post("/callback/apple", async (c) => {
  const f = await c.req.parseBody();
  const s = (k: string) => (typeof f[k] === "string" ? (f[k] as string) : undefined);
  return finish(c, "apple", { code: s("code"), state: s("state"), error: s("error"), user: s("user") });
});

interface CallbackParams {
  code?: string;
  state?: string;
  error?: string;
  /** Apple: 처음 동의할 때만 오는 이름·이메일 JSON */
  user?: string;
}

function displayName(claims: { name?: string; nickname?: string; email?: string }, appleUser?: string): string {
  if (appleUser) {
    try {
      const n = (JSON.parse(appleUser) as { name?: { firstName?: string; lastName?: string } }).name;
      const full = `${n?.lastName ?? ""}${n?.firstName ?? ""}`.trim();
      if (full) return full.slice(0, 50);
    } catch { /* 무시: 이름 없이 진행 */ }
  }
  if (claims.name?.trim()) return claims.name.trim().slice(0, 50);
  if (claims.nickname?.trim()) return claims.nickname.trim().slice(0, 50);
  if (claims.email) return claims.email.split("@")[0]!.slice(0, 50);
  return "새 구성원";
}

async function finish(c: Context<AppEnv>, p: Provider, q: CallbackParams) {
  const db = c.env.DB;
  const raw = readCookie(c, OAUTH_COOKIE);
  clearCookie(c, OAUTH_COOKIE, "None");
  let pending: PendingLogin | null = null;
  try {
    pending = raw ? (JSON.parse(raw) as PendingLogin) : null;
  } catch { pending = null; }
  if (!pending || pending.provider !== p || !q.state || q.state !== pending.state || Date.now() - pending.created > OAUTH_MAX_AGE * 1000)
    return back(c, "auth_error=state");
  if (q.error || !q.code) return back(c, "auth_error=cancelled");

  let claims;
  try {
    claims = await exchangeCode(p, q.code, pending, secrets(c), origin(c));
  } catch (e) {
    console.error("oidc", p, e instanceof AuthError ? e.message : "unexpected"); // 토큰 원문은 남기지 않는다
    return back(c, "auth_error=verify");
  }
  const provider = PROVIDER_CODE[p];
  const linked = await db.prepare(
    "SELECT i.user_id, u.status FROM auth_identities i JOIN users u ON u.id=i.user_id WHERE i.provider=? AND i.provider_subject=?",
  ).bind(provider, claims.sub).first<{ user_id: string; status: string }>();

  // 로그인 수단 연결: 지금 로그인한 사용자에게 붙인다
  if (pending.intent === "link") {
    const me = await currentUser(c);
    if (!me) return back(c, "auth_error=link_needs_login");
    if (linked) return back(c, linked.user_id === me ? "auth_ok=already_linked" : "auth_error=identity_in_use", "#settings");
    const has = await db.prepare("SELECT 1 FROM auth_identities WHERE user_id=? AND provider=?").bind(me, provider).first();
    if (has) return back(c, "auth_error=provider_already_linked", "#settings");
    await db.prepare("INSERT INTO auth_identities (id, user_id, provider, provider_subject) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), me, provider, claims.sub).run();
    if (!(await currentSession(c))) await startSession(c, me); // 개발용 접속이었다면 실제 세션도 만든다
    return back(c, "auth_ok=linked", "#settings");
  }

  const invite = pending.invite ? await findInvite(db, pending.invite) : null;
  if (linked) {
    if (linked.status !== "ACTIVE") return back(c, "auth_error=disabled");
    await startSession(c, linked.user_id);
    if (invite) {
      const r = await consumeInvite(db, invite, linked.user_id, []);
      return back(c, r ? `auth_error=${r}` : "joined=1");
    }
    return back(c, "auth_ok=login");
  }
  // 처음 보는 로그인: 초대가 있을 때만 사용자를 만든다
  if (!pending.invite) return back(c, "auth_error=no_account");
  if (!invite) return back(c, "auth_error=invite_invalid");
  const userId = crypto.randomUUID();
  const err = await consumeInvite(db, invite, userId, [
    db.prepare("INSERT INTO users (id, display_name, email) VALUES (?, ?, ?)").bind(userId, displayName(claims, q.user), claims.email ?? null),
    db.prepare("INSERT INTO auth_identities (id, user_id, provider, provider_subject) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), userId, provider, claims.sub),
  ]);
  if (err) return back(c, `auth_error=${err}`);
  await startSession(c, userId);
  return back(c, "joined=1");
}

interface InviteRow {
  id: string;
  ledger_id: string;
  ledger_name: string;
  inviter: string;
  expires_at: string;
  consumed_at: string | null;
  revoked_at: string | null;
  expired: number;
}

async function findInvite(db: D1Database, token: string): Promise<InviteRow | null> {
  return db.prepare(
    `SELECT i.id, i.ledger_id, l.name AS ledger_name, u.display_name AS inviter, i.expires_at, i.consumed_at, i.revoked_at,
            julianday(i.expires_at)<=julianday('now') AS expired
     FROM invitations i JOIN ledgers l ON l.id=i.ledger_id JOIN users u ON u.id=i.created_by WHERE i.token_hash=?`,
  ).bind(await sha256Hex(token)).first<InviteRow>();
}

/** 초대 사용: 같은 batch에서 사용자 생성(처음이면)과 초대 소비 → 트리거가 PENDING 구성원을 만든다.
 *  동시에 두 번 쓰면 트리거가 두 번째를 거절해 batch 전체가 취소된다. 실패하면 오류 코드를 돌려준다. */
async function consumeInvite(db: D1Database, inv: InviteRow, userId: string, before: D1PreparedStatement[]): Promise<string | null> {
  if (inv.revoked_at) return "invite_revoked";
  if (inv.consumed_at) return "invite_used";
  if (inv.expired) return "invite_expired";
  if (before.length === 0) {
    const m = await db.prepare("SELECT 1 FROM ledger_members WHERE ledger_id=? AND user_id=?").bind(inv.ledger_id, userId).first();
    if (m) return "already_member";
  }
  try {
    await db.batch([
      ...before,
      db.prepare("UPDATE invitations SET consumed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'), consumed_by=? WHERE id=?").bind(userId, inv.id),
    ]);
    return null;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/already consumed or revoked/.test(msg)) return "invite_used";
    if (/invalid invite consumption/.test(msg)) return "invite_expired";
    throw e;
  }
}

async function currentSession(c: Context<AppEnv>) {
  const token = readCookie(c, SESSION_COOKIE);
  return token ? findSession(c.env.DB, token) : null;
}

authRoutes.post("/logout", async (c) => {
  const s = await currentSession(c);
  if (s) await revokeSession(c.env.DB, s.id);
  clearCookie(c, SESSION_COOKIE);
  return c.body(null, 204);
});

/** 관리 도구(tools/auth/mint_login_link.mjs)가 DB에 넣은 15분짜리 1회용 세션 → 정식 세션으로 바꾼다.
 *  이전한 기존 사용자에게 처음 로그인 수단을 연결할 때 쓴다(배포 환경에는 개발용 접속이 없다). */
authRoutes.get("/claim", async (c) => {
  const token = c.req.query("token") ?? "";
  const s = token ? await findSession(c.env.DB, token) : null;
  if (!s) return back(c, "auth_error=claim_invalid");
  await revokeSession(c.env.DB, s.id);
  await startSession(c, s.user_id);
  return back(c, "auth_ok=claimed", "#settings");
});

/** 로그인 수단 해제(하나는 남겨야 한다) */
authRoutes.delete("/identities/:provider", requireUser, async (c) => {
  const p = c.req.param("provider");
  if (!isProvider(p)) return c.json<ApiError>({ error: "bad_request" }, 400);
  const db = c.env.DB, me = c.get("userId");
  const { results } = await db.prepare("SELECT provider FROM auth_identities WHERE user_id=?").bind(me).all<{ provider: string }>();
  if (!results.some((r) => r.provider === PROVIDER_CODE[p])) return c.json<ApiError>({ error: "not_found" }, 404);
  if (results.length < 2) return c.json<ApiError>({ error: "conflict", message: "마지막 로그인 수단은 해제할 수 없습니다. 다른 수단을 먼저 연결하세요." }, 409);
  await db.prepare("DELETE FROM auth_identities WHERE user_id=? AND provider=?").bind(me, PROVIDER_CODE[p]).run();
  return c.body(null, 204);
});

const INVITE_ERRORS: Record<string, string> = {
  invite_revoked: "폐기된 초대입니다.",
  invite_used: "이미 사용한 초대입니다.",
  invite_expired: "만료된 초대입니다. 관리자에게 새 링크를 요청하세요.",
  already_member: "이미 이 장부의 구성원이거나 참여 요청을 보냈습니다.",
};

/** 이미 로그인한 사용자가 초대 링크를 열었을 때: 지금 계정으로 참여 요청(승인 대기) */
export async function acceptInvite(c: Context<AppEnv>) {
  const inv = await findInvite(c.env.DB, c.req.param("token") ?? "");
  if (!inv) return c.json<ApiError>({ error: "not_found", message: "초대 링크를 찾을 수 없습니다." }, 404);
  const err = await consumeInvite(c.env.DB, inv, c.get("userId"), []);
  if (err) return c.json<ApiError & { code: string }>({ error: "conflict", code: err, message: INVITE_ERRORS[err] }, 409);
  return c.body(null, 204);
}

/** 초대 링크 미리보기(로그인 전): 토큰을 아는 사람에게만 장부 이름과 상태를 보여 준다 */
export async function invitePreview(c: Context<AppEnv>) {
  const inv = await findInvite(c.env.DB, c.req.param("token") ?? "");
  if (!inv) return c.json<ApiError>({ error: "not_found", message: "초대 링크를 찾을 수 없습니다." }, 404);
  const status: InvitePreview["status"] = inv.revoked_at ? "revoked" : inv.consumed_at ? "used" : inv.expired ? "expired" : "valid";
  return c.json<InvitePreview>({ ledgerName: inv.ledger_name, invitedBy: inv.inviter, expiresAt: inv.expires_at, status });
}
