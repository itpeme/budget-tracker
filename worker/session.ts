// 로그인 세션: 난수 토큰은 쿠키에만, DB(auth_sessions)에는 SHA-256 해시만 둔다(설계서 §8).
// 쿠키: __Host- 접두사(Secure·Path=/·Domain 없음), HttpOnly, SameSite=Lax. 원문 토큰은 기록하지 않는다.
import type { Context } from "hono";
import type { AppEnv } from "./auth";

export const SESSION_COOKIE = "__Host-session";
const SESSION_DAYS = 30;
/** 이 기간이 지난 세션은 다음 요청 때 새 토큰으로 바꾼다(회전) */
const ROTATE_AFTER_MS = 7 * 86_400_000;
/** last_seen_at은 이 간격보다 자주 쓰지 않는다(요청마다 쓰기 방지) */
const SEEN_EVERY_MS = 3_600_000;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256B64url(text: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

export function readCookie(c: Context<AppEnv>, name: string): string | null {
  const header = c.req.header("Cookie") ?? "";
  for (const part of header.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

export function setCookie(c: Context<AppEnv>, name: string, value: string, o: { maxAge: number; sameSite: "Lax" | "None" }) {
  c.header("Set-Cookie", `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${o.maxAge}; HttpOnly; Secure; SameSite=${o.sameSite}`, { append: true });
}

export function clearCookie(c: Context<AppEnv>, name: string, sameSite: "Lax" | "None" = "Lax") {
  setCookie(c, name, "", { maxAge: 0, sameSite });
}

const iso = (ms: number) => new Date(ms).toISOString();

/** 새 세션을 만들고 쿠키를 붙인다 */
export async function startSession(c: Context<AppEnv>, userId: string): Promise<{ id: string; token: string }> {
  const token = randomToken();
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, userId, await sha256Hex(token), iso(Date.now() + SESSION_DAYS * 86_400_000), iso(Date.now())).run();
  setCookie(c, SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86_400, sameSite: "Lax" });
  return { id, token };
}

export interface SessionRow {
  id: string;
  user_id: string;
  created_at: string;
  last_seen_at: string | null;
}

/** 토큰 → 유효한 세션(만료·폐기·비활성 사용자는 제외) */
export async function findSession(db: D1Database, token: string): Promise<SessionRow | null> {
  return db.prepare(
    `SELECT s.id, s.user_id, s.created_at, s.last_seen_at FROM auth_sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token_hash=? AND s.revoked_at IS NULL AND julianday(s.expires_at)>julianday('now') AND u.status='ACTIVE'`,
  ).bind(await sha256Hex(token)).first<SessionRow>();
}

export async function revokeSession(db: D1Database, id: string) {
  await db.prepare("UPDATE auth_sessions SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND revoked_at IS NULL").bind(id).run();
}

/** 요청의 세션 쿠키를 확인한다. 오래된 세션은 회전하고, 마지막 사용 시각을 가끔 갱신한다. */
export async function sessionUser(c: Context<AppEnv>): Promise<{ userId: string; sessionId: string } | null> {
  const token = readCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const s = await findSession(c.env.DB, token);
  if (!s) return null;
  const now = Date.now();
  if (now - Date.parse(s.created_at) > ROTATE_AFTER_MS) {
    const fresh = await startSession(c, s.user_id);
    await revokeSession(c.env.DB, s.id);
    return { userId: s.user_id, sessionId: fresh.id };
  }
  if (!s.last_seen_at || now - Date.parse(s.last_seen_at) > SEEN_EVERY_MS)
    await c.env.DB.prepare("UPDATE auth_sessions SET last_seen_at=? WHERE id=?").bind(iso(now), s.id).run();
  return { userId: s.user_id, sessionId: s.id };
}
