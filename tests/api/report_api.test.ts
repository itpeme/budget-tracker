// 보고서·월 마감·비소비지출 분류 API 검사. 가상 데이터만 쓴다.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type {
  AccountsResponse, ApiError, ClosingCheck, ClosingsResponse, CreateEntryRequest, EntryDetail, ReportResponse, WriteResult,
} from "../../shared/api";
import app from "../../worker/index";
import { DAY, ago, ins, scalar, stamp, update } from "../schema/helpers";

const L = "r-ledger";
const ADMIN = "r-admin", MEMBER = "r-member";
const ME = `bootstrap:${L}`, OTHER = "invite:r-iv";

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

const entry = (date: string, debit: string, credit: string, amount: number, o: Partial<CreateEntryRequest> = {}): CreateEntryRequest => ({
  date, title: `${debit}←${credit}`, post: true,
  lines: [{ accountId: debit, debit: amount, credit: 0 }, { accountId: credit, debit: 0, credit: amount }],
  allocations: debit.startsWith("r-x-") ? [{ lineNo: 1, attribution: "SHARED", amount }] : [],
  ...o,
});
const post = async (e: CreateEntryRequest, user = ADMIN) => {
  const r = await call<WriteResult & ApiError>("POST", "/entries", e, user);
  expect(r.status, r.body.message).toBe(201);
  return r.body.id;
};
const report = async (from: string, to: string) => (await call<ReportResponse>("GET", `/report?from=${from}&to=${to}`)).body;
const sumFlows = (r: ReportResponse, accountId: string, month?: string) =>
  r.flows.filter((f) => f.accountId === accountId && (!month || f.month === month)).reduce((n, f) => n + f.amount, 0);

beforeAll(async () => {
  for (const u of [ADMIN, MEMBER]) await ins("users", { id: u, display_name: u === ADMIN ? "관리자" : "구성원" });
  await ins("ledgers", { id: L, name: "보고서 시험", kind: "SHARED", created_by: ADMIN });
  const d = ago(1000);
  await ins("invitations", { id: "r-iv", ledger_id: L, token_hash: "c".repeat(64), created_by: ADMIN, created_at: stamp(d), expires_at: stamp(new Date(d.getTime() + 7 * DAY)) });
  await update("invitations", "r-iv", { consumed_by: MEMBER, consumed_at: stamp() });
  await update("ledger_members", OTHER, { status: "ACTIVE", approved_by: ADMIN, approved_at: stamp() });
  const acct = (id: string, name: string, type: string, kw: Record<string, string | number> = {}) => ins("accounts", { id, ledger_id: L, code: id, name, type, ...kw });
  await acct("r-bank", "통장", "ASSET", { subtype: "BANK" });
  await acct("r-card", "카드", "LIABILITY", { subtype: "CARD_PAYABLE" });
  await acct("r-salary", "급여", "INCOME");
  await acct("r-x-food", "식비", "EXPENSE", { is_postable: 0 });
  await acct("r-x-eat", "외식", "EXPENSE", { parent_id: "r-x-food" });
  await acct("r-x-tax", "세금", "EXPENSE");
  await acct("r-x-interest", "대출이자", "EXPENSE");

  // 2025-01: 급여 300만, 외식 10만(카드), 세금 20만 / 2025-02: 급여 300만, 외식 5만(개인)
  await post(entry("2025-01-25", "r-bank", "r-salary", 3_000_000));
  await post(entry("2025-01-10", "r-x-eat", "r-card", 100_000));
  await post(entry("2025-01-15", "r-x-tax", "r-bank", 200_000));
  await post(entry("2025-02-25", "r-bank", "r-salary", 3_000_000));
  await post(entry("2025-02-10", "r-x-eat", "r-bank", 50_000, { allocations: [{ lineNo: 1, attribution: "PERSONAL", memberId: OTHER, amount: 50_000 }] }), MEMBER);
});

