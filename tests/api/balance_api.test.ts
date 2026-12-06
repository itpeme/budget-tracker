// 잔액 맞추기 API: 기준일 잔액, 해지 계정은 해지일 기준, 차액 조정 전표(마이그레이션 잔액조정) 확정, 기록·권한
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { ApiError, BalancesResponse, CreateEntryRequest, ReconcileResult } from "../../shared/api";
import app from "../../worker/index";
import { DAY, ago, ins, scalar, stamp, update } from "../schema/helpers";

const L = "b-ledger", ADMIN = "b-admin", MEMBER = "b-member";

async function call<T = unknown>(method: string, path: string, body?: unknown, user = ADMIN) {
  const init: RequestInit = { method, headers: {} };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  const res = await app.fetch(new Request(`http://localhost/api/ledgers/${L}${path}`, init), { ...env, DEV_AUTH_USER_ID: user } as Env);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}
const post = async (date: string, debit: string, credit: string, amount: number, draft = false) => {
  const e: CreateEntryRequest = { date, title: "t", post: !draft, allocations: [],
    lines: [{ accountId: debit, debit: amount, credit: 0 }, { accountId: credit, debit: 0, credit: amount }] };
  const r = await call<{ id: string } & ApiError>("POST", "/entries", e);
  expect(r.status, r.body.message).toBe(201);
};
const balances = async (date: string) => (await call<BalancesResponse>("GET", `/balances?date=${date}`)).body;
const row = (b: BalancesResponse, id: string) => b.rows.find((r) => r.accountId === id)!;
const reconcile = (accountId: string, date: string, actualBalance: number, user = ADMIN) =>
  call<ReconcileResult & ApiError>("POST", "/reconciliations", { accountId, date, actualBalance, reason: "기준일 실제 잔액" }, user);

beforeAll(async () => {
  for (const u of [ADMIN, MEMBER]) await ins("users", { id: u, display_name: u });
  await ins("ledgers", { id: L, name: "잔액 시험", kind: "SHARED", created_by: ADMIN });
  const d = ago(1000);
  await ins("invitations", { id: "b-iv", ledger_id: L, token_hash: "d".repeat(64), created_by: ADMIN, created_at: stamp(d), expires_at: stamp(new Date(d.getTime() + 7 * DAY)) });
  await update("invitations", "b-iv", { consumed_by: MEMBER, consumed_at: stamp() });
  await update("ledger_members", "invite:b-iv", { status: "ACTIVE", approved_by: ADMIN, approved_at: stamp() });
  const acct = (id: string, type: string, kw: Record<string, string | number> = {}) => ins("accounts", { id, ledger_id: L, code: id, name: id, type, ...kw });
  await acct("b-bank", "ASSET", { subtype: "BANK" });
  await acct("b-loan", "LIABILITY", { subtype: "LOAN" });
  await acct("b-old", "LIABILITY", { subtype: "LOAN", opened_on: "2020-01-01" });
  await acct("b-open", "EQUITY", { subtype: "OPENING_EQUITY" });
  await acct("b-adj", "EQUITY", { subtype: "MIGRATION_ADJUSTMENT" });
  await acct("b-sal", "INCOME");
  await post("2020-01-01", "b-bank", "b-old", 5_000_000); // 빌려서 통장에
  await post("2024-01-01", "b-bank", "b-sal", 1_000_000);
  await post("2024-02-01", "b-loan", "b-bank", 300_000); // 대출 상환(대출 잔액 −30만)
  await post("2024-03-01", "b-bank", "b-sal", 50_000, true); // 초안
  await update("accounts", "b-old", { status: "CLOSED", closed_on: "2021-12-31" });
});

