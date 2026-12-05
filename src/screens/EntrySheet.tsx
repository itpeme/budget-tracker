import { useEffect } from "react";
import type { EntryDetail, SourceInfo } from "../../shared/api";
import { ErrorBox, Loading, Pill, StatusPill } from "../components/ui";
import { useApi } from "../lib/api";
import { ATTRIBUTION_LABEL, KIND_LABEL, ORIGIN_LABEL, dayLabel, won } from "../lib/format";

/** 전표 상세(오른쪽/아래에서 올라오는 패널). 읽기 전용 */
export function EntrySheet({ ledgerId, entryId, onClose }: { ledgerId: string; entryId: string; onClose: () => void }) {
  const { data, error, loading, reload } = useApi<EntryDetail>(`/ledgers/${ledgerId}/entries/${entryId}`);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-slate-900/30 md:items-stretch md:justify-end" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="전표 상세"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full flex-col overflow-hidden rounded-t-3xl bg-white shadow-xl md:max-h-none md:w-[28rem] md:rounded-none"
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
          <span className="text-sm text-slate-500">전표 상세</span>
          <button onClick={onClose} aria-label="닫기" className="h-8 w-8 rounded-full text-xl text-slate-400 hover:bg-slate-100">
            ×
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {error ? <ErrorBox error={error} onRetry={reload} /> : !data || loading ? <Loading /> : <Detail entry={data} />}
        </div>
      </div>
    </div>
  );
}

function Detail({ entry }: { entry: EntryDetail }) {
  return (
    <div className="flex flex-col gap-5 text-sm">
      <div>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusPill status={entry.status} />
          <Pill>{KIND_LABEL[entry.kind] ?? entry.kind}</Pill>
          <Pill>{ORIGIN_LABEL[entry.origin] ?? entry.origin}</Pill>
        </div>
        <h3 className="mt-2 text-lg font-semibold">{entry.title || "(제목 없음)"}</h3>
        <div className="text-slate-500">
          {dayLabel(entry.date, true)}
          {entry.time && ` ${entry.time}`}
        </div>
        <div className="tabular mt-1 text-2xl font-semibold">{won(entry.amount)}</div>
      </div>

      <section>
        <h4 className="mb-1 text-xs font-medium text-slate-400">분개</h4>
        <table className="w-full">
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs text-slate-400">
              <th className="py-1 font-normal">계정</th>
              <th className="py-1 text-right font-normal">차변</th>
              <th className="py-1 text-right font-normal">대변</th>
            </tr>
          </thead>
          <tbody>
            {entry.lines.map((l) => (
              <tr key={l.lineNo} className="border-b border-slate-100">
                <td className="py-1.5 pr-2">{l.account}</td>
                <td className="tabular py-1.5 text-right">{l.debit ? won(l.debit) : ""}</td>
                <td className="tabular py-1.5 text-right">{l.credit ? won(l.credit) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {entry.lines.some((l) => l.type === "EXPENSE") && (
        <section>
          <h4 className="mb-1 text-xs font-medium text-slate-400">지출 귀속</h4>
          {entry.allocations.length === 0 ? (
            <p className="text-slate-500">지정 안 됨 → 미분류로 집계</p>
          ) : (
            entry.allocations.map((a, i) => (
              <div key={i} className="flex justify-between">
                <span>
                  {entry.lines.find((l) => l.lineNo === a.lineNo)?.account} · {ATTRIBUTION_LABEL[a.attribution] ?? a.attribution}
                </span>
                <span className="tabular">{won(a.amount)}</span>
              </div>
            ))
          )}
        </section>
      )}

      {(entry.memo || entry.correctionReason) && (
        <section className="space-y-2">
          {entry.memo && (
            <div>
              <h4 className="text-xs font-medium text-slate-400">메모</h4>
              <p className="whitespace-pre-wrap">{entry.memo}</p>
            </div>
          )}
          {entry.correctionReason && (
            <div>
              <h4 className="text-xs font-medium text-slate-400">조정 사유</h4>
              <p className="whitespace-pre-wrap text-slate-700">{entry.correctionReason}</p>
            </div>
          )}
        </section>
      )}

      {entry.sources.length > 0 && (
        <section>
          <h4 className="mb-1 text-xs font-medium text-slate-400">원본 기록</h4>
          <div className="space-y-2">
            {entry.sources.map((s) => (
              <SourceCard key={s.id} source={s} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

const REVIEW_LABEL: Record<string, string> = { NEW: "새 원본", REVIEW: "확인 필요", LINKED: "연결됨", IGNORED: "제외" };

/** ONBLUR 원본 행 요약 + 이전 판정 사유 + 원본 전체 */
export function SourceCard({ source }: { source: SourceInfo }) {
  const raw = source.raw as Record<string, string | undefined>;
  const flow = [raw.left_raw, raw.right_raw].filter(Boolean).join(" ← ");
  return (
    <div className="rounded-xl bg-slate-50 p-3 text-sm ring-1 ring-slate-200">
      <div className="flex flex-wrap items-center gap-1.5">
        <Pill tone="bg-white text-slate-600 ring-1 ring-slate-200">{source.sourceType}</Pill>
        <Pill tone={source.reviewStatus === "REVIEW" ? "bg-amber-100 text-amber-800" : undefined}>
          {REVIEW_LABEL[source.reviewStatus] ?? source.reviewStatus}
        </Pill>
        {source.tier && <Pill tone="bg-white text-slate-500 ring-1 ring-slate-200">등급 {source.tier}</Pill>}
        <span className="ml-auto tabular text-slate-500">
          {source.date} {source.amount !== null && `· ${won(source.amount)}`}
        </span>
      </div>
      {(raw.title || flow) && (
        <div className="mt-1.5">
          {raw.title && <div className="font-medium">{raw.title}</div>}
          {flow && <div className="text-xs text-slate-500">{flow}</div>}
        </div>
      )}
      {source.reasons.length > 0 && (
        <ul className="mt-1.5 list-disc pl-4 text-xs text-amber-800">
          {source.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}
      <details className="mt-1.5">
        <summary className="cursor-pointer text-xs text-slate-400">원본 전체</summary>
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          {Object.entries(source.raw)
            .filter(([, v]) => v !== "" && v !== null && v !== "[]")
            .map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-slate-400">{k}</dt>
                <dd className="break-all text-slate-700">{typeof v === "string" ? v : JSON.stringify(v)}</dd>
              </div>
            ))}
        </dl>
      </details>
    </div>
  );
}