describe("보고서", () => {
  it("월별 수입·지출, 지출 귀속, 상위 계정 정보", async () => {
    const r = await report("2025-01", "2025-02");
    expect(r.months).toEqual(["2025-01", "2025-02"]);
    expect(sumFlows(r, "r-salary")).toBe(6_000_000);
    expect([sumFlows(r, "r-x-eat", "2025-01"), sumFlows(r, "r-x-eat", "2025-02"), sumFlows(r, "r-x-tax")]).toEqual([100_000, 50_000, 200_000]);
    expect(r.flows.some((f) => f.accountId === "r-bank")).toBe(false);
    expect(r.accounts.find((a) => a.id === "r-x-eat")).toMatchObject({ parentId: "r-x-food", type: "EXPENSE", nonConsumption: false });
    const attr = Object.fromEntries(r.attribution.map((x) => [`${x.month}:${x.attribution}`, x.amount]));
    expect(attr).toEqual({ "2025-01:SHARED": 300_000, "2025-02:PERSONAL": 50_000 });
    expect(r.members.find((m) => m.id === ME)!.isMe).toBe(true);
    expect(r.classified).toBe(false);
  });
  it("순자산은 기간 이전부터 누적한 월말 잔액이고, 재무상태는 기준일 잔액", async () => {
    const r = await report("2025-02", "2025-03");
    // 1월: 통장 +300만 −20만, 카드 10만 / 2월: 통장 +300만 −5만
    expect(r.netAssets).toEqual([
      { month: "2025-02", assets: 5_750_000, liabilities: 100_000 },
      { month: "2025-03", assets: 5_750_000, liabilities: 100_000 },
    ]);
    expect(r.asOf).toBe("2025-03-31");
    expect(r.balanceSheet.map((b) => [b.accountId, b.balance]).sort()).toEqual([["r-bank", 5_750_000], ["r-card", 100_000]]);
  });
  it("미확정 전표는 빠지고 건수로 알리며, 취소된 거래는 취소 전표와 상쇄된다", async () => {
    await post(entry("2025-03-05", "r-x-eat", "r-card", 7_000, { post: false }));
    const orig = await post(entry("2025-03-06", "r-x-eat", "r-card", 9_000));
    expect((await call("POST", `/entries/${orig}/reverse`, { date: "2025-03-07", reason: "중복" })).status).toBe(201);
    const r = await report("2025-03", "2025-03");
    expect(sumFlows(r, "r-x-eat")).toBe(0);
    expect(r.pending.drafts).toBe(1);
  });
  it("기간 형식 검사", async () => {
    expect((await call("GET", "/report?from=2025-13&to=2025-12")).status).toBe(400);
    expect((await call("GET", "/report?from=2025-05&to=2025-01")).status).toBe(400);
    expect((await call("GET", "/report?from=2000-01&to=2025-01")).status).toBe(400);
  });
});

describe("비소비지출 분류", () => {
  it("관리자가 비소비지출 계정을 정하면 계정 목록·보고서에 반영되고 감사 기록이 남는다", async () => {
    expect((await call("PUT", "/expense-classes", { nonConsumption: ["r-x-tax"] }, MEMBER)).status).toBe(403);
    expect((await call("PUT", "/expense-classes", { nonConsumption: ["r-x-food"] })).status).toBe(400);
    expect((await call("PUT", "/expense-classes", { nonConsumption: ["r-bank"] })).status).toBe(400);
    expect((await call("PUT", "/expense-classes", { nonConsumption: ["r-x-tax", "r-x-interest"] })).status).toBe(200);
    expect((await call("PUT", "/expense-classes", { nonConsumption: ["r-x-tax"] })).status).toBe(200);
    const a = (await call<AccountsResponse>("GET", "/accounts")).body.accounts;
    expect(a.filter((x) => x.nonConsumption).map((x) => x.id)).toEqual(["r-x-tax"]);
    const r = await report("2025-01", "2025-01");
    expect([r.classified, r.accounts.find((x) => x.id === "r-x-tax")!.nonConsumption]).toEqual([true, true]);
    const last = JSON.parse(String(await scalar("SELECT before_json FROM audit_logs WHERE ledger_id=? AND action='EXPENSE_CLASS_UPDATE' ORDER BY rowid DESC LIMIT 1", L)));
    expect(last).toEqual({ nonConsumption: ["r-x-interest", "r-x-tax"] });
  });
});

