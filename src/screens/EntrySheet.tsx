import { useState } from "react";
import type { EntryDetail, SourceInfo, WriteResult } from "../../shared/api";
import { Sheet } from "../components/Sheet";
import { ErrorBox, Loading, Pill, StatusPill } from "../components/ui";
import { apiSend, failureText, useApi } from "../lib/api";
import { ATTRIBUTION_LABEL, KIND_LABEL, ORIGIN_LABEL, dayLabel, todayKst, won } from "../lib/format";

interface Props {
  ledgerId: string;
  entryId: string;
  isAdmin: boolean;
  onClose: () => void;
  /** 확정·삭제·취소 후: 화면 갱신과 알림 */
  onChanged: (message: string) => void;
  onOpenEntry: (id: string) => void;
  /** 초안 수정 화면 열기 */
  onEdit: (entry: EntryDetail) => void;
}

/** 전표 상세 + 초안 수정·확정·삭제, 확정 전표 취소 */
export function EntrySheet({ ledgerId, entryId, isAdmin, onClose, onChanged, onOpenEntry, onEdit }: Props) {
  const { data, error, loading, reload } = useApi<EntryDetail>(`/ledgers/${ledgerId}/entries/${entryId}`);
  const actions = data && !loading ? (
    <Actions entry={data} ledgerId={ledgerId} isAdmin={isAdmin} onOpenEntry={onOpenEntry} onEdit={onEdit}
      onDone={(msg, closed) => { onChanged(msg); if (closed) onClose(); else reload(); }} />
  ) : null;
  return (
    <Sheet title="전표 상세" onClose={onClose} footer={actions}>
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data || loading ? <Loading /> : <Detail entry={data} />}
    </Sheet>
  );
}

