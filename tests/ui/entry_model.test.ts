// 입력 화면 상태 ↔ 분개 변환(src/lib/entryModel.ts) 검사: 나눠 입력, 직접 분개, 저장된 초안 불러오기, 계정 사용 가능 여부.
import { describe, expect, it } from "vitest";
import type { AccountOption, EntryDetail, EntryLine } from "../../shared/api";
import { type FormState, buildLines, remainder, stateFromEntry, usableOn } from "../../src/lib/entryModel";

const acct = (id: string, type: AccountOption["type"], o: Partial<AccountOption> = {}): AccountOption => ({
  id, name: id, label: id, type, subtype: "GENERAL", parentId: null, usable: true, postable: true, active: true, nonConsumption: false, openedOn: null, closedOn: null, ...o,
});
const ACCOUNTS = [
  acct("eat", "EXPENSE"), acct("goods", "EXPENSE"), acct("card", "LIABILITY"), acct("bank", "ASSET"),
  acct("salary", "INCOME"), acct("equity", "EQUITY"),
];
const byId = new Map(ACCOUNTS.map((a) => [a.id, a]));

const base: FormState = {
  mode: "expense", date: "2026-11-20", time: null, title: "t", memo: "", correctionReason: "", amount: 0,
  parts: [{ key: 1, accountId: "", attr: "SHARED", amount: 0 }], payFrom: "", incomeAcct: "", depositTo: "", fromAcct: "", toAcct: "", rows: [],
};

describe("지출 나눠 입력", () => {
  it("첫 줄은 남은 금액, 같은 분류는 한 행으로 합치고 귀속은 줄마다", () => {
    const s: FormState = {
      ...base, amount: 30_000, payFrom: "card",
      parts: [
        { key: 1, accountId: "eat", attr: "SHARED", amount: 0 },
        { key: 2, accountId: "goods", attr: "SHARED", amount: 7_000 },
        { key: 3, accountId: "goods", attr: "P:m2", amount: 3_000 },
        { key: 4, accountId: "eat", attr: "SHARED", amount: 1_000 },
      ],
    };
    expect(remainder(s)).toBe(19_000);
    expect(buildLines(s, byId)).toEqual({
      lines: [{ accountId: "eat", debit: 20_000, credit: 0 }, { accountId: "goods", debit: 10_000, credit: 0 }, { accountId: "card", debit: 0, credit: 30_000 }],
      allocations: [
        { lineNo: 1, attribution: "SHARED", memberId: null, amount: 20_000 },
        { lineNo: 2, attribution: "SHARED", memberId: null, amount: 7_000 },
        { lineNo: 2, attribution: "PERSONAL", memberId: "m2", amount: 3_000 },
      ],
    });
  });
  it("나눈 금액이 결제 금액 이상이거나 비어 있으면 안내 문장", () => {
    const s: FormState = { ...base, amount: 10_000, payFrom: "card", parts: [{ key: 1, accountId: "eat", attr: "SHARED", amount: 0 }, { key: 2, accountId: "eat", attr: "UNKNOWN", amount: 10_000 }] };
    expect(buildLines(s, byId)).toEqual({ error: "나눈 금액의 합계가 결제 금액보다 큽니다." });
    expect(buildLines({ ...s, parts: [s.parts[0]!, { ...s.parts[1]!, amount: 0 }] }, byId)).toEqual({ error: "나눈 금액을 입력하세요." });
    expect(buildLines({ ...s, payFrom: "" }, byId)).toEqual({ error: "결제 수단을 고르세요." });
  });
});

describe("직접 분개", () => {
  it("차대가 맞아야 하고, 비용 줄에만 귀속이 붙는다", () => {
    const s: FormState = {
      ...base, mode: "journal",
      rows: [
        { key: 1, accountId: "bank", side: "D", amount: 5_000, attr: "SHARED" },
        { key: 2, accountId: "eat", side: "C", amount: 5_000, attr: "UNKNOWN" },
        { key: 3, accountId: "", side: "D", amount: 0, attr: "SHARED" }, // 빈 줄은 무시
      ],
    };
    expect(buildLines(s, byId)).toEqual({
      lines: [{ accountId: "bank", debit: 5_000, credit: 0 }, { accountId: "eat", debit: 0, credit: 5_000 }],
      allocations: [{ lineNo: 2, attribution: "UNKNOWN", memberId: null, amount: 5_000 }],
    });
    expect(buildLines({ ...s, rows: [s.rows[0]!, { ...s.rows[1]!, amount: 4_000 }] }, byId)).toEqual({ error: "차변과 대변 합계가 1,000원 다릅니다." });
  });
});

