import type { ReactNode } from "react";
import type { EntryStatus, EntrySummary } from "../../shared/api";
import type { ApiFailure } from "../lib/api";
import { STATUS_LABEL, entryFlow, entryTone, monthLabel, shiftMonth, shortDate, won } from "../lib/format";

export function Card({ title, extra, children, className = "" }: { title: string; extra?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 ${className}`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-slate-500">{title}</h2>
        {extra}
      </div>
      {children}
    </section>
  );
}

const STATUS_TONE: Record<EntryStatus, string> = {
  POSTED: "bg-slate-100 text-slate-600",
  DRAFT: "bg-amber-100 text-amber-800",
  PENDING: "bg-sky-100 text-sky-800",
};

export function StatusPill({ status }: { status: EntryStatus }) {
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${STATUS_TONE[status]}`}>{STATUS_LABEL[status]}</span>;
}

export function Pill({ children, tone = "bg-slate-100 text-slate-600" }: { children: ReactNode; tone?: string }) {
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${tone}`}>{children}</span>;
}

/** 금액. 음수는 붉게 표시 */
export function Money({ value, className = "" }: { value: number; className?: string }) {
  return <span className={`tabular whitespace-nowrap ${value < 0 ? "text-rose-600" : ""} ${className}`}>{won(value)}</span>;
}

const TONE_CLASS = { expense: "text-slate-900", income: "text-teal-700", transfer: "text-slate-500" } as const;
const TONE_SIGN = { expense: "−", income: "+", transfer: "" } as const;

/** 거래 한 줄: 제목 · 계정 흐름 · 금액 */
export function EntryRow({ entry, onOpen, showDate = true, children }: { entry: EntrySummary; onOpen: (id: string) => void; showDate?: boolean; children?: ReactNode }) {
  const tone = entryTone(entry);
  return (
    <button
      onClick={() => onOpen(entry.id)}
      className="flex w-full items-start gap-3 rounded-xl px-2 py-2.5 text-left hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none"
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate font-medium">{entry.title || "(제목 없음)"}</span>
          {entry.status !== "POSTED" && <StatusPill status={entry.status} />}
        </div>
        <div className="truncate text-xs text-slate-500">
          {showDate && <span className="mr-1.5 text-slate-400">{shortDate(entry.date)}</span>}
          {entryFlow(entry)}
        </div>
        {children}
      </div>
      <span className={`tabular shrink-0 pt-0.5 font-semibold whitespace-nowrap ${TONE_CLASS[tone]}`}>
        {TONE_SIGN[tone]}
        {won(entry.amount)}
      </span>
    </button>
  );
}

export function MonthNav({ month, onChange }: { month: string; onChange: (m: string) => void }) {
  const btn = "flex h-8 w-8 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100";
  return (
    <div className="flex items-center gap-1">
      <button className={btn} aria-label="이전 달" onClick={() => onChange(shiftMonth(month, -1))}>
        ‹
      </button>
      <span className="tabular min-w-24 text-center font-semibold">{monthLabel(month)}</span>
      <button className={btn} aria-label="다음 달" onClick={() => onChange(shiftMonth(month, 1))}>
        ›
      </button>
    </div>
  );
}

export function Loading({ label = "불러오는 중…" }: { label?: string }) {
  return <div className="py-10 text-center text-sm text-slate-400">{label}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="py-6 text-center text-sm text-slate-400">{children}</div>;
}

export function ErrorBox({ error, onRetry }: { error: ApiFailure; onRetry?: () => void }) {
  const msg =
    error.code === "network"
      ? "API 서버에 연결하지 못했습니다."
      : error.status === 404
        ? "찾을 수 없거나 볼 권한이 없습니다."
        : error.status === 400
          ? "요청 형식이 올바르지 않습니다."
          : "서버 오류가 발생했습니다.";
  return (
    <div className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
      {msg}
      {onRetry && (
        <button onClick={onRetry} className="ml-2 underline">
          다시 시도
        </button>
      )}
    </div>
  );
}
