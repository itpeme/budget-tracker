// 읽기 API 검사: 로컬 개발용 인증, 장부 멤버십, 홈·거래·전표·검토함 응답. 가상 데이터만 쓴다.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { EntryDetail, HomeResponse, InboxResponse, MeResponse, TransactionsResponse } from "../../shared/api";
import app from "../../worker/index";
import { DAY, ago, ins, stamp, update } from "../schema/helpers";

const LA = "api-ledger-a"; // u1이 만든 공동 장부, u2는 초대받은 구성원
const LB = "api-ledger-b"; // u2의 개인 장부(u1은 구성원 아님)
const ME = `bootstrap:${LA}`;
const OTHER = "invite:api-iv1";

/** Worker 앱을 직접 호출한다. user=null이면 개발용 사용자 없이 */
async function call<T = unknown>(path: string, user: string | null = "api-u1", host = "localhost") {
  const res = await app.fetch(new Request(`http://${host}/api${path}`), { ...env, DEV_AUTH_USER_ID: user ?? undefined } as Env);
  return { status: res.status, body: (await res.json()) as T, headers: res.headers };
}

async function spend(id: string, date: string, amount: number, attribution: string, member: string | null, post = true) {
  await ins("journal_entries", { id, ledger_id: LA, transaction_date: date, title: `지출 ${id}`, created_by: "api-u1" });
  await ins("journal_lines", { id: `${id}a`, ledger_id: LA, entry_id: id, account_id: "eat-out", line_no: 1, debit_minor: amount, credit_minor: 0 });
  await ins("journal_lines", { id: `${id}b`, ledger_id: LA, entry_id: id, account_id: "card", line_no: 2, debit_minor: 0, credit_minor: amount });
  await ins("expense_allocations", { id: `${id}x`, ledger_id: LA, journal_line_id: `${id}a`, amount_minor: amount, attribution_type: attribution, member_id: member });
  if (post) await update("journal_entries", id, { status: "POSTED", posted_by: "api-u1", posted_at: stamp() });
}

beforeAll(async () => {
  for (const u of ["api-u1", "api-u2"]) await ins("users", { id: u, display_name: u });
  await ins("users", { id: "api-off", display_name: "off", status: "DISABLED" });
  await ins("ledgers", { id: LA, name: "공동", kind: "SHARED", created_by: "api-u1" });
  await ins("ledgers", { id: LB, name: "개인", kind: "PERSONAL", created_by: "api-u2" });
  // u2를 LA에 초대·승인
  const d = ago(1000);
  await ins("invitations", {
    id: "api-iv1", ledger_id: LA, token_hash: "a".repeat(64), created_by: "api-u1",
    created_at: stamp(d), expires_at: stamp(new Date(d.getTime() + 7 * DAY)),
  });
  await update("invitations", "api-iv1", { consumed_by: "api-u2", consumed_at: stamp() });
  await update("ledger_members", OTHER, { status: "ACTIVE", approved_by: "api-u1", approved_at: stamp() });

  const acct = (id: string, name: string, type: string, kw: Record<string, string | number> = {}) =>
    ins("accounts", { id, ledger_id: LA, code: id, name, type, ...kw });
  await acct("bank", "입출금통장", "ASSET", { subtype: "BANK" });
  await acct("card", "신용카드", "LIABILITY", { subtype: "CARD_PAYABLE" });
  await acct("food", "식비", "EXPENSE", { is_postable: 0 });
  await acct("eat-out", "외식", "EXPENSE", { parent_id: "food" });
  await acct("salary", "월급", "INCOME");

  await spend("e1", "2026-11-03", 10_000, "SHARED", null);
  await spend("e2", "2026-11-05", 3_000, "PERSONAL", ME);
  await spend("e3", "2026-11-07", 2_000, "PERSONAL", OTHER);
  await spend("e4", "2026-11-09", 1_500, "UNKNOWN", null);
  await spend("e6", "2026-11-11", 700, "SHARED", null, false); // 초안: 집계 제외
  await spend("e7", "2026-10-30", 999, "SHARED", null); // 지난달
  await ins("journal_entries", { id: "e5", ledger_id: LA, transaction_date: "2026-11-25", title: "월급 50% 입금", created_by: "api-u1" });
  await ins("journal_lines", { id: "e5a", ledger_id: LA, entry_id: "e5", account_id: "bank", line_no: 1, debit_minor: 50_000, credit_minor: 0 });
  await ins("journal_lines", { id: "e5b", ledger_id: LA, entry_id: "e5", account_id: "salary", line_no: 2, debit_minor: 0, credit_minor: 50_000 });
  await update("journal_entries", "e5", { status: "POSTED", posted_by: "api-u1", posted_at: stamp() });

  await ins("source_transactions", {
    id: "s1", ledger_id: LA, source_type: "SMS", review_status: "REVIEW", transaction_date: "2026-11-12",
    raw_amount_minor: 4_200, raw_payload_json: JSON.stringify({ title: "확인할 거래" }),
  });
});