function Actions({ entry, ledgerId, isAdmin, onDone, onOpenEntry, onEdit }: {
  entry: EntryDetail; ledgerId: string; isAdmin: boolean; onDone: (msg: string, closed: boolean) => void; onOpenEntry: (id: string) => void;
  onEdit: (entry: EntryDetail) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [reversing, setReversing] = useState(false);
  const [revDate, setRevDate] = useState(() => (todayKst() < entry.date ? entry.date : todayKst()));
  const [reason, setReason] = useState("");
  const base = `/ledgers/${ledgerId}/entries/${entry.id}`;

  const act = async (fn: () => Promise<unknown>, msg: string, closed = false) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      onDone(msg, closed);
    } catch (e) {
      setMessage(failureText(e));
      setBusy(false);
    }
  };

  const draft = entry.status !== "POSTED";
  const canPost = draft && (entry.createdByMe || isAdmin);
  // 서버 규칙과 같다: 일반 초안은 만든 사람·관리자, 특수 전표(시작 잔액·조정)는 관리자. 취소 전표는 고치지 않는다.
  const canEdit = draft && entry.kind !== "REVERSAL" && (entry.kind === "NORMAL" ? entry.createdByMe || isAdmin : isAdmin);
  // 직접 입력한 초안은 만든 사람·관리자, 가져오기·시스템 초안은 관리자(연결된 원본은 '무시'로 남는다)
  const canDelete = draft && (entry.origin === "MANUAL" ? entry.createdByMe || isAdmin : isAdmin);
  const canReverse = !draft && isAdmin && entry.kind !== "REVERSAL" && !entry.reversedBy;
  const btn = "rounded-xl px-4 py-2.5 text-sm disabled:opacity-50";

  const links = (
    <>
      {entry.reversedBy && (
        <button onClick={() => onOpenEntry(entry.reversedBy!.id)} className="text-sm text-teal-700 hover:underline">
          {entry.reversedBy.status === "POSTED" ? "취소된 전표입니다 · 취소 전표 보기 ›" : "취소 전표 초안이 있습니다 · 보기 ›"}
        </button>
      )}
      {entry.reversesEntryId && (
        <button onClick={() => onOpenEntry(entry.reversesEntryId!)} className="text-sm text-teal-700 hover:underline">
          원거래 보기 ›
        </button>
      )}
    </>
  );

  if (!canPost && !canDelete && !canReverse && !canEdit) {
    const why = draft ? "다른 사람이 만든 초안은 관리자만 확정할 수 있습니다." : !isAdmin && entry.kind !== "REVERSAL" && !entry.reversedBy ? "확정 전표 취소는 관리자만 할 수 있습니다." : null;
    if (!why && !entry.reversedBy && !entry.reversesEntryId) return null;
    return <div className="flex flex-col items-start gap-1">{links}{why && <p className="text-xs text-slate-400">{why}</p>}</div>;
  }

  return (
    <div className="flex flex-col gap-2">
      {links}
      {message && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{message}</div>}
      {reversing ? (
        <form
          className="flex flex-col gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const r = await apiSend<WriteResult>("POST", `${base}/reverse`, { date: revDate, reason });
              onOpenEntry(r.id);
            }, "취소 전표를 만들어 확정했습니다.");
          }}
        >
          <p className="text-xs text-slate-500">원거래는 그대로 두고, 정반대 분개를 새로 만들어 확정합니다. 잘못된 거래라면 취소 후 다시 입력하세요.</p>
          {entry.closed && <p className="text-xs text-amber-700">마감된 기간의 전표입니다. 취소 날짜는 마감 이후(열린 기간)로 고르세요.</p>}
          <label className="flex items-center justify-between gap-2">
            <span className="text-xs text-slate-500">취소 날짜</span>
            <input type="date" value={revDate} min={entry.date} onChange={(e) => e.target.value && setRevDate(e.target.value)}
              className="rounded-lg border border-slate-200 px-2 py-1" />
          </label>
          <textarea required value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2}
            placeholder="취소 사유 (예: 중복 입력, 금액 오류)" className="rounded-xl border border-slate-200 px-3 py-2 outline-none focus:border-teal-600" />
          <div className="flex gap-2">
            <button type="button" onClick={() => setReversing(false)} className={`${btn} flex-1 ring-1 ring-slate-200`}>그만두기</button>
            <button disabled={busy || !reason.trim()} className={`${btn} flex-[2] bg-rose-600 font-semibold text-white`}>
              {busy ? "처리 중…" : "취소 전표 확정"}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex gap-2">
          {canDelete && (
            <button disabled={busy} className={`${btn} flex-1 text-rose-600 ring-1 ring-slate-200 hover:bg-rose-50`}
              onClick={() => confirm(entry.recurring ? `이 회차(${entry.recurring.date})를 건너뛸까요? 초안을 삭제하고, 같은 회차는 다시 만들지 않습니다.`
                : entry.sources.length ? "이 초안을 삭제할까요? 연결된 원본은 지우지 않고 '무시'로 남깁니다." : "이 초안을 삭제할까요?") && void act(() => apiSend("DELETE", base), entry.recurring ? "이번 회차를 건너뛰었습니다." : "초안을 삭제했습니다.", true)}>
              {entry.recurring ? "건너뛰기" : "삭제"}
            </button>
          )}
          {canEdit && (
            <button disabled={busy} className={`${btn} flex-1 text-teal-700 ring-1 ring-slate-200 hover:bg-slate-50`} onClick={() => onEdit(entry)}>
              수정
            </button>
          )}
          {canPost && (
            <button disabled={busy} className={`${btn} flex-[2] bg-teal-700 font-semibold text-white hover:bg-teal-800`}
              onClick={() => {
                // 시작 잔액·이전 조정 같은 특수 전표는 금액을 확인한 뒤 확정하도록 한 번 더 묻는다
                if (entry.kind !== "NORMAL" && !confirm(`${KIND_LABEL[entry.kind] ?? entry.kind} 전표입니다. 금액과 계정을 확인했나요?
확정하면 고칠 수 없고 취소 전표로만 되돌릴 수 있습니다.`)) return;
                void act(() => apiSend("POST", `${base}/post`, {}), "확정했습니다.");
              }}>
              {busy ? "처리 중…" : "확정"}
            </button>
          )}
          {canReverse && (
            <button className={`${btn} flex-1 text-rose-600 ring-1 ring-slate-200 hover:bg-rose-50`} onClick={() => setReversing(true)}>
              취소 전표 만들기
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Detail({ entry }: { entry: EntryDetail }) {
  return (
    <div className="flex flex-col gap-5 text-sm">
      <div>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusPill status={entry.status} />
          {entry.closed && <Pill tone="bg-slate-800 text-white">마감</Pill>}
          <Pill>{KIND_LABEL[entry.kind] ?? entry.kind}</Pill>
          <Pill>{ORIGIN_LABEL[entry.origin] ?? entry.origin}</Pill>
          {entry.recurring && <Pill tone="bg-teal-50 text-teal-800">고정거래 · {entry.recurring.name}</Pill>}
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
