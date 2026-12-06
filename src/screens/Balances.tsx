// 설정 > 잔액 맞추기(관리자): 해지된 계정에 남은 잔액을 해지일에 0으로, 쓰는 계정은 기준일 실제 잔액으로.
// 차액은 '마이그레이션 잔액조정'(자본)을 상대로 조정 전표를 만들어 바로 확정한다.
import { useMemo, useState } from "react";
import type { AccountBalance, BalancesResponse, LedgerSummary, ReconcileResult } from "../../shared/api";
import { Card, ErrorBox, Loading, Pill } from "../components/ui";
import { apiSend, failureText, useApi } from "../lib/api";
import { SUBTYPE_LABEL, parseWon, todayKst, won } from "../lib/format";

const label = (r: AccountBalance) => (r.parentName ? `${r.parentName} > ${r.name}` : r.name);

export function BalancesCard({ ledger, version, onChanged }: { ledger: LedgerSummary; version: number; onChanged: (msg: string) => void }) {
  const [date, setDate] = useState(todayKst);
  const [nonce, setNonce] = useState(0);
  const { data, error, reload } = useApi<BalancesResponse>(`/ledgers/${ledger.id}/balances?date=${date}`, version + nonce);
  return (
    <Card title={`잔액 맞추기 · ${ledger.name}`}>
      {ledger.role !== "ADMIN" ? <p className="text-xs text-slate-400">잔액 맞추기는 관리자만 할 수 있습니다.</p> : (
        <div className="flex flex-col gap-3">
          <p className="text-xs text-slate-500">
            은행·카드·보험 앱의 실제 잔액을 넣으면 장부와의 차액을 조정 전표로 확정합니다. 상대 계정은 자본의 &lsquo;{data?.counterAccount?.name ?? "마이그레이션 잔액조정"}&rsquo;입니다.
            부채는 남은 빚을 양수로 넣으세요.
          </p>
          <label className="flex items-center gap-2">
            <span className="text-slate-500">기준일</span>
            <input type="date" value={date} max={todayKst()} onChange={(e) => e.target.value && setDate(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1" />
          </label>
          {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading /> : (
            <BalancesForm key={`${data.date}:${nonce}:${version}`} ledgerId={ledger.id} data={data}
              onDone={(msg) => { onChanged(msg); setNonce((n) => n + 1); }} />
          )}
        </div>
      )}
    </Card>
  );
}

function BalancesForm({ ledgerId, data, onDone }: { ledgerId: string; data: BalancesResponse; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState("기준일 실제 잔액에 맞춤");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const leftovers = useMemo(() => data.rows.filter((r) => r.status !== "ACTIVE" && r.balance !== 0), [data]);
  const active = useMemo(() => data.rows.filter((r) => r.status === "ACTIVE"), [data]);

  const send = (r: AccountBalance, actual: number, why: string) =>
    apiSend<ReconcileResult>("POST", `/ledgers/${ledgerId}/reconciliations`, { accountId: r.accountId, date: r.asOf, actualBalance: actual, reason: why });

  const one = async (r: AccountBalance, actual: number, why: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await send(r, actual, why);
      onDone(res.difference === 0 ? `${r.name}: 장부와 일치합니다.` : `${r.name}: ${won(res.difference)} 조정했습니다.`);
    } catch (e) {
      setMessage(`${r.name}: ${failureText(e)}`);
      setBusy(false);
    }
  };
  const clearAll = async () => {
    if (!confirm(`해지된 계정 ${leftovers.length}개의 남은 잔액을 각 해지일에 0으로 정리할까요? 조정 전표 ${leftovers.length}건이 확정됩니다.`)) return;
    setBusy(true);
    setMessage(null);
    let done = 0;
    for (const r of leftovers) {
      try {
        await send(r, 0, "해지된 계정의 남은 잔액 정리(이전 데이터에 빠진 상환·반환)");
        done++;
      } catch (e) {
        alert(`${r.name}에서 멈췄습니다: ${failureText(e)} (${done}개까지 정리됨)`);
        break;
      }
    }
    onDone(`해지된 계정 ${done}개를 정리했습니다.`);
  };

  const cell = "py-1.5 pr-2";
  return (
    <div className="flex flex-col gap-4">
      {leftovers.length > 0 && (
        <section className="flex flex-col gap-2 rounded-xl bg-amber-50 p-3 ring-1 ring-amber-100">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-amber-900">해지된 계정에 남은 잔액 {leftovers.length}개</h3>
            <button disabled={busy} onClick={() => void clearAll()} className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">모두 해지일에 0으로</button>
          </div>
          <p className="text-xs text-amber-900/80">해지했는데 잔액이 남아 있는 계정입니다. 이전 장부에 상환·반환 거래가 빠진 경우가 많습니다.</p>
          <table className="w-full text-xs">
            <tbody className="divide-y divide-amber-100">
              {leftovers.map((r) => (
                <tr key={r.accountId}>
                  <td className={cell}>{label(r)} <span className="text-amber-800/60">{r.type === "ASSET" ? "자산" : "부채"}</span>{r.drafts > 0 && <Pill tone="bg-rose-100 text-rose-700">초안 {r.drafts}</Pill>}</td>
                  <td className={`${cell} tabular text-amber-800/70`}>{r.closedOn} 해지</td>
                  <td className={`${cell} tabular text-right font-semibold`}>{won(r.balance)}</td>
                  <td className="py-1.5 text-right">
                    <button disabled={busy} onClick={() => void one(r, 0, "해지된 계정의 남은 잔액 정리(이전 데이터에 빠진 상환·반환)")}
                      className="rounded-lg bg-white px-2 py-1 whitespace-nowrap ring-1 ring-amber-200 disabled:opacity-50">0으로</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <label className="flex flex-col gap-1 text-xs">
        <span className="text-slate-500">사유(조정 전표에 남습니다)</span>
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="rounded-lg border border-slate-200 px-2 py-1 text-sm" />
      </label>

      {(["ASSET", "LIABILITY"] as const).map((type) => (
        <section key={type}>
          <h3 className="mb-1 text-xs font-medium text-slate-400">{type === "ASSET" ? "자산 (가진 금액)" : "부채 (남은 빚)"}</h3>
          <table className="w-full">
            <thead className="text-left text-[11px] text-slate-400">
              <tr><th className="font-normal">계정</th><th className="text-right font-normal">장부</th><th className="w-36 pl-2 font-normal">실제</th><th className="text-right font-normal">차이</th><th /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {active.filter((r) => r.type === type).map((r) => {
                const raw = inputs[r.accountId] ?? "";
                const actual = parseWon(raw);
                const diff = actual === null ? null : actual - r.balance;
                return (
                  <tr key={r.accountId}>
                    <td className={cell}>
                      <div>{label(r)}</div>
                      <div className="text-[11px] text-slate-400">
                        {SUBTYPE_LABEL[r.subtype] ?? r.subtype}
                        {r.lastReconciled && ` · ${r.lastReconciled.date} 맞춤`}
                        {r.drafts > 0 && <span className="text-rose-600"> · 초안 {r.drafts}건 미반영</span>}
                      </div>
                    </td>
                    <td className={`${cell} tabular text-right whitespace-nowrap ${r.balance < 0 ? "text-rose-600" : ""}`}>{won(r.balance)}</td>
                    <td className="py-1.5 pl-2">
                      <input inputMode="numeric" aria-label={`${r.name} 실제 잔액`} value={raw} placeholder="실제 잔액"
                        onChange={(e) => setInputs((s) => ({ ...s, [r.accountId]: e.target.value }))}
                        className={`tabular w-full rounded-lg border px-2 py-1 text-right ${raw && actual === null ? "border-rose-300" : "border-slate-200"}`} />
                    </td>
                    <td className={`${cell} tabular text-right whitespace-nowrap ${diff ? "font-semibold text-amber-700" : "text-slate-400"}`}>
                      {diff === null ? "" : diff === 0 ? "일치" : `${diff > 0 ? "+" : ""}${won(diff)}`}
                    </td>
                    <td className="py-1.5 text-right">
                      <button disabled={busy || actual === null || !reason.trim()} onClick={() => actual !== null && void one(r, actual, reason.trim())}
                        className="rounded-lg px-2 py-1 text-xs whitespace-nowrap text-teal-700 ring-1 ring-slate-200 hover:bg-slate-50 disabled:opacity-40">맞추기</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ))}
      {message && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-rose-700">{message}</div>}
    </div>
  );
}
