import { useMemo, useState } from "react";
import type { AccountsResponse, ClosingCheck, ClosingsResponse, HealthResponse, LedgerSummary, MeResponse } from "../../shared/api";
import { Card, ErrorBox, Loading, Pill } from "../components/ui";
import { apiGet, apiSend, failureText, useApi } from "../lib/api";
import { monthLabel, won } from "../lib/format";
import { RECOMMENDED_NON_CONSUMPTION } from "../lib/reportModel";
import { BalancesCard } from "./Balances";
import { AccountCard, MembersCard } from "./Members";

export function Settings({ me, ledger, version, onChanged, onMeChanged, onGoInbox, onGoRecurring }: {
  me: MeResponse; ledger: LedgerSummary; version: number; onChanged: (msg: string) => void; onMeChanged: () => void; onGoInbox: () => void; onGoRecurring: () => void;
}) {
  const health = useApi<HealthResponse>("/health");
  const isAdmin = ledger.role === "ADMIN";
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-3 text-sm">
      <AccountCard me={me} onChanged={(msg) => { onChanged(msg); onMeChanged(); }} />
      <MembersCard key={`m:${ledger.id}`} ledger={ledger} version={version} onChanged={onChanged} />
      <button onClick={onGoRecurring} className="flex items-center justify-between rounded-2xl bg-white p-4 text-left shadow-sm ring-1 ring-slate-200 hover:bg-slate-50">
        <span>
          <span className="block text-sm font-medium text-slate-700">고정거래</span>
          <span className="text-xs text-slate-500">용돈·보험·대출이자처럼 반복되는 거래를 등록하고 켜고 끕니다</span>
        </span>
        <span aria-hidden className="text-slate-400">›</span>
      </button>
      {isAdmin && <BalancesCard key={`b:${ledger.id}`} ledger={ledger} version={version} onChanged={onChanged} />}
      <ClosingCard key={`c:${ledger.id}`} ledger={ledger} isAdmin={isAdmin} version={version} onChanged={onChanged} onGoInbox={onGoInbox} />
      <ExpenseClassCard key={`e:${ledger.id}`} ledger={ledger} isAdmin={isAdmin} version={version} onChanged={onChanged} />
      <Card title="참여 장부">
        {me.ledgers.map((l) => (
          <div key={l.id} className="flex items-center justify-between py-1">
            <span>{l.name}</span>
            <span className="flex gap-1">
              <Pill>{l.kind === "SHARED" ? "공동" : "개인"}</Pill>
              <Pill>{l.role === "ADMIN" ? "관리자" : "구성원"}</Pill>
            </span>
          </div>
        ))}
      </Card>
      <Card title="서버 상태">
        {health.data ? (
          <span>DB {health.data.db === "ok" ? "연결됨" : "오류"} · 테이블 {health.data.tables}개</span>
        ) : health.error ? (
          <span className="text-rose-600">API 연결 실패</span>
        ) : (
          <span className="text-slate-400">확인 중…</span>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- 월 마감
function ClosingCard({ ledger, isAdmin, version, onChanged, onGoInbox }: {
  ledger: LedgerSummary; isAdmin: boolean; version: number; onChanged: (msg: string) => void; onGoInbox: () => void;
}) {
  const base = `/ledgers/${ledger.id}/closings`;
  const { data, error, reload } = useApi<ClosingsResponse>(base, version);
  return (
    <Card title={`월 마감 · ${ledger.name}`}>
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading /> : (
        <div className="flex flex-col gap-3">
          {data.closings.length === 0 ? (
            <p className="text-slate-500">아직 마감한 기간이 없습니다.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.closings.map((c) => (
                <li key={c.id} className="flex items-center justify-between py-1.5">
                  <span>{c.start} ~ {c.end}</span>
                  <span className="text-xs text-slate-400">{c.closedBy} · {c.closedAt.slice(0, 10)}</span>
                </li>
              ))}
            </ul>
          )}
          {isAdmin ? <CloseForm key={`${data.nextFrom}:${data.lastClosable}`} base={base} data={data}
            onDone={(msg) => { onChanged(msg); reload(); }} onGoInbox={onGoInbox} />
            : <p className="text-xs text-slate-400">월 마감은 관리자만 할 수 있습니다.</p>}
        </div>
      )}
    </Card>
  );
}

function CloseForm({ base, data, onDone, onGoInbox }: { base: string; data: ClosingsResponse; onDone: (msg: string) => void; onGoInbox: () => void }) {
  const [from, setFrom] = useState(data.nextFrom && data.nextFrom <= data.lastClosable ? data.nextFrom : data.lastClosable);
  const [to, setTo] = useState(data.lastClosable);
  const [check, setCheck] = useState<ClosingCheck | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setMessage(null);
    setCheck(null);
    setConfirmText("");
    try {
      setCheck(await apiGet<ClosingCheck>(`${base}/check?from=${from}&to=${to}`));
    } catch (e) {
      setMessage(failureText(e));
    }
    setBusy(false);
  };
  const close = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await apiSend("POST", base, { from, to, confirm: confirmText.trim() });
      onDone(`${monthLabel(from)}${from === to ? "" : ` ~ ${monthLabel(to)}`}을(를) 마감했습니다.`);
    } catch (e) {
      setMessage(failureText(e));
      setBusy(false);
    }
  };
  const input = "rounded-lg border border-slate-200 bg-white px-2 py-1";

  return (
    <div className="flex flex-col gap-2 border-t border-slate-100 pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <input type="month" aria-label="마감 시작 달" value={from} max={to} onChange={(e) => { if (e.target.value) { setFrom(e.target.value); setCheck(null); } }} className={input} />
        <span className="text-slate-400">~</span>
        <input type="month" aria-label="마감 끝 달" value={to} max={data.lastClosable} onChange={(e) => { if (e.target.value) { setTo(e.target.value); setCheck(null); } }} className={input} />
        <button disabled={busy || from > to} onClick={() => void run()} className="rounded-lg px-3 py-1.5 text-teal-700 ring-1 ring-slate-200 hover:bg-slate-50 disabled:opacity-50">
          마감 전 점검
        </button>
      </div>
      <p className="text-xs text-slate-400">지난달({monthLabel(data.lastClosable)})까지 마감할 수 있습니다. 여러 달을 한 번에 마감할 수도 있습니다.</p>

      {check && (
        <div className="flex flex-col gap-2 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
          <div className="grid grid-cols-3 gap-2 text-xs">
            <div><div className="text-slate-400">확정 전표</div><div className="tabular font-semibold">{check.entries.toLocaleString("ko-KR")}건</div></div>
            <div><div className="text-slate-400">수입</div><div className="tabular font-semibold">{won(check.income)}</div></div>
            <div><div className="text-slate-400">지출</div><div className="tabular font-semibold">{won(check.expense)}</div></div>
          </div>
          {!check.ended && <Problem>아직 끝나지 않은 달이 들어 있습니다.</Problem>}
          {check.overlaps.length > 0 && <Problem>이미 마감된 기간과 겹칩니다: {check.overlaps.map((o) => `${o.start}~${o.end}`).join(", ")}</Problem>}
          {check.draftTotal > 0 && (
            <Problem>
              확정되지 않은 전표가 {check.draftTotal}건 있어 마감할 수 없습니다.{" "}
              <button onClick={onGoInbox} className="underline">검토함에서 정리</button>
              <div className="mt-1 text-[11px] text-rose-700/80">
                {check.drafts.slice(-12).reverse().map((d) => `${d.month} ${d.count}건`).join(" · ")}
                {check.drafts.length > 12 && ` 외 ${check.drafts.length - 12}개월`}
              </div>
            </Problem>
          )}
          {check.reviewSources > 0 && (
            <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
              전표로 만들지 않은 확인할 원본이 {check.reviewSources}건 있습니다. 마감은 할 수 있지만, 마감 뒤에는 이 기간에 전표로 넣을 수 없습니다.
            </p>
          )}
          {check.ok && (
            <div className="flex flex-col gap-2 rounded-lg bg-rose-50 p-2 text-xs text-rose-900 ring-1 ring-rose-200">
              <p className="font-semibold">마감은 되돌릴 수 없습니다.</p>
              <p>마감한 기간에는 거래를 추가·수정·삭제할 수 없고, 잘못된 거래는 열린 기간에 조정·취소 전표로만 고칠 수 있습니다.</p>
              <label className="flex flex-col gap-1">
                <span>확인을 위해 마지막 달 <b className="tabular">{check.to}</b> 을(를) 입력하세요</span>
                <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder={check.to} className="rounded-lg border border-rose-200 bg-white px-2 py-1 text-sm" />
              </label>
              <button disabled={busy || confirmText.trim() !== check.to} onClick={() => void close()}
                className="rounded-lg bg-rose-600 py-2 text-sm font-semibold text-white disabled:opacity-40">
                {busy ? "마감 중…" : `${check.start} ~ ${check.end} 마감`}
              </button>
            </div>
          )}
        </div>
      )}
      {message && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-rose-700">{message}</div>}
    </div>
  );
}

