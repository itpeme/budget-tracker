// 장부 구성원·초대(관리자): 7일·1회용 초대 링크 발급/폐기, 승인 대기 구성원 승인·거절, 내보내기, 역할 변경.
// 마지막 관리자 보호, 초대 만료·재사용 차단은 DB 트리거가 최종 판정한다.
import { Hono } from "hono";
import type { ApiError, InvitationRow, InviteCreated, MemberAction, MemberRow, MembersResponse } from "../shared/api";
// 규칙 위반(마지막 관리자 등)은 run()이 RULES로 409/422 문장으로 바꾼다.
import type { AppEnv } from "./auth";
import { randomToken, sha256Hex } from "./session";
import { Invalid, auditRow, body, run, text } from "./write";

export const memberRoutes = new Hono<AppEnv>();

memberRoutes.get("/:ledgerId/members", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), admin = c.get("role") === "ADMIN";
  const [members, invites] = await db.batch([
    db.prepare(`SELECT m.id, m.user_id, u.display_name, u.email, m.role, m.status, m.approved_at,
                  (SELECT group_concat(provider) FROM auth_identities i WHERE i.user_id=m.user_id) AS providers
                FROM ledger_members m JOIN users u ON u.id=m.user_id WHERE m.ledger_id=?
                ORDER BY CASE m.status WHEN 'PENDING' THEN 0 WHEN 'ACTIVE' THEN 1 ELSE 2 END, m.role, u.display_name`).bind(L),
    db.prepare(`SELECT i.id, i.invited_email, i.created_at, i.expires_at, i.consumed_at, i.revoked_at, u.display_name AS consumed_by,
                  julianday(i.expires_at)<=julianday('now') AS expired
                FROM invitations i LEFT JOIN users u ON u.id=i.consumed_by WHERE i.ledger_id=? ORDER BY i.created_at DESC LIMIT 50`).bind(L),
  ]);
  type M = { id: string; user_id: string; display_name: string; email: string | null; role: MemberRow["role"]; status: MemberRow["status"]; approved_at: string | null; providers: string | null };
  const rows: MemberRow[] = (members!.results as M[])
    .filter((m) => admin || m.status === "ACTIVE")
    .map((m) => ({
      id: m.id, name: m.display_name, email: admin ? m.email : null, role: m.role, status: m.status,
      providers: m.providers ? m.providers.split(",") : [], isMe: m.user_id === c.get("userId"),
    }));
  type I = { id: string; invited_email: string | null; created_at: string; expires_at: string; consumed_at: string | null; revoked_at: string | null; consumed_by: string | null; expired: number };
  const invitations: InvitationRow[] = admin ? (invites!.results as I[]).map((i) => ({
    id: i.id, invitedEmail: i.invited_email, createdAt: i.created_at, expiresAt: i.expires_at, consumedBy: i.consumed_by,
    status: i.revoked_at ? "revoked" : i.consumed_at ? "used" : i.expired ? "expired" : "valid",
  })) : [];
  return c.json<MembersResponse>({ members: rows, invitations });
});

/** 초대 링크 발급(관리자). 토큰 원문은 이 응답에서 한 번만 보여 주고 DB에는 해시만 둔다. */
memberRoutes.post("/:ledgerId/invitations", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId");
  if (c.get("role") !== "ADMIN") return c.json<ApiError>({ error: "forbidden", message: "초대는 관리자만 할 수 있습니다." }, 403);
  const b = (await body(c)) as { invitedEmail?: unknown };
  const memo = text(b?.invitedEmail, "받는 사람 메모", 100);
  const token = randomToken();
  const id = crypto.randomUUID();
  const r = await run([
    // 만료는 생성 시각 + 정확히 7일(스키마 CHECK)
    db.prepare(`INSERT INTO invitations (id, ledger_id, token_hash, invited_email, created_by, created_at, expires_at)
                VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now','+7 days'))`)
      .bind(id, L, await sha256Hex(token), memo, user),
    auditRow(db, L, user, "INVITE_CREATE", "invitation", id, { invitedEmail: memo }),
  ], db);
  if (r) return c.json(r.body, r.status);
  const row = await db.prepare("SELECT expires_at FROM invitations WHERE id=?").bind(id).first<{ expires_at: string }>();
  return c.json<InviteCreated>({ id, url: `${new URL(c.req.url).origin}/?invite=${token}`, expiresAt: row!.expires_at }, 201);
});

memberRoutes.post("/:ledgerId/invitations/:id/revoke", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId"), id = c.req.param("id");
  if (c.get("role") !== "ADMIN") return c.json<ApiError>({ error: "forbidden" }, 403);
  const inv = await db.prepare("SELECT consumed_at, revoked_at FROM invitations WHERE ledger_id=? AND id=?").bind(L, id).first<{ consumed_at: string | null; revoked_at: string | null }>();
  if (!inv) return c.json<ApiError>({ error: "not_found" }, 404);
  if (inv.consumed_at || inv.revoked_at) return c.json<ApiError>({ error: "conflict", message: "이미 사용했거나 폐기한 초대입니다." }, 409);
  const r = await run([
    db.prepare("UPDATE invitations SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE ledger_id=? AND id=?").bind(L, id),
    auditRow(db, L, user, "INVITE_REVOKE", "invitation", id, null),
  ], db);
  if (r) return c.json(r.body, r.status);
  return c.body(null, 204);
});

const ACTIONS: Record<MemberAction, { from: MemberRow["status"][]; status?: MemberRow["status"]; role?: MemberRow["role"] }> = {
  approve: { from: ["PENDING"], status: "ACTIVE" },
  reject: { from: ["PENDING"], status: "REJECTED" },
  remove: { from: ["ACTIVE"], status: "REMOVED" },
  make_admin: { from: ["ACTIVE"], role: "ADMIN" },
  make_member: { from: ["ACTIVE"], role: "MEMBER" },
};

/** 승인·거절·내보내기·역할 변경(관리자) */
memberRoutes.post("/:ledgerId/members/:memberId", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId"), id = c.req.param("memberId");
  if (c.get("role") !== "ADMIN") return c.json<ApiError>({ error: "forbidden", message: "구성원 관리는 관리자만 할 수 있습니다." }, 403);
  const action = ((await body(c)) as { action?: unknown })?.action;
  if (typeof action !== "string" || !Object.hasOwn(ACTIONS, action)) throw new Invalid("요청 형식이 올바르지 않습니다.");
  const spec = ACTIONS[action as MemberAction];
  const m = await db.prepare("SELECT status, role FROM ledger_members WHERE ledger_id=? AND id=?").bind(L, id).first<{ status: MemberRow["status"]; role: MemberRow["role"] }>();
  if (!m) return c.json<ApiError>({ error: "not_found" }, 404);
  if (!spec.from.includes(m.status)) return c.json<ApiError>({ error: "conflict", message: "지금 상태에서는 할 수 없는 작업입니다." }, 409);
  const next = { status: spec.status ?? m.status, role: spec.role ?? m.role };
  const r = await run([
    db.prepare(`UPDATE ledger_members SET status=?, role=?, approved_by=?, approved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE ledger_id=? AND id=?`)
      .bind(next.status, next.role, user, L, id),
    auditRow(db, L, user, `MEMBER_${action.toUpperCase()}`, "ledger_member", id, next, null, m),
  ], db);
  if (r) return c.json(r.body, r.status);
  return c.json(next);
});
