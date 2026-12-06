// 보고서 응답 → 화면용 집계. 통계청 가계동향 틀: 처분가능소득 = 수입 − 비소비지출, 흑자액 = 처분가능소득 − 소비지출.
import type { ReportAccount, ReportResponse } from "../../shared/api";

export interface PeriodTotals {
  income: number;
  consumption: number;
  nonConsumption: number;
}

export interface Summary extends PeriodTotals {
  disposable: number;
  surplus: number;
  /** 평균소비성향(소비지출 ÷ 처분가능소득), 처분가능소득이 0 이하면 null */
  propensity: number | null;
}

export function summarize(t: PeriodTotals): Summary {
  const disposable = t.income - t.nonConsumption;
  return { ...t, disposable, surplus: disposable - t.consumption, propensity: disposable > 0 ? t.consumption / disposable : null };
}

/** 기간 묶음(월, 또는 기간이 길면 연)별 합계 */
export function totalsBy(r: ReportResponse, unit: "month" | "year"): { key: string; totals: PeriodTotals }[] {
  const acct = new Map(r.accounts.map((a) => [a.id, a]));
  const keys = [...new Set(r.months.map((m) => (unit === "year" ? m.slice(0, 4) : m)))];
  const out = new Map(keys.map((k) => [k, { income: 0, consumption: 0, nonConsumption: 0 }]));
  for (const f of r.flows) {
    const a = acct.get(f.accountId);
    const t = out.get(unit === "year" ? f.month.slice(0, 4) : f.month);
    if (!a || !t) continue;
    if (a.type === "INCOME") t.income += f.amount;
    else if (a.nonConsumption) t.nonConsumption += f.amount;
    else t.consumption += f.amount;
  }
  return keys.map((key) => ({ key, totals: out.get(key)! }));
}

export function grandTotals(r: ReportResponse): PeriodTotals {
  return totalsBy(r, "month").reduce(
    (s, { totals: t }) => ({ income: s.income + t.income, consumption: s.consumption + t.consumption, nonConsumption: s.nonConsumption + t.nonConsumption }),
    { income: 0, consumption: 0, nonConsumption: 0 },
  );
}

export interface CategoryRow {
  id: string;
  name: string;
  amount: number;
  children: { id: string; name: string; amount: number }[];
}

/** 수입·소비지출·비소비지출별로 상위 계정 → 하위 계정 금액(큰 순). 하위가 섞여 있으면 상위 계정이 양쪽에 나온다. */
export function categoryTable(r: ReportResponse): { income: CategoryRow[]; consumption: CategoryRow[]; nonConsumption: CategoryRow[] } {
  const acct = new Map(r.accounts.map((a) => [a.id, a]));
  const byLeaf = new Map<string, number>();
  for (const f of r.flows) byLeaf.set(f.accountId, (byLeaf.get(f.accountId) ?? 0) + f.amount);

  const sections = { income: new Map<string, CategoryRow>(), consumption: new Map<string, CategoryRow>(), nonConsumption: new Map<string, CategoryRow>() };
  for (const [id, amount] of byLeaf) {
    const a = acct.get(id);
    if (!a || amount === 0) continue;
    const section = a.type === "INCOME" ? sections.income : a.nonConsumption ? sections.nonConsumption : sections.consumption;
    const top: ReportAccount = (a.parentId && acct.get(a.parentId)) || a;
    const row = section.get(top.id) ?? { id: top.id, name: top.name, amount: 0, children: [] };
    row.amount += amount;
    if (top.id !== a.id) row.children.push({ id: a.id, name: a.name, amount });
    section.set(top.id, row);
  }
  const sorted = (m: Map<string, CategoryRow>) =>
    [...m.values()].map((r) => ({ ...r, children: r.children.sort((x, y) => y.amount - x.amount) })).sort((x, y) => y.amount - x.amount);
  return { income: sorted(sections.income), consumption: sorted(sections.consumption), nonConsumption: sorted(sections.nonConsumption) };
}

export interface AttributionPart {
  key: string;
  label: string;
  amount: number;
}

/** 공동 · 내 개인 · 다른 구성원 개인 · 미분류 (이 순서, 0원은 빠짐) */
export function attributionParts(r: ReportResponse): AttributionPart[] {
  const total = new Map<string, number>();
  for (const x of r.attribution) {
    const key = x.attribution === "PERSONAL" ? `P:${x.memberId}` : x.attribution;
    total.set(key, (total.get(key) ?? 0) + x.amount);
  }
  const me = r.members.find((m) => m.isMe);
  const order: AttributionPart[] = [
    { key: "SHARED", label: "공동", amount: 0 },
    ...(me ? [{ key: `P:${me.id}`, label: "내 개인", amount: 0 }] : []),
    ...r.members.filter((m) => !m.isMe).map((m) => ({ key: `P:${m.id}`, label: `${m.name} 개인`, amount: 0 })),
    { key: "UNKNOWN", label: "미분류", amount: 0 },
  ];
  for (const p of order) p.amount = total.get(p.key) ?? 0;
  return order.filter((p) => p.amount !== 0);
}

/** 통계청 가계동향 기준으로 비소비지출이 분명한 하위 계정 이름(조세·이자비용·사회보험·가구간 이전 중 경조사비) */
export const RECOMMENDED_NON_CONSUMPTION = ["세금", "대출이자", "4대보험", "경조사비"];
