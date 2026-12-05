import { useState } from "react";
import type { BalanceRow, HomeResponse } from "../../shared/api";
import { Card, EntryRow, ErrorBox, Loading, Money, MonthNav, Pill } from "../components/ui";
import { useApi } from "../lib/api";
import { monthLabel } from "../lib/format";

const SUBTYPE_LABEL: Record<string, string> = {
  BANK: "입출금",
  BANK_LEGACY: "입출금(이전)",
  SAVINGS: "저축·적금",
  INSURANCE: "보험",
  INVESTMENT_LEGACY: "투자",
  HOUSING_DEPOSIT: "보증금",
  RECEIVABLE: "받을 돈",
  CARD_PAYABLE: "카드",
  LOAN: "대출",
  PRIVATE_BORROWING: "개인 차입",
  GENERAL: "기타",
};

interface Props {
  ledgerId: string;
  month: string;
  onMonth: (m: string) => void;
  onOpenEntry: (id: string) => void;
  onGoInbox: () => void;
  onGoTransactions: () => void;
}

export function Home({ ledgerId, month, onMonth, onOpenEntry, onGoInbox, onGoTransactions }: Props) {
  const { data, error, loading, reload } = useApi<HomeResponse>(`/ledgers/${ledgerId}/home?month=${month}`);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-3">
      <div className="flex items-center justify-between">
        <MonthNav month={month} onChange={onMonth} />
        {loading && data && <span className="text-xs text-slate-400">갱신 중…</span>}
      </div>

      {error ? (
        <ErrorBox error={error} onRetry={reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          {data.review.draftEntries + data.review.reviewSources > 0 && (
            <button
              onClick={onGoInbox}
              className="flex items-center justify-between gap-2 rounded-2xl bg-amber-50 px-4 py-3 text-left text-sm text-amber-900 ring-1 ring-amber-200 hover:bg-amber-100"
            >
              <span>
                검토할 항목이 있습니다 · 초안 전표 <b className="tabular">{data.review.draftEntries}</b>건, 확인할 원본{" "}
                <b className="tabular">{data.review.reviewSources}</b>건
              </span>
              <span aria-hidden className="shrink-0 whitespace-nowrap">검토함 ›</span>
            </button>
          )}

          <div className="grid gap-3 md:grid-cols-2">
            <SharedExpenseCard data={data} />
            <MyExpenseCard data={data} />
            <BalancesCard balances={data.balances} net={data.netAssets} />
            <Card
              title="최근 거래 5건"
              extra={
                <button onClick={onGoTransactions} className="text-xs text-teal-700 hover:underline">
                  전체 보기 ›
                </button>
              }
            >
              {data.recent.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-400">확정된 거래가 없습니다.</p>
              ) : (
                <div className="-mx-2">
                  {data.recent.map((e) => (
                    <EntryRow key={e.id} entry={e} onOpen={onOpenEntry} />
                  ))}
                </div>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function SharedExpenseCard({ data }: { data: HomeResponse }) {
  const { shared, unknown, othersPersonal } = data.expense;
  return (
    <Card title={`${monthLabel(data.month)} 공동 지출`}>
      <Money value={shared} className="text-2xl font-semibold" />
      <dl className="mt-3 space-y-1 text-sm">
        <div className="flex justify-between gap-2">
          <dt className="text-slate-500">
            귀속 미분류 <span className="text-xs text-slate-400">(공동·개인 미확정)</span>
          </dt>
          <dd className={unknown ? "font-medium text-amber-700" : "text-slate-400"}>
            <Money value={unknown} />
          </dd>
        </div>
        {othersPersonal > 0 && (
          <div className="flex justify-between gap-2">
            <dt className="text-slate-500">다른 구성원 개인 지출</dt>
            <dd>
              <Money value={othersPersonal} />
            </dd>
          </div>
        )}
      </dl>
      {unknown > 0 && shared === 0 && (
        <p className="mt-2 text-xs text-slate-400">이전 데이터는 공동·개인 구분이 없어 모두 미분류로 들어와 있습니다.</p>
      )}
    </Card>
  );
}

function MyExpenseCard({ data }: { data: HomeResponse }) {
  return (
    <Card title="내 개인 지출">
      <Money value={data.expense.mine} className="text-2xl font-semibold" />
      <p className="mt-3 text-xs text-slate-400">개인으로 지정한 지출만 집계합니다. 미분류 지출은 포함하지 않습니다.</p>
    </Card>
  );
}

function BalancesCard({ balances, net }: { balances: BalanceRow[]; net: HomeResponse["netAssets"] }) {
  const [showZero, setShowZero] = useState(false);
  const zeroCount = balances.filter((b) => b.balance === 0).length;
  const visible = showZero ? balances : balances.filter((b) => b.balance !== 0);

  const groups = (["ASSET", "LIABILITY"] as const).map((type) => {
    const rows = visible.filter((b) => b.type === type);
    const bySub = new Map<string, BalanceRow[]>();
    for (const r of rows) bySub.set(r.subtype, [...(bySub.get(r.subtype) ?? []), r]);
    return {
      type,
      label: type === "ASSET" ? "자산" : "부채",
      total: balances.filter((b) => b.type === type).reduce((s, b) => s + b.balance, 0),
      subs: [...bySub.entries()],
    };
  });

  return (
    <Card title="계좌·카드별 잔액" className="md:row-span-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-slate-500">장부상 순자산</span>
        <Money value={net.book} className="text-2xl font-semibold" />
      </div>
      {net.unvaluedInsurance > 0 && (
        <p className="mt-1 text-right text-xs text-slate-400">평가액 미입력 보험 {net.unvaluedInsurance}건은 납입액 기준</p>
      )}

      <div className="mt-3 max-h-[28rem] overflow-y-auto pr-1">
        {groups.map((g) => (
          <div key={g.type} className="mb-3">
            <div className="sticky top-0 flex justify-between border-b border-slate-200 bg-white py-1 text-sm font-semibold">
              <span>{g.label}</span>
              <Money value={g.total} />
            </div>
            {g.subs.map(([sub, rows]) => (
              <div key={sub} className="mt-1.5">
                <div className="text-xs text-slate-400">{SUBTYPE_LABEL[sub] ?? sub}</div>
                {rows.map((b) => (
                  <div key={b.accountId} className="flex items-center justify-between gap-2 py-1 text-sm">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate">{b.name}</span>
                      {b.closed && <Pill>해지</Pill>}
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="hidden text-[11px] text-slate-400 sm:inline" title="실제 잔액과 맞춰 본 날짜">
                        {b.reconciledOn ? `대사 ${b.reconciledOn}` : "미대사"}
                      </span>
                      <Money value={b.balance} />
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        ))}
      </div>
      {zeroCount > 0 && (
        <button onClick={() => setShowZero((v) => !v)} className="mt-1 text-xs text-teal-700 hover:underline">
          {showZero ? "0원 계좌 숨기기" : `0원 계좌 ${zeroCount}개 보기`}
        </button>
      )}
      <p className="mt-2 text-[11px] text-slate-400">확정 전표 기준 · 부채는 갚아야 할 금액으로 표시</p>
    </Card>
  );
}