describe("인증", () => {
  it("개발용 사용자가 없으면 401", async () => {
    expect((await call("/me", null)).status).toBe(401);
    expect((await call(`/ledgers/${LA}/home`, null)).status).toBe(401);
  });
  it("localhost가 아니면 개발용 사용자를 인정하지 않는다", async () => {
    expect((await call("/me", "api-u1", "family.example.com")).status).toBe(401);
  });
  it("비활성 사용자·없는 사용자는 401", async () => {
    expect((await call("/me", "api-off")).status).toBe(401);
    expect((await call("/me", "nobody")).status).toBe(401);
  });
  it("/health는 인증 없이 열려 있고 응답은 캐시하지 않는다", async () => {
    const r = await call("/health", null);
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
  });
  it("/me는 내가 ACTIVE 구성원인 장부만 돌려준다", async () => {
    const r = await call<MeResponse>("/me");
    expect(r.status).toBe(200);
    expect(r.body.devAuth).toBe(true);
    expect(r.body.ledgers.map((l) => [l.id, l.role, l.memberId])).toEqual([[LA, "ADMIN", ME]]);
    const r2 = await call<MeResponse>("/me", "api-u2");
    expect(r2.body.ledgers.map((l) => l.id).sort()).toEqual([LA, LB].sort());
  });
});

describe("장부 멤버십", () => {
  it("구성원이 아닌 장부와 없는 장부는 모두 404(존재 여부를 알리지 않음)", async () => {
    for (const p of ["home", "transactions", "inbox", "entries/e1"]) {
      expect((await call(`/ledgers/${LB}/${p}`)).status).toBe(404);
      expect((await call(`/ledgers/nope/${p}`)).status).toBe(404);
    }
  });
  it("다른 장부 경로로 이 장부의 전표를 읽을 수 없다", async () => {
    expect((await call(`/ledgers/${LB}/entries/e1`, "api-u2")).status).toBe(404);
  });
});

describe("홈", () => {
  it("이번 달 지출을 공동·내 개인·다른 구성원·미분류로 나눈다(초안·다른 달 제외)", async () => {
    const r = await call<HomeResponse>(`/ledgers/${LA}/home?month=2026-11`);
    expect(r.status).toBe(200);
    expect(r.body.expense).toEqual({ shared: 10_000, mine: 3_000, othersPersonal: 2_000, unknown: 1_500 });
    const r2 = await call<HomeResponse>(`/ledgers/${LA}/home?month=2026-11`, "api-u2");
    expect(r2.body.expense).toEqual({ shared: 10_000, mine: 2_000, othersPersonal: 3_000, unknown: 1_500 });
  });
  it("잔액은 확정 전표 전체 기준, 부채는 갚을 금액(양수)", async () => {
    const r = await call<HomeResponse>(`/ledgers/${LA}/home?month=2026-11`);
    const bal = Object.fromEntries(r.body.balances.map((b) => [b.name, b.balance]));
    expect(bal).toEqual({ 입출금통장: 50_000, 신용카드: 10_000 + 3_000 + 2_000 + 1_500 + 999 });
    expect(r.body.netAssets.book).toBe(50_000 - 17_499);
  });
  it("최근 거래·검토 건수", async () => {
    const r = await call<HomeResponse>(`/ledgers/${LA}/home?month=2026-11`);
    expect(r.body.recent.map((e) => e.id)).toEqual(["e5", "e4", "e3", "e2", "e1"]);
    expect(r.body.recent[0]!.amount).toBe(50_000);
    expect(r.body.review).toEqual({ draftEntries: 1, reviewSources: 1 });
  });
  it("month 형식이 틀리면 400", async () => {
    expect((await call(`/ledgers/${LA}/home?month=2026-13`)).status).toBe(400);
  });
});

describe("거래 목록", () => {
  const list = (qs: string) => call<TransactionsResponse>(`/ledgers/${LA}/transactions?${qs}`);
  it("기본은 확정 전표, 월·상태로 거른다", async () => {
    expect((await list("month=2026-11")).body.total).toBe(5);
    expect((await list("month=2026-11&status=DRAFT")).body.items.map((e) => e.id)).toEqual(["e6"]);
    expect((await list("status=all")).body.total).toBe(7);
    expect((await list("status=BOGUS")).status).toBe(400);
  });
  it("검색은 제목·상위 계정명까지 찾고 LIKE 특수문자는 글자 그대로", async () => {
    expect((await list("q=식비&month=2026-11")).body.total).toBe(4); // 상위 계정 '식비 > 외식'
    expect((await list("q=50%25")).body.items.map((e) => e.id)).toEqual(["e5"]);
    expect((await list("q=5_%25")).body.total).toBe(0);
  });
  it("페이지 나누기", async () => {
    const p1 = await list("status=all&limit=3");
    const p2 = await list("status=all&limit=3&offset=3");
    expect(p1.body.items).toHaveLength(3);
    expect(new Set([...p1.body.items, ...p2.body.items].map((e) => e.id)).size).toBe(6);
  });
});

describe("전표·검토함", () => {
  it("전표 상세: 분개(상위 계정 포함)와 귀속", async () => {
    const r = await call<EntryDetail>(`/ledgers/${LA}/entries/e2`);
    expect(r.status).toBe(200);
    expect(r.body.lines.map((l) => [l.account, l.debit, l.credit])).toEqual([["식비 > 외식", 3_000, 0], ["신용카드", 0, 3_000]]);
    expect(r.body.allocations).toEqual([{ lineNo: 1, attribution: "PERSONAL", memberId: ME, amount: 3_000 }]);
    expect((await call(`/ledgers/${LA}/entries/none`)).status).toBe(404);
  });
  it("검토함: 확정 안 된 전표와 연결 안 된 확인 필요 원본", async () => {
    const r = await call<InboxResponse>(`/ledgers/${LA}/inbox`);
    expect(r.body.drafts.map((d) => d.id)).toEqual(["e6"]);
    expect(r.body.sources.map((s) => [s.id, s.amount, s.raw.title])).toEqual([["s1", 4_200, "확인할 거래"]]);
  });
});
