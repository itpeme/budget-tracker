// 쓰기 API 검사: 거래 입력, 초안 수정·확정·삭제, 취소 전표, 입력 검증, 권한, 감사 기록. 가상 데이터만 쓴다.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { AccountsResponse, ApiError, CreateEntryRequest, EntryDetail, HomeResponse, UpdateEntryRequest, WriteResult } from "../../shared/api";
import app from "../../worker/index";
import { DAY, ago, ins, scalar, stamp, update } from "../schema/helpers";

const L = "w-ledger";
const ADMIN = "w-admin", MEMBER = "w-member";
const ME = `bootstrap:${L}`, OTHER = "invite:w-iv";

async function call<T = unknown>(method: string, path: string, body?: unknown, user = ADMIN, headers: Record<string, string> = {}) {
  const init: RequestInit = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] ??= "application/json";
  }
  const res = await app.fetch(new Request(`http://localhost/api/ledgers/${L}${path}`, init), { ...env, DEV_AUTH_USER_ID: user } as Env);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

/** 지출: 외식 ← 카드 */
const expense = (amount: number, o: Partial<CreateEntryRequest> & { attribution?: "SHARED" | "PERSONAL" | "UNKNOWN"; member?: string } = {}): CreateEntryRequest => ({
  date: "2026-11-20",
  title: "저녁",
  lines: [{ accountId: "w-eat", debit: amount, credit: 0 }, { accountId: "w-card", debit: 0, credit: amount }],
  allocations: [{ lineNo: 1, attribution: o.attribution ?? "SHARED", memberId: o.member ?? null, amount }],
  post: true,
  ...o,
});
const home = async (user = ADMIN) => (await call<HomeResponse>("GET", "/home?month=2026-11", undefined, user)).body;
const cardBalance = async () => (await home()).balances.find((b) => b.accountId === "w-card")!.balance;

beforeAll(async () => {
  for (const u of [ADMIN, MEMBER]) await ins("users", { id: u, display_name: u === ADMIN ? "관리자" : "구성원" });
  await ins("ledgers", { id: L, name: "쓰기 시험", kind: "SHARED", created_by: ADMIN });
  const d = ago(1000);
  await ins("invitations", { id: "w-iv", ledger_id: L, token_hash: "b".repeat(64), created_by: ADMIN, created_at: stamp(d), expires_at: stamp(new Date(d.getTime() + 7 * DAY)) });
  await update("invitations", "w-iv", { consumed_by: MEMBER, consumed_at: stamp() });
  await update("ledger_members", OTHER, { status: "ACTIVE", approved_by: ADMIN, approved_at: stamp() });
  const acct = (id: string, name: string, type: string, kw: Record<string, string | number> = {}) => ins("accounts", { id, ledger_id: L, code: id, name, type, ...kw });
  await acct("w-bank", "통장", "ASSET", { subtype: "BANK" });
  await acct("w-card", "카드", "LIABILITY", { subtype: "CARD_PAYABLE" });
  await acct("w-food", "식비", "EXPENSE", { is_postable: 0 });
  await acct("w-eat", "외식", "EXPENSE", { parent_id: "w-food" });
  await acct("w-goods", "생활용품", "EXPENSE");
  await acct("w-equity", "시작 잔액", "EQUITY");
  await acct("w-old", "옛 통장", "ASSET", { status: "CLOSED", closed_on: "2020-01-01" });
});

describe("계정·구성원 목록", () => {
  it("입력 화면용 계정과 활성 구성원", async () => {
    const r = await call<AccountsResponse>("GET", "/accounts");
    expect(r.status).toBe(200);
    const byId = Object.fromEntries(r.body.accounts.map((a) => [a.id, a]));
    expect(byId["w-eat"]).toMatchObject({ label: "식비 > 외식", usable: true });
    expect(byId["w-food"]!.usable).toBe(false);
    expect(byId["w-old"]!.usable).toBe(false);
    expect([byId["w-old"]!.postable, byId["w-old"]!.active, byId["w-food"]!.postable]).toEqual([true, false, false]);
    expect(r.body.members.map((m) => [m.id, m.isMe]).sort()).toEqual([[ME, true], [OTHER, false]].sort());
  });
});

