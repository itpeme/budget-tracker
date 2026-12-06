// 고정거래 API: 등록·수정·켜기·일시정지·종료, 회차 초안 만들기(멱등), 확정→회차 확정, 삭제→건너뜀, 옮겨 온 규칙의 기록 시작일, 권한
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { ApiError, EntryDetail, InboxResponse, RecurringResponse, RecurringRunResult, RuleRequest } from "../../shared/api";
import { addDays, nextAfter, nextOnOrAfter, occurrencesBetween } from "../../shared/schedule";
import app from "../../worker/index";
import { todayKst } from "../../worker/write";
import { DAY, ago, ins, scalar, stamp, update } from "../schema/helpers";

const L = "r-ledger", ADMIN = "r-admin", MEMBER = "r-member";
const ME = `bootstrap:${L}`;
const today = todayKst();

async function call<T = unknown>(method: string, path: string, body?: unknown, user = ADMIN) {
  const init: RequestInit = { method, headers: {} };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  const res = await app.fetch(new Request(`http://localhost/api/ledgers/${L}${path}`, init), { ...env, DEV_AUTH_USER_ID: user } as Env);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T & ApiError };
}
const list = async () => (await call<RecurringResponse>("GET", "/recurring")).body;
const runNow = async (user = ADMIN) => {
  const r = await call<RecurringRunResult>("POST", "/recurring/run", {}, user);
  expect(r.status, r.body.message).toBe(200);
  return r.body.created;
};
const rule = (name: string, amount: number, o: Partial<RuleRequest> = {}): RuleRequest => ({
  name, startDate: today, schedule: { unit: "MONTH", day_of_month: 10 },
  lines: [{ accountId: "r-food", debit: amount, credit: 0 }, { accountId: "r-bank", debit: 0, credit: amount }],
  allocations: [{ lineNo: 1, attribution: "PERSONAL", memberId: ME, amount }],
  ...o,
});
const draftsOf = (ruleId: string) =>
  env.DB.prepare(`SELECT o.actual_entry_id AS id, o.expected_date AS date, o.state FROM recurring_occurrences o WHERE o.ledger_id=? AND o.rule_id=? ORDER BY o.expected_date`)
    .bind(L, ruleId).all<{ id: string | null; date: string; state: string }>().then((r) => r.results);

beforeAll(async () => {
  for (const u of [ADMIN, MEMBER]) await ins("users", { id: u, display_name: u });
  await ins("ledgers", { id: L, name: "고정 시험", kind: "SHARED", created_by: ADMIN });
  const d = ago(1000);
  await ins("invitations", { id: "r-iv", ledger_id: L, token_hash: "e".repeat(64), created_by: ADMIN, created_at: stamp(d), expires_at: stamp(new Date(d.getTime() + 7 * DAY)) });
  await update("invitations", "r-iv", { consumed_by: MEMBER, consumed_at: stamp() });
  await update("ledger_members", "invite:r-iv", { status: "ACTIVE", approved_by: ADMIN, approved_at: stamp() });
  const acct = (id: string, type: string, kw: Record<string, string | number> = {}) => ins("accounts", { id, ledger_id: L, code: id, name: id, type, ...kw });
  await acct("r-bank", "ASSET", { subtype: "BANK" });
  await acct("r-food", "EXPENSE");
  await acct("r-pay", "INCOME");
  await acct("r-old", "LIABILITY", { subtype: "CARD_PAYABLE", opened_on: "2020-01-01" });
  await update("accounts", "r-old", { status: "CLOSED", closed_on: "2021-12-31" });
});

describe("등록과 회차 초안", () => {
  let id = "";
  const start = addDays(today, -75);
  const schedule = { unit: "MONTH", day_of_month: Number(start.slice(8)) } as const;
  const expected = occurrencesBetween(schedule, start, today);

  it("지난 시작일로 등록하면 오늘까지의 회차 초안을 만들고, 다시 불러도 더 만들지 않는다", async () => {
    const r = await call<{ id: string; nextRunDate: string }>("POST", "/recurring", rule("용돈", 300_000, { startDate: start, schedule }));
    expect(r.status, r.body.message).toBe(201);
    id = r.body.id;
    expect(await runNow()).toBe(expected.length);
    expect(await runNow()).toBe(0);
    const occ = await draftsOf(id);
    expect(occ.map((o) => o.date)).toEqual(expected);
    expect(occ.every((o) => o.state === "MATCHED" && o.id)).toBe(true);
    const e = (await call<EntryDetail>("GET", `/entries/${occ[0]!.id}`)).body;
    expect(e).toMatchObject({ status: "DRAFT", origin: "SYSTEM", title: "용돈", amount: 300_000, recurring: { ruleId: id, name: "용돈", date: expected[0] } });
    expect(e.allocations).toEqual([{ lineNo: 1, attribution: "PERSONAL", memberId: ME, amount: 300_000 }]);
    const rr = (await list()).rules.find((x) => x.id === id)!;
    expect(rr).toMatchObject({ status: "ACTIVE", drafts: expected.length, lastDate: expected.at(-1), nextRunDate: nextAfter(schedule, expected.at(-1)!) });
    const inbox = (await call<InboxResponse>("GET", "/inbox")).body;
    expect(inbox.drafts.find((d) => d.id === occ[0]!.id)?.reasons[0]).toMatch(/고정거래/);
  });

  it("확정하면 회차가 확정, 지우면 건너뜀(같은 회차를 다시 만들지 않음)", async () => {
    const [a, b] = await draftsOf(id);
    expect((await call("POST", `/entries/${a!.id}/post`, {})).status).toBe(200);
    expect((await call("DELETE", `/entries/${b!.id}`)).status).toBe(204);
    const occ = await draftsOf(id);
    expect(occ[0]).toMatchObject({ state: "CONFIRMED", id: a!.id });
    expect(occ[1]).toMatchObject({ state: "SKIPPED", id: null });
    expect(await runNow()).toBe(0);
  });

  it("금액을 고치면 다음 회차부터 바뀌고, 지난 회차를 거슬러 만들지 않는다", async () => {
    const r = await call("PUT", `/recurring/${id}`, rule("용돈", 350_000, { startDate: start, schedule }));
    expect(r.status, r.body.message).toBe(200);
    const rr = (await list()).rules.find((x) => x.id === id)!;
    expect(rr.amount).toBe(350_000);
    expect(rr.nextRunDate! > today).toBe(true);
    expect(await runNow()).toBe(0);
  });

  it("일시정지하면 만들지 않고, 다시 켜면 그날부터", async () => {
    expect((await call("POST", `/recurring/${id}/status`, { status: "PAUSED" })).status).toBe(200);
    await env.DB.prepare("UPDATE recurring_rules SET next_run_date=? WHERE id=?").bind(addDays(today, -1), id).run(); // 그 사이 날짜가 지났다고 치면
    expect(await runNow()).toBe(0);
    const r = await call<{ nextRunDate: string }>("POST", `/recurring/${id}/status`, { status: "ACTIVE", from: today });
    expect(r.status, r.body.message).toBe(200);
    expect(r.body.nextRunDate).toBe(nextOnOrAfter(schedule, today));
  });
});

