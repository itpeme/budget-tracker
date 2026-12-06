import { Hono } from "hono";
import type { ApiError, HealthResponse, LedgerSummary, MeResponse } from "../shared/api";
import { type AppEnv, requireUser } from "./auth";
import { acceptInvite, authRoutes, invitePreview } from "./authRoutes";
import { providerOf } from "./oidc";
import { ledgerRoutes } from "./ledger";
import { Invalid } from "./write";

const app = new Hono<AppEnv>().basePath("/api");

// 금융 데이터 응답은 공유 캐시에 남기지 않는다(설계서 §8).
app.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

app.get("/health", async (c) => {
  try {
    const row = await c.env.DB.prepare(
      "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'",
    ).first<{ n: number }>();
    return c.json<HealthResponse>({ ok: true, db: "ok", tables: row?.n ?? 0 });
  } catch (e) {
    console.error("health: D1 query failed", e); // 상세 오류는 로그에만 남긴다
    return c.json<HealthResponse>({ ok: false, db: "error", tables: 0 }, 500);
  }
});

// 쓰기 요청은 같은 출처에서 온 JSON만 받는다(로그인 쿠키를 붙인 뒤의 교차 사이트 요청 위조 대비).
// 예외: Apple 로그인 콜백은 appleid.apple.com에서 form_post로 돌아온다(state 쿠키 대조로 위조를 막는다).
const APPLE_CALLBACK = "/api/auth/callback/apple";
app.use("*", async (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD") return next();
  if (c.req.method === "POST" && c.req.path === APPLE_CALLBACK) return next();
  const origin = c.req.header("Origin");
  if (origin && origin !== new URL(c.req.url).origin) return c.json<ApiError>({ error: "forbidden" }, 403);
  if ((c.req.method === "POST" || c.req.method === "PUT") && !(c.req.header("Content-Type") ?? "").startsWith("application/json"))
    return c.json<ApiError>({ error: "bad_request", message: "Content-Type: application/json" }, 400);
  return next();
});

// 로그인·초대 미리보기는 로그인 전에도 쓴다.
app.route("/auth", authRoutes);
app.get("/invitations/:token", invitePreview);

// 아래는 모두 사용자 확인이 필요하다.
app.use("/me", requireUser);
app.use("/ledgers/*", requireUser);
app.post("/invitations/:token/accept", requireUser, acceptInvite);

app.get("/me", async (c) => {
  const userId = c.get("userId");
  const db = c.env.DB;
  const [user, ledgers, pending, identities] = await db.batch([
    db.prepare("SELECT id, display_name, email FROM users WHERE id=?").bind(userId),
    db.prepare(`SELECT l.id, l.name, l.kind, m.role, m.id AS member_id FROM ledger_members m JOIN ledgers l ON l.id=m.ledger_id
                WHERE m.user_id=? AND m.status='ACTIVE' AND l.status='ACTIVE' ORDER BY l.kind DESC, l.created_at, l.id`).bind(userId),
    db.prepare(`SELECT l.id, l.name FROM ledger_members m JOIN ledgers l ON l.id=m.ledger_id
                WHERE m.user_id=? AND m.status='PENDING' AND l.status='ACTIVE' ORDER BY l.name`).bind(userId),
    db.prepare("SELECT provider, linked_at FROM auth_identities WHERE user_id=? ORDER BY provider").bind(userId),
  ]);
  const u = user!.results[0] as { id: string; display_name: string; email: string | null };
  return c.json<MeResponse>({
    user: { id: u.id, displayName: u.display_name, email: u.email },
    devAuth: c.get("devAuth"),
    ledgers: (ledgers!.results as { id: string; name: string; kind: LedgerSummary["kind"]; role: LedgerSummary["role"]; member_id: string }[])
      .map((l) => ({ id: l.id, name: l.name, kind: l.kind, role: l.role, memberId: l.member_id })),
    pending: (pending!.results as { id: string; name: string }[]).map((l) => ({ ledgerId: l.id, name: l.name })),
    identities: (identities!.results as { provider: string; linked_at: string }[])
      .flatMap((i) => { const p = providerOf(i.provider); return p ? [{ provider: p, linkedAt: i.linked_at }] : []; }),
  });
});

app.route("/ledgers", ledgerRoutes);

app.notFound((c) => c.json<ApiError>({ error: "not_found" }, 404));
app.onError((e, c) => {
  if (e instanceof Invalid) return c.json<ApiError>({ error: "bad_request", message: e.message }, 400);
  console.error("unhandled", e);
  return c.json({ error: "internal" }, 500);
});

export default app;
