// 보고서 집계(src/lib/reportModel.ts): 통계청 가계동향 틀, 분류표, 지출 귀속 순서.
import { describe, expect, it } from "vitest";
import type { ReportResponse } from "../../shared/api";
import { attributionParts, categoryTable, grandTotals, summarize, totalsBy } from "../../src/lib/reportModel";

const r: ReportResponse = {
  from: "2025-12", to: "2026-01", months: ["2025-12", "2026-01"],
  accounts: [
    { id: "salary", name: "급여", parentId: null, type: "INCOME", nonConsumption: false },
    { id: "house", name: "주거", parentId: null, type: "EXPENSE", nonConsumption: false },
    { id: "fee", name: "관리비", parentId: "house", type: "EXPENSE", nonConsumption: false },
    { id: "interest", name: "대출이자", parentId: "house", type: "EXPENSE", nonConsumption: true },
    { id: "misc", name: "미분류", parentId: null, type: "EXPENSE", nonConsumption: false },
  ],
  flows: [
    { month: "2025-12", accountId: "salary", amount: 1_000 },
    { month: "2025-12", accountId: "fee", amount: 300 },
    { month: "2026-01", accountId: "interest", amount: 200 },
    { month: "2026-01", accountId: "misc", amount: 100 },
    { month: "2026-01", accountId: "fee", amount: -50 }, // 환불
  ],
  attribution: [
    { month: "2025-12", attribution: "UNKNOWN", memberId: null, amount: 300 },
    { month: "2026-01", attribution: "PERSONAL", memberId: "other", amount: 40 },
    { month: "2026-01", attribution: "SHARED", memberId: null, amount: 60 },
    { month: "2026-01", attribution: "PERSONAL", memberId: "me", amount: 10 },
  ],
  members: [{ id: "me", name: "나", role: "ADMIN", isMe: true }, { id: "other", name: "배우자", role: "MEMBER", isMe: false }],
  netAssets: [], balanceSheet: [], asOf: "2026-01-31", unvaluedInsurance: 0, pending: { drafts: 0, reviewSources: 0 }, classified: true,
};

describe("보고서 집계", () => {
  it("처분가능소득 = 수입 − 비소비지출, 흑자액 = 처분가능소득 − 소비지출(환불은 지출에서 뺀다)", () => {
    const t = grandTotals(r);
    expect(t).toEqual({ income: 1_000, consumption: 350, nonConsumption: 200 });
    expect(summarize(t)).toMatchObject({ disposable: 800, surplus: 450, propensity: 350 / 800 });
    expect(summarize({ income: 0, consumption: 10, nonConsumption: 0 }).propensity).toBeNull();
  });
  it("월별·연별 묶음", () => {
    expect(totalsBy(r, "month").map((x) => [x.key, x.totals.consumption])).toEqual([["2025-12", 300], ["2026-01", 50]]);
    expect(totalsBy(r, "year").map((x) => x.key)).toEqual(["2025", "2026"]);
  });
  it("하위 계정이 소비·비소비로 섞인 상위 계정은 양쪽에 나온다", () => {
    const t = categoryTable(r);
    expect(t.consumption.map((x) => [x.name, x.amount, x.children.map((c) => c.name)])).toEqual([["주거", 250, ["관리비"]], ["미분류", 100, []]]);
    expect(t.nonConsumption.map((x) => [x.name, x.amount])).toEqual([["주거", 200]]);
    expect(t.income.map((x) => [x.name, x.amount])).toEqual([["급여", 1_000]]);
  });
  it("귀속은 공동·내 개인·다른 구성원·미분류 순", () => {
    expect(attributionParts(r).map((p) => [p.label, p.amount])).toEqual([["공동", 60], ["내 개인", 10], ["배우자 개인", 40], ["미분류", 300]]);
  });
});

describe("parseWon", () => {
  it("쉼표·원·공백을 허용하고 정수만 받는다", async () => {
    const { parseWon } = await import("../../src/lib/format");
    expect([parseWon("1,234,000"), parseWon("-5000"), parseWon(" 300원"), parseWon("0")]).toEqual([1_234_000, -5000, 300, 0]);
    expect([parseWon(""), parseWon("1.5"), parseWon("abc"), parseWon("1e5")]).toEqual([null, null, null, null]);
  });
});
