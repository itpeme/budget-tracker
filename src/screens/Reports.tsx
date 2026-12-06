import { type ReactNode, useState } from "react";
import type { ReportResponse } from "../../shared/api";
import { IncomeExpenseChart, Legend, NetAssetChart, SERIES, SegmentedBar } from "../components/charts";
import { Card, Empty, ErrorBox, Loading } from "../components/ui";
import { useApi } from "../lib/api";
import { SUBTYPE_LABEL, monthLabel, shiftMonth, thisMonth, won } from "../lib/format";
import { type CategoryRow, attributionParts, categoryTable, grandTotals, summarize, totalsBy } from "../lib/reportModel";

type Preset = "thisMonth" | "lastMonth" | "thisYear" | "lastYear" | "last12" | "custom";
const PRESETS: { id: Preset; label: string }[] = [
  { id: "thisMonth", label: "이번 달" },
  { id: "lastMonth", label: "지난달" },
  { id: "thisYear", label: "올해" },
  { id: "lastYear", label: "작년" },
  { id: "last12", label: "최근 12개월" },
  { id: "custom", label: "직접" },
];

function presetRange(p: Exclude<Preset, "custom">): [string, string] {
  const m = thisMonth(), y = Number(m.slice(0, 4));
  switch (p) {
    case "thisMonth": return [m, m];
    case "lastMonth": return [shiftMonth(m, -1), shiftMonth(m, -1)];
    case "thisYear": return [`${y}-01`, m];
    case "lastYear": return [`${y - 1}-01`, `${y - 1}-12`];
    case "last12": return [shiftMonth(m, -11), m];
  }
}