describe("거래 입력", () => {
  it("저장과 동시에 확정하면 집계·잔액에 바로 반영되고 감사 기록이 남는다", async () => {
    const before = await home();
    const r = await call<WriteResult>("POST", "/entries", expense(12_000));
    expect(r.status).toBe(201);
    expect(r.body.status).toBe("POSTED");
    const after = await home();
    expect(after.expense.shared - before.expense.shared).toBe(12_000);
    expect(await scalar("SELECT group_concat(action) FROM (SELECT action FROM audit_logs WHERE entity_id=? ORDER BY rowid)", r.body.id)).toBe("ENTRY_CREATE,ENTRY_POST");
  });
  it("개인 지출은 해당 구성원의 '내 개인 지출'로 잡힌다", async () => {
    await call("POST", "/entries", expense(3_000, { attribution: "PERSONAL", member: OTHER }), MEMBER);
    expect((await home(MEMBER)).expense.mine).toBe(3_000);
    expect((await home(ADMIN)).expense.othersPersonal).toBe(3_000);
  });
  it("공동·개인으로 나눠 입력할 수 있다", async () => {
    const e = expense(10_000);
    e.allocations = [{ lineNo: 1, attribution: "SHARED", amount: 8_000 }, { lineNo: 1, attribution: "PERSONAL", memberId: ME, amount: 2_000 }];
    const r = await call<WriteResult>("POST", "/entries", e);
    expect(r.status).toBe(201);
    const d = await call<EntryDetail>("GET", `/entries/${r.body.id}`);
    expect(d.body.allocations.map((a) => [a.attribution, a.amount]).sort()).toEqual([["PERSONAL", 2_000], ["SHARED", 8_000]]);
  });
  it("초안으로 저장하면 집계에서 빠지고 검토 건수에 잡힌다", async () => {
    const before = await home();
    const r = await call<WriteResult>("POST", "/entries", expense(500, { post: false }));
    expect(r.body.status).toBe("DRAFT");
    const after = await home();
    expect(after.expense).toEqual(before.expense);
    expect(after.review.draftEntries).toBe(before.review.draftEntries + 1);
  });
  it("미래 날짜는 확정이 거절되고 아무것도 저장되지 않는다(초안은 가능)", async () => {
    const n = await scalar("SELECT count(*) FROM journal_entries WHERE ledger_id=?", L);
    const r = await call<ApiError>("POST", "/entries", expense(1_000, { date: "2999-01-01" }));
    expect(r.status).toBe(422);
    expect(r.body.message).toContain("오늘 이후");
    expect(await scalar("SELECT count(*) FROM journal_entries WHERE ledger_id=?", L)).toBe(n);
    expect((await call("POST", "/entries", expense(1_000, { date: "2999-01-01", post: false }))).status).toBe(201);
  });
  it("해지된 계정으로는 확정할 수 없다", async () => {
    const r = await call<ApiError>("POST", "/entries", {
      ...expense(1_000), lines: [{ accountId: "w-bank", debit: 1_000, credit: 0 }, { accountId: "w-old", debit: 0, credit: 1_000 }], allocations: [],
    });
    expect([r.status, r.body.error]).toEqual([422, "rejected"]);
  });
});