describe("저장된 초안 불러오기", () => {
  const line = (lineNo: number, accountId: string, debit: number, credit: number): EntryLine =>
    ({ lineNo, accountId, account: accountId, type: byId.get(accountId)!.type, debit, credit });
  const entry = (lines: EntryLine[], allocations: EntryDetail["allocations"] = []): EntryDetail => ({
    id: "e", date: "2026-11-20", time: "09:30", title: "제목", status: "DRAFT", kind: "NORMAL", origin: "IMPORT",
    amount: lines.reduce((n, l) => n + l.debit, 0), lines, memo: null, correctionReason: null, createdByMe: true,
    reversesEntryId: null, reversedBy: null, allocations, sources: [], closed: false, recurring: null,
  });
  const roundTrip = (e: EntryDetail) => {
    const s = stateFromEntry(e, base);
    const b = buildLines(s, byId);
    return { mode: s.mode, time: s.time, b };
  };

  it("지출(나눠 입력)·수입·이체 모양은 그 탭으로, 그 밖은 분개 탭으로 열리고 저장하면 같은 분개가 된다", () => {
    const expense = entry([line(1, "eat", 8_000, 0), line(2, "goods", 2_000, 0), line(3, "card", 0, 10_000)], [
      { lineNo: 1, attribution: "SHARED", memberId: null, amount: 6_000 },
      { lineNo: 1, attribution: "PERSONAL", memberId: "m1", amount: 2_000 },
      { lineNo: 2, attribution: "UNKNOWN", memberId: null, amount: 2_000 },
    ]);
    const r = roundTrip(expense);
    expect([r.mode, r.time]).toEqual(["expense", "09:30"]);
    expect(r.b).toEqual({
      lines: [{ accountId: "eat", debit: 8_000, credit: 0 }, { accountId: "goods", debit: 2_000, credit: 0 }, { accountId: "card", debit: 0, credit: 10_000 }],
      allocations: expense.allocations,
    });

    expect(roundTrip(entry([line(1, "bank", 100, 0), line(2, "salary", 0, 100)])).mode).toBe("income");
    expect(roundTrip(entry([line(1, "card", 100, 0), line(2, "bank", 0, 100)])).mode).toBe("transfer");

    // 수입 계정이 차변(마이너스 수입)·시작 잔액·환불은 분개 탭
    for (const lines of [[line(1, "salary", 100, 0), line(2, "bank", 0, 100)], [line(1, "bank", 100, 0), line(2, "equity", 0, 100)]]) {
      const x = roundTrip(entry(lines));
      expect(x.mode).toBe("journal");
      expect(x.b).toEqual({ lines: lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit })), allocations: [] });
    }
    const refund = entry([line(1, "bank", 300, 0), line(2, "eat", 0, 300)], [{ lineNo: 2, attribution: "SHARED", memberId: null, amount: 300 }]);
    expect(roundTrip(refund).b).toEqual({ lines: [{ accountId: "bank", debit: 300, credit: 0 }, { accountId: "eat", debit: 0, credit: 300 }], allocations: refund.allocations });
  });
});

describe("계정 사용 가능 여부(확정 트리거와 같은 규칙)", () => {
  const closed = acct("old", "ASSET", { active: false, closedOn: "2020-01-01" });
  it("상위 계정·개설 전·해지 후는 안 되고, 해지 계정은 가져온 거래의 해지일 이전만", () => {
    expect(usableOn(acct("p", "EXPENSE", { postable: false }), "2026-01-01", "MANUAL")).toBe(false);
    expect(usableOn(acct("n", "ASSET", { openedOn: "2026-02-01" }), "2026-01-31", "MANUAL")).toBe(false);
    expect(usableOn(closed, "2019-12-31", "MANUAL")).toBe(false);
    expect(usableOn(closed, "2019-12-31", "IMPORT")).toBe(true);
    expect(usableOn(closed, "2020-01-02", "IMPORT")).toBe(false);
  });
});
