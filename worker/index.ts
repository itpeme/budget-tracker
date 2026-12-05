import { Hono } from "hono";
import type { HealthResponse } from "../shared/api";

const app = new Hono<{ Bindings: Env }>().basePath("/api");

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
    console.error("health: D1 query failed", e);   // 상세 오류는 로그에만 남긴다
    return c.json<HealthResponse>({ ok: false, db: "error", tables: 0 }, 500);
  }
});

app.notFound((c) => c.json({ error: "not_found" }, 404));

export default app;