describe("입력 검증(400)", () => {
  const bad = async (patch: Partial<CreateEntryRequest>, expectText: string) => {
    const r = await call<ApiError>("POST", "/entries", { ...expense(1_000), ...patch });
    expect(r.status).toBe(400);
    expect(r.body.message).toContain(expectText);
  };
  it("차대 불일치·한 줄·0원·음수·소수", async () => {
    await bad({ lines: [{ accountId: "w-eat", debit: 1_000, credit: 0 }, { accountId: "w-card", debit: 0, credit: 900 }] }, "합계");
    await bad({ lines: [{ accountId: "w-eat", debit: 1_000, credit: 0 }] }, "두 줄");
    await bad({ lines: [{ accountId: "w-eat", debit: 0, credit: 0 }, { accountId: "w-card", debit: 0, credit: 0 }] }, "금액");
    await bad({ lines: [{ accountId: "w-eat", debit: -5, credit: 0 }, { accountId: "w-card", debit: 0, credit: -5 }] }, "금액");
    await bad({ lines: [{ accountId: "w-eat", debit: 1.5, credit: 0 }, { accountId: "w-card", debit: 0, credit: 1.5 }] }, "금액");
  });
  it("다른 장부 계정·상위 계정", async () => {
    await bad({ lines: [{ accountId: "elsewhere", debit: 1_000, credit: 0 }, { accountId: "w-card", debit: 0, credit: 1_000 }] }, "없는 계정");
    await bad({ lines: [{ accountId: "w-food", debit: 1_000, credit: 0 }, { accountId: "w-card", debit: 0, credit: 1_000 }] }, "상위 계정");
  });
  it("지출 귀속 누락·금액 불일치·구성원 아닌 사람·비용 아닌 줄", async () => {
    await bad({ allocations: [] }, "공동·개인·미분류");
    await bad({ allocations: [{ lineNo: 1, attribution: "SHARED", amount: 999 }] }, "공동·개인·미분류");
    await bad({ allocations: [{ lineNo: 1, attribution: "PERSONAL", memberId: "bootstrap:other", amount: 1_000 }] }, "구성원");
    await bad({ allocations: [{ lineNo: 1, attribution: "SHARED", amount: 1_000 }, { lineNo: 2, attribution: "SHARED", amount: 1_000 }] }, "비용 계정");
  });
  it("날짜·내용", async () => {
    await bad({ date: "2026-02-30" }, "날짜");
    await bad({ title: "  " }, "내용");
  });
  it("JSON이 아니거나 다른 출처에서 온 요청은 받지 않는다", async () => {
    expect((await call("POST", "/entries", expense(1_000), ADMIN, { "Content-Type": "text/plain" })).status).toBe(400);
    expect((await call("POST", "/entries", expense(1_000), ADMIN, { Origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("초안 확정·삭제", () => {
  it("구성원은 자기 초안을 확정할 수 있고, 남의 초안은 관리자만 확정한다", async () => {
    const mine = (await call<WriteResult>("POST", "/entries", expense(700, { post: false }), MEMBER)).body.id;
    expect((await call("POST", `/entries/${mine}/post`, {}, MEMBER)).status).toBe(200);
    expect((await call("POST", `/entries/${mine}/post`, {}, MEMBER)).status).toBe(409);

    const admins = (await call<WriteResult>("POST", "/entries", expense(800, { post: false }))).body.id;
    const r = await call<ApiError>("POST", `/entries/${admins}/post`, {}, MEMBER);
    expect([r.status, r.body.message]).toEqual([422, "다른 사람이 만든 초안은 관리자만 확정할 수 있습니다."]);
    const other = (await call<WriteResult>("POST", "/entries", expense(900, { post: false }), MEMBER)).body.id;
    expect((await call("POST", `/entries/${other}/post`, {})).status).toBe(200);
  });
  it("직접 입력한 초안은 삭제할 수 있고 확정 전표는 삭제할 수 없다", async () => {
    const id = (await call<WriteResult>("POST", "/entries", expense(600, { post: false }), MEMBER)).body.id;
    expect((await call("DELETE", `/entries/${id}`, undefined, ADMIN)).status).toBe(204);
    expect((await call("GET", `/entries/${id}`)).status).toBe(404);
    expect(await scalar("SELECT count(*) FROM journal_lines WHERE ledger_id=? AND entry_id=?", L, id)).toBe(0);
    expect(await scalar("SELECT action FROM audit_logs WHERE entity_id=? AND action='ENTRY_DELETE'", id)).toBe("ENTRY_DELETE");

    const posted = (await call<WriteResult>("POST", "/entries", expense(600))).body.id;
    expect((await call("DELETE", `/entries/${posted}`)).status).toBe(409);
    const others = (await call<WriteResult>("POST", "/entries", expense(600, { post: false }))).body.id;
    expect((await call("DELETE", `/entries/${others}`, undefined, MEMBER)).status).toBe(403);
  });
});

describe("확정 전표 취소", () => {
  it("관리자가 취소하면 반대 전표가 확정되어 잔액·집계가 원래대로 돌아온다", async () => {
    const orig = (await call<WriteResult>("POST", "/entries", expense(4_000, { attribution: "PERSONAL", member: ME }))).body.id;
    const [card, mine] = [await cardBalance(), (await home()).expense.mine];
    const r = await call<WriteResult>("POST", `/entries/${orig}/reverse`, { date: "2026-11-21", reason: "중복 입력" });
    expect(r.status).toBe(201);
    expect(await cardBalance()).toBe(card - 4_000);
    expect((await home()).expense.mine).toBe(mine - 4_000);

    const d = await call<EntryDetail>("GET", `/entries/${orig}`);
    expect(d.body.reversedBy).toEqual({ id: r.body.id, status: "POSTED" });
    const rd = await call<EntryDetail>("GET", `/entries/${r.body.id}`);
    expect([rd.body.kind, rd.body.reversesEntryId, rd.body.correctionReason]).toEqual(["REVERSAL", orig, "중복 입력"]);
    expect(rd.body.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([["w-eat", 0, 4_000], ["w-card", 4_000, 0]]);
  });
  it("두 번 취소·취소 전표 취소·원거래보다 이른 날짜·구성원의 취소는 거절", async () => {
    const orig = (await call<WriteResult>("POST", "/entries", expense(1_100))).body.id;
    expect((await call("POST", `/entries/${orig}/reverse`, { date: "2026-11-21", reason: "x" }, MEMBER)).status).toBe(403);
    expect((await call("POST", `/entries/${orig}/reverse`, { date: "2026-11-19", reason: "x" })).status).toBe(400);
    expect((await call("POST", `/entries/${orig}/reverse`, { date: "2026-11-21", reason: " " })).status).toBe(400);
    const rev = (await call<WriteResult>("POST", `/entries/${orig}/reverse`, { date: "2026-11-21", reason: "x" })).body.id;
    expect((await call("POST", `/entries/${orig}/reverse`, { date: "2026-11-22", reason: "x" })).status).toBe(409);
    expect((await call("POST", `/entries/${rev}/reverse`, { date: "2026-11-22", reason: "x" })).status).toBe(409);
  });
});

describe("초안 수정", () => {
  const put = (id: string, req: Partial<UpdateEntryRequest>, user = ADMIN) => call<WriteResult & ApiError>("PUT", `/entries/${id}`, req, user);
  const detail = async (id: string) => (await call<EntryDetail>("GET", `/entries/${id}`)).body;
  /** 마트 결제 3만원을 외식(공동 2만)·생활용품(공동 7천 + 구성원 개인 3천)으로 나눔 */
  const split = (o: Partial<UpdateEntryRequest> = {}): UpdateEntryRequest => ({
    date: "2026-11-22", title: "마트", memo: "나눠 입력", post: false,
    lines: [{ accountId: "w-eat", debit: 20_000, credit: 0 }, { accountId: "w-goods", debit: 10_000, credit: 0 }, { accountId: "w-card", debit: 0, credit: 30_000 }],
    allocations: [
      { lineNo: 1, attribution: "SHARED", amount: 20_000 },
      { lineNo: 2, attribution: "SHARED", amount: 7_000 },
      { lineNo: 2, attribution: "PERSONAL", memberId: OTHER, amount: 3_000 },
    ],
    ...o,
  });

  it("자기 초안의 금액·분류·귀속을 바꾸고, 바뀌기 전 내용이 감사 기록에 남는다", async () => {
    const id = (await call<WriteResult>("POST", "/entries", expense(25_000, { post: false }), MEMBER)).body.id;
    const r = await put(id, split(), MEMBER);
    expect([r.status, r.body.status]).toEqual([200, "DRAFT"]);
    const d = await detail(id);
    expect([d.date, d.title, d.memo, d.amount]).toEqual(["2026-11-22", "마트", "나눠 입력", 30_000]);
    expect(d.lines.map((l) => [l.lineNo, l.accountId, l.debit, l.credit])).toEqual([[1, "w-eat", 20_000, 0], [2, "w-goods", 10_000, 0], [3, "w-card", 0, 30_000]]);
    expect(d.allocations).toEqual([
      { lineNo: 1, attribution: "SHARED", memberId: null, amount: 20_000 },
      { lineNo: 2, attribution: "SHARED", memberId: null, amount: 7_000 },
      { lineNo: 2, attribution: "PERSONAL", memberId: OTHER, amount: 3_000 },
    ]);
    const before = JSON.parse(String(await scalar("SELECT before_json FROM audit_logs WHERE entity_id=? AND action='ENTRY_UPDATE'", id)));
    expect(before).toMatchObject({ date: "2026-11-20", title: "저녁", lines: [{ accountId: "w-eat", debit: 25_000 }, { accountId: "w-card", credit: 25_000 }] });
    expect(await scalar("SELECT count(*) FROM journal_lines WHERE ledger_id=? AND entry_id=?", L, id)).toBe(3);
  });
  it("고치면서 바로 확정하면 잔액·집계에 고친 금액이 반영된다", async () => {
    const id = (await call<WriteResult>("POST", "/entries", expense(1_000, { post: false }))).body.id;
    const [card, h] = [await cardBalance(), await home()];
    const r = await put(id, split({ post: true }));
    expect([r.status, r.body.status]).toEqual([200, "POSTED"]);
    expect(await cardBalance()).toBe(card + 30_000);
    const after = await home();
    expect(after.expense.shared - h.expense.shared).toBe(27_000);
    expect(after.expense.othersPersonal - h.expense.othersPersonal).toBe(3_000);
    expect(await scalar("SELECT group_concat(action) FROM (SELECT action FROM audit_logs WHERE entity_id=? ORDER BY rowid)", id)).toBe("ENTRY_CREATE,ENTRY_UPDATE,ENTRY_POST");
    // 확정된 뒤에는 고칠 수 없다
    expect((await put(id, split())).status).toBe(409);
  });
  it("확정에 실패하면 수정도 저장되지 않는다", async () => {
    const id = (await call<WriteResult>("POST", "/entries", expense(1_000, { post: false }))).body.id;
    const r = await put(id, split({ date: "2999-01-01", post: true }));
    expect([r.status, r.body.message]).toEqual([422, "오늘 이후 날짜의 거래는 확정할 수 없습니다. 초안으로 저장해 두세요."]);
    const d = await detail(id);
    expect([d.status, d.date, d.amount, d.lines.length]).toEqual(["DRAFT", "2026-11-20", 1_000, 2]);
  });
  it("남의 초안은 관리자만 고치고, 입력 검증은 새 입력과 같다", async () => {
    const admins = (await call<WriteResult>("POST", "/entries", expense(1_000, { post: false }))).body.id;
    expect((await put(admins, split(), MEMBER)).status).toBe(403);
    const members = (await call<WriteResult>("POST", "/entries", expense(1_000, { post: false }), MEMBER)).body.id;
    expect((await put(members, split())).status).toBe(200);
    const bad = await put(members, split({ allocations: [{ lineNo: 1, attribution: "SHARED", amount: 20_000 }] }));
    expect([bad.status, bad.body.message]).toEqual([400, "비용마다 공동·개인·미분류 중 하나를 정하고, 나눈 금액의 합계를 비용 금액과 맞추세요."]);
    expect((await put("no-such-entry", split())).status).toBe(404);
  });
  it("이전 조정 초안: 관리자만 금액을 고치고, 사유는 생략하면 그대로·비우면 거절, 원본 없는 시스템 초안은 관리자가 삭제", async () => {
    const id = "w-adj";
    await ins("journal_entries", { id, ledger_id: L, transaction_date: "2026-11-20", title: "카드대금 일괄 결제 후보", entry_kind: "MIGRATION_ADJUSTMENT", origin: "SYSTEM", created_by: ADMIN, correction_reason: "이전 조정" });
    await ins("journal_lines", { id: "w-adj-1", ledger_id: L, entry_id: id, account_id: "w-card", line_no: 1, debit_minor: 50_000 });
    await ins("journal_lines", { id: "w-adj-2", ledger_id: L, entry_id: id, account_id: "w-bank", line_no: 2, credit_minor: 50_000 });
    const req = (amount: number, o: Partial<UpdateEntryRequest> = {}): UpdateEntryRequest => ({
      date: "2026-11-20", title: "카드대금 일괄 결제 후보", post: false, allocations: [],
      lines: [{ accountId: "w-card", debit: amount, credit: 0 }, { accountId: "w-bank", debit: 0, credit: amount }], ...o,
    });
    expect((await put(id, req(30_000), MEMBER)).status).toBe(403);
    expect((await put(id, req(30_000))).status).toBe(200);
    expect([(await detail(id)).amount, (await detail(id)).kind, (await detail(id)).correctionReason]).toEqual([30_000, "MIGRATION_ADJUSTMENT", "이전 조정"]);
    expect((await put(id, req(30_000, { correctionReason: " " }))).status).toBe(400);
    expect((await put(id, req(30_000, { correctionReason: "미결제액 2만원 차감" }))).status).toBe(200);
    expect((await detail(id)).correctionReason).toBe("미결제액 2만원 차감");

    expect((await call("DELETE", `/entries/${id}`, undefined, MEMBER)).status).toBe(403);
    expect((await call("DELETE", `/entries/${id}`)).status).toBe(204);
    expect(JSON.parse(String(await scalar("SELECT before_json FROM audit_logs WHERE entity_id=? AND action='ENTRY_DELETE'", id)))).toMatchObject({ kind: "MIGRATION_ADJUSTMENT", lines: [{ debit: 30_000 }, { credit: 30_000 }] });
  });
  it("가져온 초안은 원본과 연결된 채로 고쳐 확정하고, 구성원의 삭제는 거절한다", async () => {
    const id = "w-imp";
    await ins("journal_entries", { id, ledger_id: L, transaction_date: "2026-11-10", title: "옮겨 온 거래", entry_kind: "NORMAL", origin: "IMPORT", created_by: ADMIN });
    await ins("journal_lines", { id: "w-imp-1", ledger_id: L, entry_id: id, account_id: "w-bank", line_no: 1, debit_minor: 9_000 });
    await ins("journal_lines", { id: "w-imp-2", ledger_id: L, entry_id: id, account_id: "w-old", line_no: 2, credit_minor: 9_000 });
    await ins("source_transactions", { id: "w-src", ledger_id: L, source_type: "SMS", transaction_date: "2026-11-10", raw_amount_minor: 9_000, payment_mode: "DEBIT", raw_payload_json: "{}", review_status: "REVIEW" });
    await ins("journal_source_links", { id: "w-link", ledger_id: L, journal_entry_id: id, source_transaction_id: "w-src" });

    expect((await call("DELETE", `/entries/${id}`, undefined, MEMBER)).status).toBe(403);
    // 해지된 계정이 그대로 있으면 확정이 거절되고, 아무것도 바뀌지 않는다
    const keep = await put(id, { date: "2026-11-10", title: "옮겨 온 거래", post: true, allocations: [],
      lines: [{ accountId: "w-bank", debit: 9_000, credit: 0 }, { accountId: "w-old", debit: 0, credit: 9_000 }] });
    expect(keep.status).toBe(422);
    const r = await put(id, { date: "2026-11-10", title: "옮겨 온 거래(수정)", post: true, allocations: [{ lineNo: 1, attribution: "UNKNOWN", amount: 9_000 }],
      lines: [{ accountId: "w-goods", debit: 9_000, credit: 0 }, { accountId: "w-bank", debit: 0, credit: 9_000 }] });
    expect([r.status, r.body.status]).toEqual([200, "POSTED"]);
    const d = await detail(id);
    expect([d.origin, d.sources.map((s) => s.id)]).toEqual(["IMPORT", ["w-src"]]);
    expect(await scalar("SELECT review_status FROM source_transactions WHERE id='w-src'")).toBe("LINKED");
  });
  it("관리자가 가져온 초안을 삭제하면 원본은 남기고 '무시'로 바꾼다", async () => {
    const id = "w-imp2";
    await ins("journal_entries", { id, ledger_id: L, transaction_date: "2026-11-11", title: "중복", entry_kind: "NORMAL", origin: "IMPORT", created_by: ADMIN });
    await ins("journal_lines", { id: "w-imp2-1", ledger_id: L, entry_id: id, account_id: "w-bank", line_no: 1, debit_minor: 5_000 });
    await ins("journal_lines", { id: "w-imp2-2", ledger_id: L, entry_id: id, account_id: "w-equity", line_no: 2, credit_minor: 5_000 });
    await ins("source_transactions", { id: "w-src2", ledger_id: L, source_type: "SMS", transaction_date: "2026-11-11", raw_amount_minor: 5_000, payment_mode: "DEBIT", raw_payload_json: "{}", review_status: "LINKED" });
    await ins("journal_source_links", { id: "w-link2", ledger_id: L, journal_entry_id: id, source_transaction_id: "w-src2" });
    expect((await call("DELETE", `/entries/${id}`)).status).toBe(204);
    expect(await scalar("SELECT review_status FROM source_transactions WHERE id='w-src2'")).toBe("IGNORED");
    expect(await scalar("SELECT count(*) FROM journal_source_links WHERE id='w-link2'")).toBe(0);
    expect(JSON.parse(String(await scalar("SELECT after_json FROM audit_logs WHERE entity_id=? AND action='ENTRY_DELETE'", id)))).toMatchObject({ ignoredSources: ["w-src2"] });
  });
  it("취소 전표·특수 전표 권한", async () => {
    const orig = (await call<WriteResult>("POST", "/entries", expense(2_000))).body.id;
    const rev = (await call<WriteResult>("POST", `/entries/${orig}/reverse`, { date: "2026-11-21", reason: "x" })).body.id;
    expect((await put(rev, split())).status).toBe(409);
    await ins("journal_entries", { id: "w-open", ledger_id: L, transaction_date: "2026-01-01", title: "시작 잔액", entry_kind: "OPENING", origin: "SYSTEM", created_by: ADMIN });
    const open = { date: "2026-01-01", title: "시작 잔액", post: false, allocations: [],
      lines: [{ accountId: "w-bank", debit: 100, credit: 0 }, { accountId: "w-equity", debit: 0, credit: 100 }] };
    expect((await put("w-open", open, MEMBER)).status).toBe(403);
    expect((await put("w-open", open)).status).toBe(200);
  });
});