/** 보고서: 수입·소비지출·비소비지출(통계청 가계동향 틀), 지출 귀속, 순자산. 확정 전표만 집계한다. */
export function Reports({ ledgerId, version, isAdmin, onGoSettings, onGoInbox }: {
  ledgerId: string; version: number; isAdmin: boolean; onGoSettings: () => void; onGoInbox: () => void;
}) {
  const [preset, setPreset] = useState<Preset>("thisYear");
  const [custom, setCustom] = useState<[string, string]>(() => presetRange("last12"));
  const [from, to] = preset === "custom" ? custom : presetRange(preset);
  const valid = from <= to;
  const { data, error, loading, reload } = useApi<ReportResponse>(valid ? `/ledgers/${ledgerId}/report?from=${from}&to=${to}` : null, version);

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-3">
      {/* 기간: 모든 카드가 같은 기간을 본다 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1 rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200" role="group" aria-label="기간">
          {PRESETS.map((p) => (
            <button key={p.id} aria-pressed={preset === p.id} onClick={() => setPreset(p.id)}
              className={`rounded-lg px-3 py-1.5 text-sm ${preset === p.id ? "bg-teal-700 font-semibold text-white" : "text-slate-600 hover:bg-slate-50"}`}>
              {p.label}
            </button>
          ))}
        </div>
        {preset === "custom" && (
          <div className="flex items-center gap-1 text-sm">
            <input type="month" aria-label="시작 달" value={custom[0]} onChange={(e) => e.target.value && setCustom([e.target.value, custom[1]])}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1" />
            <span className="text-slate-400">~</span>
            <input type="month" aria-label="끝 달" value={custom[1]} onChange={(e) => e.target.value && setCustom([custom[0], e.target.value])}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1" />
          </div>
        )}
        <span className="text-sm text-slate-500">{from === to ? monthLabel(from) : `${monthLabel(from)} ~ ${monthLabel(to)}`}</span>
      </div>

      {!valid ? <Empty>시작 달이 끝 달보다 늦습니다.</Empty>
        : error ? <ErrorBox error={error} onRetry={reload} />
        : !data ? <Loading />
        : (
          // 다시 읽는 동안 이전 화면을 흐리게 유지한다(깜빡임 없이)
          <div className={`flex flex-col gap-3 transition-opacity ${loading ? "opacity-50" : ""}`}>
            <Notices r={data} isAdmin={isAdmin} onGoSettings={onGoSettings} onGoInbox={onGoInbox} />
            <SummaryTiles r={data} />
            <TrendCard r={data} />
            <CategoryCard r={data} />
            <AttributionCard r={data} />
            <NetAssetCard r={data} />
          </div>
        )}
    </div>
  );
}

function Notices({ r, isAdmin, onGoSettings, onGoInbox }: { r: ReportResponse; isAdmin: boolean; onGoSettings: () => void; onGoInbox: () => void }) {
  const items: ReactNode[] = [];
  if (r.pending.drafts || r.pending.reviewSources)
    items.push(
      <span key="p">
        이 기간의 초안 {r.pending.drafts}건·확인할 원본 {r.pending.reviewSources}건은 집계에 들어가지 않았습니다.{" "}
        <button onClick={onGoInbox} className="text-teal-700 underline">검토함</button>
      </span>,
    );
  if (!r.classified)
    items.push(
      <span key="c">
        비소비지출(세금·이자·사회보험 등)로 지정한 계정이 없어 모든 지출을 소비지출로 계산했습니다.{" "}
        {isAdmin ? <button onClick={onGoSettings} className="text-teal-700 underline">설정에서 지정</button> : "관리자가 설정에서 지정할 수 있습니다."}
      </span>,
    );
  if (!items.length) return null;
  return <div className="flex flex-col gap-1 rounded-xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">{items}</div>;
}

function Tile({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <div className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`mt-0.5 text-lg font-semibold ${value < 0 ? "text-rose-600" : "text-slate-900"}`}>{won(value)}</div>
      {note && <div className="text-xs text-slate-400">{note}</div>}
    </div>
  );
}

function SummaryTiles({ r }: { r: ReportResponse }) {
  const s = summarize(grandTotals(r));
  const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 1000) / 10}%`);
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
      <Tile label="수입" value={s.income} note={`처분가능소득 ${won(s.disposable)}`} />
      <Tile label="소비지출" value={s.consumption} note={`평균소비성향 ${pct(s.propensity)}`} />
      <Tile label="비소비지출" value={s.nonConsumption} note="세금·이자·사회보험 등" />
      <Tile label="흑자액" value={s.surplus} note={`흑자율 ${pct(s.disposable > 0 ? s.surplus / s.disposable : null)}`} />
    </div>
  );
}

function TrendCard({ r }: { r: ReportResponse }) {
  const [table, setTable] = useState(false);
  const unit = r.months.length > 24 ? "year" : "month";
  const multiYear = r.months[0]!.slice(0, 4) !== r.months[r.months.length - 1]!.slice(0, 4);
  const rows = totalsBy(r, unit).map(({ key, totals: t }) => ({
    key, ...t,
    label: unit === "year" ? key : multiYear ? `${key.slice(2, 4)}.${Number(key.slice(5))}` : `${Number(key.slice(5))}월`,
    title: unit === "year" ? `${key}년` : monthLabel(key),
  }));
  if (rows.length < 2) return null;
  return (
    <Card title={unit === "year" ? "연도별 수입과 지출" : "월별 수입과 지출"}
      extra={<button onClick={() => setTable((v) => !v)} className="text-xs text-teal-700 hover:underline">{table ? "차트로 보기" : "표로 보기"}</button>}>
      {table ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-slate-200 text-right text-xs text-slate-400">
              <th className="py-1 text-left font-normal">기간</th><th className="font-normal">수입</th><th className="font-normal">소비지출</th>
              <th className="font-normal">비소비지출</th><th className="font-normal">흑자액</th>
            </tr></thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.key} className="tabular border-b border-slate-100 text-right">
                  <td className="py-1 text-left">{d.title}</td><td>{won(d.income)}</td><td>{won(d.consumption)}</td><td>{won(d.nonConsumption)}</td>
                  <td className={d.income - d.consumption - d.nonConsumption < 0 ? "text-rose-600" : ""}>{won(d.income - d.consumption - d.nonConsumption)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <Legend items={[{ color: SERIES.income, label: "수입" }, { color: SERIES.consumption, label: "소비지출" }, { color: SERIES.nonConsumption, label: "비소비지출" }]} />
          <IncomeExpenseChart data={rows} ariaLabel="기간별 수입과 지출 막대 차트" />
        </div>
      )}
    </Card>
  );
}

function CategoryCard({ r }: { r: ReportResponse }) {
  const t = categoryTable(r);
  const s = summarize(grandTotals(r));
  const n = r.months.length;
  const section = (title: string, rows: CategoryRow[], total: number) => (
    <div>
      <div className="flex justify-between border-b border-slate-200 py-1.5 text-sm font-semibold">
        <span>{title}</span>
        <span className="tabular">{won(total)}{n > 1 && <span className="ml-2 text-xs font-normal text-slate-400">월 {won(Math.round(total / n))}</span>}</span>
      </div>
      {rows.length === 0 ? <p className="py-2 text-xs text-slate-400">없음</p> : rows.map((row) => <CategoryLine key={`${title}:${row.id}`} row={row} total={total} />)}
    </div>
  );
  if (!r.flows.length) return <Card title="수입·지출 내역"><Empty>이 기간에 확정된 수입·지출이 없습니다.</Empty></Card>;
  return (
    <Card title="수입·지출 내역">
      <div className="flex flex-col gap-3">
        {section("수입", t.income, s.income)}
        {section("소비지출", t.consumption, s.consumption)}
        {section("비소비지출", t.nonConsumption, s.nonConsumption)}
        <div className="flex justify-between rounded-xl bg-slate-50 px-3 py-2 text-sm">
          <span>흑자액 <span className="text-xs text-slate-400">= 수입 − 비소비지출 − 소비지출</span></span>
          <span className={`tabular font-semibold ${s.surplus < 0 ? "text-rose-600" : ""}`}>{won(s.surplus)}</span>
        </div>
      </div>
    </Card>
  );
}

function CategoryLine({ row, total }: { row: CategoryRow; total: number }) {
  const share = total > 0 ? Math.round((row.amount / total) * 1000) / 10 : null;
  const head = (
    <span className="flex flex-1 items-center justify-between gap-2">
      <span>{row.name}</span>
      <span className="tabular">{won(row.amount)}{share !== null && <span className="ml-2 inline-block w-12 text-right text-xs text-slate-400">{share}%</span>}</span>
    </span>
  );
  if (!row.children.length) return <div className="flex border-b border-slate-100 py-1.5 pl-4 text-sm">{head}</div>;
  return (
    <details className="group border-b border-slate-100 text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-1 py-1.5">
        <span className="w-3 text-xs text-slate-400 transition-transform group-open:rotate-90">›</span>{head}
      </summary>
      {row.children.map((c) => (
        <div key={c.id} className="flex justify-between py-1 pr-14 pl-8 text-xs text-slate-600">
          <span>{c.name}</span><span className="tabular">{won(c.amount)}</span>
        </div>
      ))}
    </details>
  );
}

const PART_COLORS = [
  { color: SERIES.income, ink: "#ffffff" },
  { color: SERIES.consumption, ink: "#ffffff" },
  { color: SERIES.nonConsumption, ink: "#ffffff" },
  { color: "#f2a600", ink: "#0b0b0b" },
];
const UNKNOWN_PART = { color: "#c2c2c2", ink: "#0b0b0b" };

function AttributionCard({ r }: { r: ReportResponse }) {
  const parts = attributionParts(r);
  const total = parts.reduce((n, p) => n + p.amount, 0);
  if (!parts.length) return null;
  let slot = 0;
  const colored = parts.map((p) => ({ ...p, ...(p.key === "UNKNOWN" ? UNKNOWN_PART : PART_COLORS[Math.min(slot++, PART_COLORS.length - 1)]!) }));
  return (
    <Card title="누구의 지출인가">
      <div className="flex flex-col gap-2">
        <SegmentedBar parts={colored} ariaLabel={colored.map((p) => `${p.label} ${won(p.amount)}`).join(", ")} />
        <div className="flex flex-col">
          {colored.map((p) => (
            <div key={p.key} className="flex items-center justify-between border-b border-slate-100 py-1.5 text-sm">
              <span className="flex items-center gap-2"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} />{p.label}</span>
              <span className="tabular">{won(p.amount)}<span className="ml-2 inline-block w-12 text-right text-xs text-slate-400">{total > 0 ? Math.round((p.amount / total) * 1000) / 10 : 0}%</span></span>
            </div>
          ))}
        </div>
        <p className="text-xs text-slate-400">비용 계정의 귀속(공동·개인·미분류) 기준입니다. 이전한 과거 거래는 모두 미분류입니다.</p>
      </div>
    </Card>
  );
}

function NetAssetCard({ r }: { r: ReportResponse }) {
  const multiYear = r.months[0]!.slice(0, 4) !== r.months[r.months.length - 1]!.slice(0, 4);
  const data = r.netAssets.map((n) => ({
    key: n.month, title: `${monthLabel(n.month)} 말`, value: n.assets - n.liabilities, assets: n.assets, liabilities: n.liabilities,
    label: multiYear ? `${n.month.slice(2, 4)}.${Number(n.month.slice(5))}` : `${Number(n.month.slice(5))}월`,
  }));
  const last = r.netAssets[r.netAssets.length - 1]!;
  const groups = (type: "ASSET" | "LIABILITY") => {
    const m = new Map<string, typeof r.balanceSheet>();
    for (const b of r.balanceSheet.filter((x) => x.type === type)) m.set(b.subtype, [...(m.get(b.subtype) ?? []), b]);
    return [...m.entries()];
  };
  const closedWithBalance = r.balanceSheet.filter((b) => b.closed);
  return (
    <Card title={`순자산 · ${r.asOf} 기준 장부 금액`}>
      <div className="flex flex-col gap-3">
        <div className="text-2xl font-semibold">{won(last.assets - last.liabilities)}</div>
        {data.length > 1 && <NetAssetChart data={data} ariaLabel="월말 순자산 추이 선 차트" />}
        <div className="grid gap-3 md:grid-cols-2">
          {(["ASSET", "LIABILITY"] as const).map((type) => (
            <div key={type}>
              <div className="flex justify-between border-b border-slate-200 py-1.5 text-sm font-semibold">
                <span>{type === "ASSET" ? "자산" : "부채"}</span><span className="tabular">{won(type === "ASSET" ? last.assets : last.liabilities)}</span>
              </div>
              {groups(type).map(([subtype, rows]) => (
                <details key={subtype} className="group border-b border-slate-100 text-sm">
                  <summary className="flex cursor-pointer list-none items-center gap-1 py-1.5">
                    <span className="w-3 text-xs text-slate-400 transition-transform group-open:rotate-90">›</span>
                    <span className="flex-1">{SUBTYPE_LABEL[subtype] ?? subtype}</span>
                    <span className="tabular">{won(rows.reduce((n, b) => n + b.balance, 0))}</span>
                  </summary>
                  {rows.sort((a, b) => b.balance - a.balance).map((b) => (
                    <div key={b.accountId} className="flex justify-between py-1 pl-4 text-xs text-slate-600">
                      <span>{b.name}{b.closed && <span className="ml-1 text-amber-700">(해지)</span>}</span><span className="tabular">{won(b.balance)}</span>
                    </div>
                  ))}
                </details>
              ))}
            </div>
          ))}
        </div>
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-slate-400">
          <li>분개 잔액으로 계산한 장부 기준입니다. 보험은 납입액 기준 장부 금액이며{r.unvaluedInsurance > 0 && `, 평가액이 확인되지 않은 보험이 ${r.unvaluedInsurance}개 있습니다`}.</li>
          {closedWithBalance.length > 0 && (
            <li className="text-amber-700">해지된 계정 {closedWithBalance.length}개에 잔액이 남아 있습니다(이전 자료에 상환·해지 기록이 빠졌을 가능성). 전환일 잔액 맞추기에서 정리할 대상입니다.</li>
          )}
        </ul>
      </div>
    </Card>
  );
}