function Problem({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg bg-rose-50 p-2 text-xs text-rose-800">{children}</div>;
}

// ---------------------------------------------------------------- 소비/비소비 지출 분류
function ExpenseClassCard({ ledger, isAdmin, version, onChanged }: { ledger: LedgerSummary; isAdmin: boolean; version: number; onChanged: (msg: string) => void }) {
  const { data, error, reload } = useApi<AccountsResponse>(`/ledgers/${ledger.id}/accounts`, version);
  return (
    <Card title={`지출 분류 · ${ledger.name}`}>
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading /> : (
        <ExpenseClassForm key={data.accounts.filter((a) => a.nonConsumption).map((a) => a.id).join()} ledgerId={ledger.id} data={data} isAdmin={isAdmin}
          onSaved={(n) => { onChanged(`비소비지출 계정 ${n}개로 저장했습니다.`); reload(); }} />
      )}
    </Card>
  );
}

function ExpenseClassForm({ ledgerId, data, isAdmin, onSaved }: { ledgerId: string; data: AccountsResponse; isAdmin: boolean; onSaved: (n: number) => void }) {
  const leaves = useMemo(() => data.accounts.filter((a) => a.type === "EXPENSE" && a.postable), [data]);
  const saved = useMemo(() => new Set(leaves.filter((a) => a.nonConsumption).map((a) => a.id)), [leaves]);
  const [picked, setPicked] = useState<Set<string>>(saved);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const dirty = picked.size !== saved.size || [...picked].some((id) => !saved.has(id));

  const groups = new Map<string, typeof leaves>();
  for (const a of leaves) {
    const g = a.label.includes(" > ") ? a.label.split(" > ")[0]! : "기타";
    groups.set(g, [...(groups.get(g) ?? []), a]);
  }
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const recommend = () => setPicked(new Set(leaves.filter((a) => RECOMMENDED_NON_CONSUMPTION.includes(a.name)).map((a) => a.id)));
  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await apiSend("PUT", `/ledgers/${ledgerId}/expense-classes`, { nonConsumption: [...picked] });
      onSaved(picked.size);
    } catch (e) {
      setMessage(failureText(e));
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-slate-500">
        체크한 계정은 비소비지출(세금·이자·사회보험·가구 밖으로 보내는 돈 등), 나머지는 소비지출로 집계합니다(통계청 가계동향 기준). 보고서의 흑자액 = 수입 − 비소비지출 − 소비지출.
      </p>
      <div className="max-h-80 overflow-y-auto rounded-xl ring-1 ring-slate-200">
        {[...groups.entries()].map(([g, list]) => (
          <div key={g} className="border-b border-slate-100 px-3 py-2 last:border-0">
            <div className="mb-1 text-xs font-medium text-slate-400">{g}</div>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {list.map((a) => (
                <label key={a.id} className={`flex items-center gap-1.5 ${isAdmin ? "cursor-pointer" : ""}`}>
                  <input type="checkbox" disabled={!isAdmin} checked={picked.has(a.id)} onChange={() => toggle(a.id)} className="accent-teal-700" />
                  <span className={picked.has(a.id) ? "font-medium text-teal-800" : ""}>{a.name}</span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
      {isAdmin ? (
        <div className="flex items-center gap-2">
          <button onClick={recommend} className="rounded-lg px-3 py-1.5 text-teal-700 ring-1 ring-slate-200 hover:bg-slate-50">추천 선택</button>
          <span className="flex-1 text-xs text-slate-400">추천: {RECOMMENDED_NON_CONSUMPTION.join("·")}</span>
          <button disabled={busy || !dirty} onClick={() => void save()} className="rounded-lg bg-teal-700 px-4 py-1.5 font-semibold text-white disabled:bg-slate-300">
            {busy ? "저장 중…" : `저장 (${picked.size}개)`}
          </button>
        </div>
      ) : <p className="text-xs text-slate-400">분류는 관리자만 바꿀 수 있습니다.</p>}
      {message && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-rose-700">{message}</div>}
    </div>
  );
}