describe("옮겨 온 규칙(REVIEW) 켜기", () => {
  const tpl = (account: string) => JSON.stringify({
    version: 1, source: "ONBLUR_FIXED", title: "보험", schedule: { unit: "WEEK", weekday: "MON" }, issues: ["참고"],
    lines: [{ line_no: 1, account_id: "r-food", debit_minor: 10_000, credit_minor: 0 }, { line_no: 2, account_id: account, debit_minor: 0, credit_minor: 10_000 }],
  });
  beforeAll(async () => {
    for (const [id, acc] of [["r-rv", "r-bank"], ["r-rv-closed", "r-old"]] as const)
      await ins("recurring_rules", { id, ledger_id: L, name: id, template_json: tpl(acc), expected_amount_minor: 10_000, frequency: "WEEKLY",
        start_date: "2017-01-02", month_end_policy: "NOT_APPLICABLE", next_run_date: "2026-11-30", activation_cutoff: "2026-11-29", status: "REVIEW" });
  });

  it("기록 시작일 전 회차는 만들지 않는다(잔액 맞추기에 이미 들어 있음)", async () => {
    const from = addDays(today, -20);
    const r = await call<{ nextRunDate: string }>("POST", "/recurring/r-rv/status", { status: "ACTIVE", from });
    expect(r.status, r.body.message).toBe(200);
    expect(await scalar("SELECT activation_cutoff FROM recurring_rules WHERE id='r-rv'")).toBe(addDays(from, -1));
    const want = occurrencesBetween({ unit: "WEEK", weekday: "MON" }, from, today);
    expect(await runNow(MEMBER)).toBe(want.length); // 회차 만들기는 구성원도 부를 수 있다
    expect((await draftsOf("r-rv")).map((o) => o.date)).toEqual(want);
    // 옮겨 온 규칙의 귀속은 미분류로
    const e = (await call<EntryDetail>("GET", `/entries/${(await draftsOf("r-rv"))[0]!.id}`)).body;
    expect(e.allocations).toEqual([{ lineNo: 1, attribution: "UNKNOWN", memberId: null, amount: 10_000 }]);
  });

  it("해지된 계정을 쓰는 규칙은 켤 수 없고, 목록에 문제로 보인다", async () => {
    const r = await call("POST", "/recurring/r-rv-closed/status", { status: "ACTIVE", from: today });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/해지된 계정/);
    const rr = (await list()).rules.find((x) => x.id === "r-rv-closed")!;
    expect(rr).toMatchObject({ status: "REVIEW", source: "ONBLUR", notes: ["참고"] });
    expect(rr.problems.join()).toMatch(/해지된 계정/);
    expect((await call("POST", "/recurring/r-rv-closed/status", { status: "ENDED" })).status).toBe(200);
  });
});

describe("종료일·권한·검증", () => {
  it("종료일이 지나면 마지막 회차까지만 만들고 종료로 바뀐다", async () => {
    const start = addDays(today, -30), end = addDays(today, -10);
    const schedule = { unit: "WEEK", weekday: "WED" } as const;
    const r = await call<{ id: string }>("POST", "/recurring", rule("학원", 5000, { startDate: start, endDate: end, schedule }));
    expect(r.status, r.body.message).toBe(201);
    expect(await runNow()).toBe(occurrencesBetween(schedule, start, end).length);
    expect(await scalar("SELECT status FROM recurring_rules WHERE id=?", r.body.id)).toBe("ENDED");
  });
  it("구성원은 등록·상태 변경 불가, 형식 오류는 400", async () => {
    expect((await call("POST", "/recurring", rule("x", 1), MEMBER)).status).toBe(403);
    expect((await call("POST", "/recurring/r-rv/status", { status: "PAUSED" }, MEMBER)).status).toBe(403);
    expect((await call("POST", "/recurring", { ...rule("x", 1), schedule: { unit: "MONTH", day_of_month: 40 } })).status).toBe(400);
    expect((await call("POST", "/recurring", rule("x", 1, { allocations: [] }))).status).toBe(400);
    expect((await call("POST", "/recurring", rule("x", 1, { endDate: addDays(today, -1) }))).status).toBe(400);
    expect((await call("GET", "/recurring", undefined, MEMBER)).status).toBe(200);
  });
});
