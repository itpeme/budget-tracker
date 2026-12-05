import { useEffect, useRef, useState } from "react";
import type { EntrySummary, TransactionsResponse } from "../../shared/api";
import { EntryRow, Empty, ErrorBox, Loading, MonthNav } from "../components/ui";
import { ApiFailure, apiGet } from "../lib/api";
import { dayLabel } from "../lib/format";

type StatusFilter = "POSTED" | "DRAFT" | "PENDING" | "all";
const STATUS_OPTIONS: { id: StatusFilter; label: string }[] = [
  { id: "POSTED", label: "확정" },
  { id: "DRAFT", label: "초안" },
  { id: "PENDING", label: "승인 대기" },
  { id: "all", label: "전체" },
];
const PAGE = 50;

interface Props {
  ledgerId: string;
  version: number;
  month: string;
  onMonth: (m: string) => void;
  onOpenEntry: (id: string) => void;
}

export function Transactions({ ledgerId, version, month, onMonth, onOpenEntry }: Props) {
  const [allMonths, setAllMonths] = useState(false);
  const [status, setStatus] = useState<StatusFilter>("POSTED");
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<EntrySummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiFailure | null>(null);
  const [nonce, setNonce] = useState(0);
  const req = useRef(0);

  // 검색어 입력은 잠깐 멈췄을 때 반영한다
  useEffect(() => {
    const t = setTimeout(() => setQ(input.trim()), 300);
    return () => clearTimeout(t);
  }, [input]);

  const query = (offset: number) => {
    const p = new URLSearchParams({ status, limit: String(PAGE), offset: String(offset) });
    if (!allMonths) p.set("month", month);
    if (q) p.set("q", q);
    return `/ledgers/${ledgerId}/transactions?${p}`;
  };

  const load = (offset: number) => {
    const id = ++req.current;
    setLoading(true);
    setError(null);
    apiGet<TransactionsResponse>(query(offset))
      .then((r) => {
        if (id !== req.current) return; // 조건이 바뀐 뒤 도착한 응답은 버린다
        setItems((prev) => (offset === 0 ? r.items : [...prev, ...r.items]));
        setTotal(r.total);
      })
      .catch((e: unknown) => id === req.current && setError(e instanceof ApiFailure ? e : new ApiFailure(0, "network")))
      .finally(() => id === req.current && setLoading(false));
  };

  useEffect(() => {
    setItems([]);
    load(0);
  }, [ledgerId, month, allMonths, status, q, nonce, version]);

  // 날짜별 묶음
  const days: [string, EntrySummary[]][] = [];
  for (const e of items) {
    const last = days[days.length - 1];
    if (last && last[0] === e.date) last[1].push(e);
    else days.push([e.date, [e]]);
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {allMonths ? <span className="font-semibold">전체 기간</span> : <MonthNav month={month} onChange={onMonth} />}
        <label className="flex items-center gap-1.5 text-sm text-slate-600">
          <input type="checkbox" checked={allMonths} onChange={(e) => setAllMonths(e.target.checked)} className="accent-teal-700" />
          전체 기간
        </label>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          type="search"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="제목·메모·계정 검색"
          className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-teal-600"
        />
        <div className="flex rounded-xl bg-slate-100 p-1 text-sm" role="tablist" aria-label="상태">
          {STATUS_OPTIONS.map((o) => (
            <button
              key={o.id}
              role="tab"
              aria-selected={status === o.id}
              onClick={() => setStatus(o.id)}
              className={`flex-1 rounded-lg px-3 py-1 whitespace-nowrap ${status === o.id ? "bg-white font-semibold text-teal-700 shadow-sm" : "text-slate-500"}`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      <div className="text-xs text-slate-400">{loading && items.length === 0 ? " " : `${total.toLocaleString("ko-KR")}건`}</div>

      {error ? (
        <ErrorBox error={error} onRetry={() => setNonce((n) => n + 1)} />
      ) : items.length === 0 ? (
        loading ? <Loading /> : <Empty>조건에 맞는 거래가 없습니다.</Empty>
      ) : (
        <div className="rounded-2xl bg-white px-2 py-1 shadow-sm ring-1 ring-slate-200">
          {days.map(([date, list]) => (
            <div key={date} className="border-b border-slate-100 py-1 last:border-0">
              <div className="px-2 pt-2 text-xs font-medium text-slate-400">{dayLabel(date)}</div>
              {list.map((e) => (
                <EntryRow key={e.id} entry={e} onOpen={onOpenEntry} showDate={false} />
              ))}
            </div>
          ))}
        </div>
      )}

      {!error && items.length > 0 && items.length < total && (
        <button
          onClick={() => load(items.length)}
          disabled={loading}
          className="rounded-xl bg-white py-2 text-sm text-teal-700 ring-1 ring-slate-200 hover:bg-slate-50 disabled:text-slate-400"
        >
          {loading ? "불러오는 중…" : `더 보기 (${items.length}/${total})`}
        </button>
      )}
    </div>
  );
}