describe("잔액 조회", () => {
  it("기준일까지 확정분, 자산·부채 모두 양수 기준, 초안은 개수만", async () => {
    const b = await balances("2024-12-31");
    expect(b.counterAccount?.id).toBe("b-adj");
    expect(row(b, "b-bank")).toMatchObject({ balance: 5_700_000, drafts: 1, asOf: "2024-12-31" });
    expect(row(b, "b-loan").balance).toBe(-300_000);
    expect(row(b, "b-old")).toMatchObject({ balance: 5_000_000, status: "CLOSED", asOf: "2021-12-31" });
    expect(row(await balances("2024-01-15"), "b-bank").balance).toBe(6_000_000);
    expect(b.rows.some((r) => r.accountId === "b-adj")).toBe(false);
  });
});

describe("잔액 맞추기", () => {
  it("해지 계정을 해지일에 0으로: 부채가 줄고 상대는 마이그레이션 잔액조정", async () => {
    const r = await reconcile("b-old", "2021-12-31", 0);
    expect(r.status, r.body.message).toBe(201);
    expect([r.body.book, r.body.difference]).toEqual([5_000_000, -5_000_000]);
    const lines = await env.DB.prepare("SELECT account_id, debit_minor, credit_minor FROM journal_lines WHERE entry_id=? ORDER BY line_no").bind(r.body.entryId).all();
    expect(lines.results).toEqual([
      { account_id: "b-old", debit_minor: 5_000_000, credit_minor: 0 },
      { account_id: "b-adj", debit_minor: 0, credit_minor: 5_000_000 },
    ]);
    expect(await scalar("SELECT entry_kind||':'||status||':'||correction_reason FROM journal_entries WHERE id=?", r.body.entryId)).toBe("MIGRATION_ADJUSTMENT:POSTED:기준일 실제 잔액");
    expect(row(await balances("2024-12-31"), "b-old")).toMatchObject({ balance: 0, lastReconciled: { date: "2021-12-31", balance: 0 } });
    expect(await scalar("SELECT state||':'||difference_minor FROM account_reconciliations WHERE id=?", r.body.reconciliationId)).toBe("ADJUSTED:-5000000");
    expect(await scalar("SELECT status FROM accounts WHERE id='b-old'")).toBe("CLOSED"); // 잠깐 열었다가 다시 해지 상태
  });
  it("자산을 실제 잔액에 맞춘다(늘리기·줄이기)", async () => {
    expect((await reconcile("b-bank", "2024-12-31", 6_000_000)).body.difference).toBe(300_000);
    expect(row(await balances("2024-12-31"), "b-bank").balance).toBe(6_000_000);
    expect((await reconcile("b-bank", "2024-12-31", 5_900_000)).body.difference).toBe(-100_000);
    expect(row(await balances("2024-12-31"), "b-bank").balance).toBe(5_900_000);
  });
  it("부채를 남은 빚에 맞춘다", async () => {
    const r = await reconcile("b-loan", "2024-12-31", 1_200_000);
    expect(r.body.difference).toBe(1_500_000);
    expect(row(await balances("2024-12-31"), "b-loan").balance).toBe(1_200_000);
  });
  it("차액이 없으면 전표 없이 '일치'로 기록", async () => {
    const r = await reconcile("b-loan", "2024-12-31", 1_200_000);
    expect([r.status, r.body.entryId, r.body.difference]).toEqual([201, null, 0]);
    expect(await scalar("SELECT state FROM account_reconciliations WHERE id=?", r.body.reconciliationId)).toBe("MATCHED");
  });
  it("거절: 구성원, 해지일 이후, 미래, 자본 계정, 소수", async () => {
    expect((await reconcile("b-bank", "2024-12-31", 1, MEMBER)).status).toBe(403);
    expect((await reconcile("b-old", "2022-01-01", 0)).status).toBe(400);
    expect((await reconcile("b-old", "2019-12-31", 0)).status).toBe(400);
    expect((await reconcile("b-adj", "2024-12-31", 0)).status).toBe(400);
    expect((await reconcile("b-bank", "2024-12-31", 1.5)).status).toBe(400);
    const future = await reconcile("b-bank", "2999-01-01", 1);
    expect(future.status).toBe(422);
    expect(await scalar("SELECT count(*) FROM journal_entries WHERE transaction_date='2999-01-01'")).toBe(0);
  });
});