describe("월 마감", () => {
  it("점검: 미확정 전표·끝나지 않은 기간·겹침을 알려 준다", async () => {
    const c = (await call<ClosingCheck>("GET", "/closings/check?from=2025-01&to=2025-03")).body;
    expect([c.ended, c.draftTotal, c.drafts, c.ok]).toEqual([true, 1, [{ month: "2025-03", count: 1 }], false]);
    const ok = (await call<ClosingCheck>("GET", "/closings/check?from=2025-01&to=2025-02")).body;
    expect([ok.ok, ok.entries, ok.income, ok.expense]).toEqual([true, 5, 6_000_000, 350_000]);
    const nextYear = new Date().getUTCFullYear() + 1;
    const future = (await call<ClosingCheck>("GET", `/closings/check?from=2025-01&to=${nextYear}-01`)).body;
    expect(future.ended).toBe(false);
  });
  it("관리자만, 확인 문구가 맞을 때, 미확정 전표가 없을 때만 마감한다", async () => {
    expect((await call("POST", "/closings", { from: "2025-01", to: "2025-02", confirm: "2025-02" }, MEMBER)).status).toBe(403);
    expect((await call("POST", "/closings", { from: "2025-01", to: "2025-02", confirm: "2025-01" })).status).toBe(400);
    const drafts = await call<ApiError>("POST", "/closings", { from: "2025-01", to: "2025-03", confirm: "2025-03" });
    expect([drafts.status, drafts.body.message]).toEqual([422, "기간 안에 확정되지 않은 전표가 1건 있어 마감할 수 없습니다. 검토함에서 먼저 정리하세요."]);
    const thisMonth = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7);
    expect((await call("POST", "/closings", { from: thisMonth, to: thisMonth, confirm: thisMonth })).status).toBe(422);

    const r = await call<{ id: string; start: string; end: string }>("POST", "/closings", { from: "2025-01", to: "2025-02", confirm: "2025-02" });
    expect([r.status, r.body.start, r.body.end]).toEqual([201, "2025-01-01", "2025-02-28"]);
    expect(await scalar("SELECT action FROM audit_logs WHERE entity_id=?", r.body.id)).toBe("PERIOD_CLOSE");
    expect((await call("POST", "/closings", { from: "2025-02", to: "2025-02", confirm: "2025-02" })).status).toBe(409);

    const list = (await call<ClosingsResponse>("GET", "/closings")).body;
    expect([list.closings.length, list.closings[0]!.closedBy, list.closings[0]!.summary?.income, list.firstMonth, list.nextFrom])
      .toEqual([1, "관리자", 6_000_000, "2025-01", "2025-03"]);
    expect((await call<AccountsResponse>("GET", "/accounts")).body.closings).toEqual([{ start: "2025-01-01", end: "2025-02-28" }]);
  });
  it("마감된 기간에는 입력할 수 없고, 정정은 열린 기간의 취소 전표로 한다", async () => {
    const r = await call<ApiError>("POST", "/entries", entry("2025-02-11", "r-x-eat", "r-card", 1_000));
    expect([r.status, r.body.message]).toEqual([422, "마감된 기간의 거래는 만들거나 바꿀 수 없습니다. 열린 기간에 조정 전표를 쓰세요."]);
    const jan = (await call<ReportResponse>("GET", "/report?from=2025-01&to=2025-01")).body;
    expect(jan.flows.length).toBeGreaterThan(0);
    const id = await scalar("SELECT id FROM journal_entries WHERE ledger_id=? AND transaction_date='2025-01-10'", L) as string;
    expect((await call<EntryDetail>("GET", `/entries/${id}`)).body.closed).toBe(true);
    expect((await call("POST", `/entries/${id}/reverse`, { date: "2025-02-15", reason: "x" })).status).toBe(422);
    expect((await call("POST", `/entries/${id}/reverse`, { date: "2025-03-15", reason: "정정" })).status).toBe(201);
  });
});
