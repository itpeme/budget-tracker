import type { Context, MiddlewareHandler } from "hono";
import type { ApiError } from "../shared/api";
import { sessionUser } from "./session";

export type AppEnv = {
  Bindings: Env;
  Variables: { userId: string; devAuth: boolean; ledgerId: string; memberId: string; role: "ADMIN" | "MEMBER" };
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * 로그인(Google/Apple)을 붙이기 전까지 쓰는 로컬 개발용 사용자.
 * DEV_AUTH_USER_ID는 .dev.vars(커밋 제외)에만 두고, 요청 주소가 localhost일 때만 인정한다.
 * 배포 환경에서는 이 값이 없거나 주소가 달라 항상 인증 실패가 된다.
 */
function devUserId(c: Context<AppEnv>): string | null {
  const id = (c.env as { DEV_AUTH_USER_ID?: string }).DEV_AUTH_USER_ID;
  if (!id) return null;
  return LOCAL_HOSTS.has(new URL(c.req.url).hostname) ? id : null;
}

/** 지금 요청의 사용자: 로그인 세션 쿠키가 먼저, 없으면 로컬 개발용 사용자(localhost에서만). 없으면 null */
export async function currentUser(c: Context<AppEnv>): Promise<string | null> {
  const s = await sessionUser(c);
  if (s) {
    c.set("userId", s.userId);
    c.set("devAuth", false);
    return s.userId;
  }
  const id = devUserId(c);
  const active = id && (await c.env.DB.prepare("SELECT 1 FROM users WHERE id=? AND status='ACTIVE'").bind(id).first());
  if (!id || !active) return null;
  c.set("userId", id);
  c.set("devAuth", true);
  return id;
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!(await currentUser(c))) return c.json<ApiError>({ error: "unauthenticated" }, 401);
  await next();
};

/** 매 요청마다 장부 ID와 ACTIVE 멤버십을 확인한다(설계서 §8). 권한이 없으면 존재 여부도 알리지 않는다. */
export const requireLedgerMember: MiddlewareHandler<AppEnv> = async (c, next) => {
  const ledgerId = c.req.param("ledgerId") ?? "";
  const m = await c.env.DB.prepare(
    `SELECT m.id, m.role FROM ledger_members m JOIN ledgers l ON l.id=m.ledger_id
     WHERE m.ledger_id=? AND m.user_id=? AND m.status='ACTIVE' AND l.status='ACTIVE'`,
  ).bind(ledgerId, c.get("userId")).first<{ id: string; role: "ADMIN" | "MEMBER" }>();
  if (!m) return c.json<ApiError>({ error: "not_found" }, 404);
  c.set("ledgerId", ledgerId);
  c.set("memberId", m.id);
  c.set("role", m.role);
  await next();
};
