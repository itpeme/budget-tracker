// 고정거래: 매월·매주·매년 반복되는 거래의 규칙. 때가 되면 회차 초안을 만들고(앱을 열 때), 사람이 확인해 확정한다.
// 이전 가계부에서 옮겨 온 규칙은 '확인 필요'로 들어와 있어, 기록 시작일을 정해 골라 켠다.
import { type ReactNode, useState } from "react";
import type { AccountsResponse, EntryDetail, LedgerSummary, RecurringResponse, RecurringRule, RecurringRunResult, RuleRequest, RuleStatusRequest } from "../../shared/api";
import { type Schedule, WEEKDAYS, nextOnOrAfter, occurrencesBetween, scheduleLabel } from "../../shared/schedule";
import { Sheet } from "../components/Sheet";
import { Card, Empty, ErrorBox, Loading, Pill } from "../components/ui";
import { apiSend, failureText, useApi } from "../lib/api";
import { type FormState, buildLines, emptyRow, nextKey, stateFromEntry, usableOn } from "../lib/entryModel";
import { entryFlow, entryTone, shortDate, todayKst, won } from "../lib/format";
import { AccountSelect, ExpenseFields, JournalFields, MODES, MoneyInput, Preview } from "./EntryForm";

const SIGN = { expense: "−", income: "+", transfer: "" } as const;
const WEEKDAY_KO = { SUN: "일", MON: "월", TUE: "화", WED: "수", THU: "목", FRI: "금", SAT: "토" } as const;

export function Recurring({ ledger, version, onChanged }: { ledger: LedgerSummary; version: number; onChanged: (msg: string) => void }) {
  const isAdmin = ledger.role === "ADMIN";
  const base = `/ledgers/${ledger.id}/recurring`;
  const { data, error, reload } = useApi<RecurringResponse>(base, version);
  const [editing, setEditing] = useState<RecurringRule | "new" | null>(null);
  const [showEnded, setShowEnded] = useState(false);
  const [upShown, setUpShown] = useState(8);

  /** 바꾼 뒤: 이미 때가 지난 회차가 있으면 바로 초안을 만들고 알린다 */
  const done = async (msg: string) => {
    let extra = "";
    try {
      const r = await apiSend<RecurringRunResult>("POST", `${base}/run`, {});
      if (r.created) extra = ` 회차 초안 ${r.created}건을 만들었습니다(검토함).`;
    } catch { /* 초안 만들기는 다음에 앱을 열 때 다시 한다 */ }
    onChanged(msg + extra);
  };
  const setStatus = async (r: RecurringRule, req: RuleStatusRequest, msg: string) => {
    try {
      await apiSend("POST", `${base}/${r.id}/status`, req);
      await done(msg);
    } catch (e) {
      alert(failureText(e));
    }
  };

  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const by = (st: RecurringRule["status"]) => data.rules.filter((r) => r.status === st);
  const [review, active, paused, ended] = [by("REVIEW"), by("ACTIVE"), by("PAUSED"), by("ENDED")];
  const today = todayKst();
  const upTotal = data.upcoming.reduce((s, u) => s + u.amount, 0);
  const btn = "rounded-lg px-2 py-1 text-xs whitespace-nowrap ring-1 ring-slate-200 hover:bg-slate-50";

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-slate-500">
          켜 둔 고정거래는 날짜가 되면 초안으로 만들어져 검토함에 들어옵니다. 금액을 확인하고 확정하세요. 건너뛸 회차는 초안에서 &lsquo;건너뛰기&rsquo;를 누릅니다.
        </p>
        {isAdmin && (
          <button onClick={() => setEditing("new")} className="shrink-0 rounded-xl bg-teal-700 px-3 py-2 font-semibold whitespace-nowrap text-white hover:bg-teal-800">
            + 고정거래 추가
          </button>
        )}
      </div>

      {review.length > 0 && (
        <ReviewCard key={`${data.defaultStart}:${review.length}`} base={base} rules={review} defaultStart={data.defaultStart} isAdmin={isAdmin}
          onEdit={setEditing} onEnd={(r) => void setStatus(r, { status: "ENDED" }, `${r.name}: 안 쓰는 규칙으로 정리했습니다.`)} onDone={done} />
      )}

      <Card title={`다가오는 31일 · ${data.upcoming.length}건`} extra={data.upcoming.length > 0 && <span className="tabular text-xs text-slate-500">합계 {won(upTotal)}</span>}>
        {data.upcoming.length === 0 ? <Empty>예정된 회차가 없습니다.</Empty> : (
          <ul className="divide-y divide-slate-100">
            {data.upcoming.slice(0, upShown).map((u) => (
              <li key={`${u.ruleId}:${u.date}`} className="flex items-center justify-between gap-2 py-1.5">
                <span className="flex min-w-0 items-center gap-2">
                  <span className={`tabular w-12 shrink-0 text-xs ${u.date <= today ? "font-semibold text-amber-700" : "text-slate-400"}`}>{shortDate(u.date)}</span>
                  <span className="truncate">{u.name}</span>
                </span>
                <span className="tabular whitespace-nowrap">{won(u.amount)}</span>
              </li>
            ))}
          </ul>
        )}
        {upShown < data.upcoming.length && (
          <button onClick={() => setUpShown((n) => n + 20)} className="mt-1 text-xs text-teal-700 hover:underline">더 보기 ({upShown}/{data.upcoming.length})</button>
        )}
      </Card>

      <Card title={`사용 중 ${active.length}개`}>
        {active.length === 0 ? <Empty>켜 둔 고정거래가 없습니다.</Empty> : (
          <div className="divide-y divide-slate-100">
            {active.map((r) => (
              <RuleRow key={r.id} rule={r}>
                {isAdmin && (
                  <div className="mt-1.5 flex gap-1.5">
                    <button className={btn} onClick={() => setEditing(r)}>수정</button>
                    <button className={btn} onClick={() => void setStatus(r, { status: "PAUSED" }, `${r.name}: 일시정지했습니다.`)}>일시정지</button>
                    <button className={`${btn} text-rose-600`} onClick={() => confirm(`${r.name}을(를) 종료할까요? 앞으로 회차를 만들지 않습니다.`) && void setStatus(r, { status: "ENDED" }, `${r.name}: 종료했습니다.`)}>종료</button>
                  </div>
                )}
              </RuleRow>
            ))}
          </div>
        )}
      </Card>

      {paused.length > 0 && (
        <Card title={`일시정지 ${paused.length}개`}>
          <div className="divide-y divide-slate-100">
            {paused.map((r) => (
              <RuleRow key={r.id} rule={r}>
                {isAdmin && (
                  <div className="mt-1.5 flex gap-1.5">
                    <button className={btn} onClick={() => setEditing(r)}>수정</button>
                    <button className={`${btn} text-teal-700`} onClick={() => void setStatus(r, { status: "ACTIVE", from: today }, `${r.name}: 다시 켰습니다(오늘부터).`)}>다시 켜기</button>
                    <button className={`${btn} text-rose-600`} onClick={() => void setStatus(r, { status: "ENDED" }, `${r.name}: 종료했습니다.`)}>종료</button>
                  </div>
                )}
              </RuleRow>
            ))}
          </div>
        </Card>
      )}

      {ended.length > 0 && (
        <Card title={`종료 ${ended.length}개`} extra={<button onClick={() => setShowEnded((v) => !v)} className="text-xs text-teal-700 hover:underline">{showEnded ? "접기" : "보기"}</button>}>
          {showEnded ? (
            <div className="divide-y divide-slate-100 opacity-80">
              {ended.map((r) => (
                <RuleRow key={r.id} rule={r}>
                  {isAdmin && (
                    <div className="mt-1.5 flex gap-1.5">
                      <button className={btn} onClick={() => setEditing(r)}>수정</button>
                      <button className={`${btn} text-teal-700`} onClick={() => void setStatus(r, { status: "ACTIVE", from: today }, `${r.name}: 다시 켰습니다(오늘부터).`)}>다시 켜기</button>
                    </div>
                  )}
                </RuleRow>
              ))}
            </div>
          ) : <p className="text-xs text-slate-400">끝난 고정거래입니다. 회차를 만들지 않습니다.</p>}
        </Card>
      )}

      {editing && (
        <RuleForm ledgerId={ledger.id} rule={editing === "new" ? undefined : editing} onClose={() => setEditing(null)}
          onSaved={(msg) => { setEditing(null); void done(msg); }} />
      )}
    </div>
  );
}

function RuleRow({ rule, leading, children }: { rule: RecurringRule; leading?: ReactNode; children?: ReactNode }) {
  const tone = entryTone(rule);
  return (
    <div className="flex items-start gap-3 py-2.5">
      {leading}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium">{rule.name}</span>
          {rule.drafts > 0 && <Pill tone="bg-amber-100 text-amber-800">확정 대기 {rule.drafts}</Pill>}
        </div>
        <div className="text-xs text-slate-500">
          {rule.schedule ? scheduleLabel(rule.schedule) : "일정 알 수 없음"} · {entryFlow(rule)}
        </div>
        {rule.status === "ACTIVE" && rule.nextRunDate && (
          <div className="text-xs text-slate-400">다음 회차 {shortDate(rule.nextRunDate)}{rule.endDate && ` · ${shortDate(rule.endDate)}까지`}</div>
        )}
        {rule.problems.length > 0 && <div className="text-xs text-rose-600">⚠ {rule.problems.join(" · ")}</div>}
        {rule.notes.length > 0 && <div className="line-clamp-2 text-[11px] text-slate-400">{rule.notes.join(" · ")}</div>}
        {children}
      </div>
      <span className="tabular shrink-0 pt-0.5 font-semibold whitespace-nowrap">{SIGN[tone]}{won(rule.amount)}</span>
    </div>
  );
}

// ---------------------------------------------------------------- 옮겨 온 규칙 확인
function ReviewCard({ base, rules, defaultStart, isAdmin, onEdit, onEnd, onDone }: {
  base: string; rules: RecurringRule[]; defaultStart: string; isAdmin: boolean;
  onEdit: (r: RecurringRule) => void; onEnd: (r: RecurringRule) => void; onDone: (msg: string) => Promise<void>;
}) {
  const [from, setFrom] = useState(defaultStart);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const ok = rules.filter((r) => r.problems.length === 0);
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const activate = async () => {
    if (!confirm(`고정거래 ${picked.size}개를 켭니다. ${from}부터의 회차를 초안으로 만듭니다. 계속할까요?`)) return;
    setBusy(true);
    let n = 0;
    for (const r of rules.filter((x) => picked.has(x.id))) {
      try {
        await apiSend("POST", `${base}/${r.id}/status`, { status: "ACTIVE", from } satisfies RuleStatusRequest);
        n++;
      } catch (e) {
        alert(`${r.name}에서 멈췄습니다: ${failureText(e)} (${n}개 켬)`);
        break;
      }
    }
    await onDone(`고정거래 ${n}개를 켰습니다.`);
    setBusy(false);
  };

  return (
    <Card title={`옮겨 온 고정거래 ${rules.length}개 · 확인 필요`} className="ring-amber-200">
      <div className="flex flex-col gap-3">
        <p className="text-xs text-slate-500">
          이전 가계부에서 진행 중이던 고정거래입니다. 금액과 계정을 확인해 쓸 것만 켜고, 끝난 것은 &lsquo;안 씀&rsquo;으로 정리하세요.
          옮겨 온 규칙의 지출은 &lsquo;미분류&rsquo;로 기록되니, 공동·개인을 정하려면 &lsquo;수정&rsquo;에서 고르세요.
        </p>
        {isAdmin && (
          <label className="flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-100">
            <span className="font-semibold">기록 시작일</span>
            <input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} className="rounded-lg border border-amber-200 bg-white px-2 py-1 text-sm" />
            <span className="basis-full">이 날짜부터의 회차만 초안으로 만듭니다. 그 전 회차는 마지막 잔액 맞추기에 이미 반영되어 있어 만들지 않습니다.</span>
          </label>
        )}
        <div className="divide-y divide-slate-100">
          {rules.map((r) => (
            <RuleRow key={r.id} rule={r}
              leading={isAdmin && (
                <input type="checkbox" aria-label={`${r.name} 선택`} disabled={r.problems.length > 0} checked={picked.has(r.id)} onChange={() => toggle(r.id)}
                  className="mt-1 accent-teal-700" />
              )}>
              {isAdmin && (
                <div className="mt-1.5 flex gap-1.5">
                  <button className="rounded-lg px-2 py-1 text-xs ring-1 ring-slate-200 hover:bg-slate-50" onClick={() => onEdit(r)}>수정</button>
                  <button className="rounded-lg px-2 py-1 text-xs text-rose-600 ring-1 ring-slate-200 hover:bg-rose-50" onClick={() => onEnd(r)}>안 씀</button>
                </div>
              )}
            </RuleRow>
          ))}
        </div>
        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <button onClick={() => setPicked(picked.size === ok.length ? new Set() : new Set(ok.map((r) => r.id)))}
              className="rounded-lg px-3 py-1.5 text-xs text-teal-700 ring-1 ring-slate-200 hover:bg-slate-50">
              {picked.size === ok.length && ok.length > 0 ? "선택 해제" : `문제 없는 ${ok.length}개 모두 선택`}
            </button>
            <span className="flex-1" />
            <button disabled={busy || picked.size === 0} onClick={() => void activate()}
              className="rounded-lg bg-teal-700 px-4 py-1.5 font-semibold text-white disabled:bg-slate-300">
              {busy ? "켜는 중…" : `선택한 ${picked.size}개 켜기`}
            </button>
          </div>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- 등록·수정
function RuleForm({ ledgerId, rule, onClose, onSaved }: { ledgerId: string; rule?: RecurringRule; onClose: () => void; onSaved: (msg: string) => void }) {
  const { data, error, reload } = useApi<AccountsResponse>(`/ledgers/${ledgerId}/accounts`);
  return (
    <Sheet title={rule ? "고정거래 수정" : "고정거래 추가"} onClose={onClose}>
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading /> : <RuleFields ledgerId={ledgerId} data={data} rule={rule} onSaved={onSaved} />}
    </Sheet>
  );
}

function initialState(rule: RecurringRule | undefined, today: string): FormState {
  const blank: FormState = {
    mode: "expense", date: today, time: null, title: "", memo: "", correctionReason: "", amount: 0,
    parts: [{ key: nextKey(), accountId: "", attr: "SHARED", amount: 0 }],
    payFrom: "", incomeAcct: "", depositTo: "", fromAcct: "", toAcct: "",
    rows: [emptyRow("D"), emptyRow("C")],
  };
  if (!rule) return blank;
  // 저장된 분개를 거래 입력과 같은 화면 상태로 연다(귀속이 없는 옮겨 온 규칙은 미분류)
  const asEntry = {
    date: today, time: null, title: rule.name, memo: rule.memo, correctionReason: null, lines: rule.lines,
    allocations: rule.allocations.map((a) => ({ ...a, memberId: a.memberId ?? null })),
  } as Pick<EntryDetail, "date" | "time" | "title" | "memo" | "correctionReason" | "lines" | "allocations"> as EntryDetail;
  return stateFromEntry(asEntry, blank);
}

function RuleFields({ ledgerId, data, rule, onSaved }: { ledgerId: string; data: AccountsResponse; rule?: RecurringRule; onSaved: (msg: string) => void }) {
  const today = todayKst();
  const [s, setS] = useState<FormState>(() => initialState(rule, today));
  const set = (patch: Partial<FormState>) => setS((cur) => ({ ...cur, ...patch }));
  const init: Schedule = rule?.schedule ?? { unit: "MONTH", day_of_month: Number(today.slice(8)) };
  const [unit, setUnit] = useState<Schedule["unit"]>(init.unit);
  const [day, setDay] = useState(init.unit === "WEEK" ? Number(today.slice(8)) : init.day_of_month);
  const [weekday, setWeekday] = useState<(typeof WEEKDAYS)[number]>(init.unit === "WEEK" ? init.weekday : "MON");
  const [month, setMonth] = useState(init.unit === "YEAR" ? init.month : Number(today.slice(5, 7)));
  const [start, setStart] = useState(rule?.startDate ?? today);
  const [end, setEnd] = useState(rule?.endDate ?? "");
  const [activate, setActivate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const schedule: Schedule = unit === "MONTH" ? { unit, day_of_month: day } : unit === "WEEK" ? { unit, weekday } : { unit, month, day_of_month: day };
  // 회차 초안은 시작일과 오늘 중 늦은 날 이후에 만들어지므로 그날 쓸 수 있는 계정만 보여 준다
  const probe = start > today ? start : today;
  const byId = new Map(data.accounts.map((a) => [a.id, a]));
  const avail = data.accounts.filter((a) => usableOn(a, probe, "SYSTEM"));
  const of = (...types: string[]) => avail.filter((a) => types.includes(a.type));
  const me = data.members.find((m) => m.isMe);
  const sel = { byId, date: probe };
  const built = buildLines(s, byId);
  const first = nextOnOrAfter(schedule, start);
  const past = rule ? 0 : occurrencesBetween(schedule, start, today).length;

  const submit = async () => {
    if (!s.title.trim()) return setMessage("이름을 입력하세요.");
    if ("error" in built) return setMessage(built.error);
    if (end && end < start) return setMessage("종료일은 시작일 이후여야 합니다.");
    const req: RuleRequest = {
      name: s.title.trim(), memo: s.memo.trim() || null, lines: built.lines, allocations: built.allocations,
      schedule, startDate: start, endDate: end || null, ...(rule ? {} : { activate }),
    };
    setBusy(true);
    setMessage(null);
    try {
      if (rule) await apiSend("PUT", `/ledgers/${ledgerId}/recurring/${rule.id}`, req);
      else await apiSend("POST", `/ledgers/${ledgerId}/recurring`, req);
      onSaved(rule ? `${req.name}: 고쳤습니다.` : `${req.name}: 고정거래를 추가했습니다.`);
    } catch (e) {
      setMessage(failureText(e));
      setBusy(false);
    }
  };
  const input = "w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-teal-600";

  return (
    <form className="flex flex-col gap-4 text-sm" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <div className="flex rounded-xl bg-slate-100 p-1" role="tablist" aria-label="거래 종류">
        {MODES.map((m) => (
          <button key={m.id} type="button" role="tab" aria-selected={s.mode === m.id} onClick={() => set({ mode: m.id })}
            className={`flex-1 rounded-lg py-1.5 ${s.mode === m.id ? "bg-white font-semibold text-teal-700 shadow-sm" : "text-slate-500"}`}>
            {m.label}
          </button>
        ))}
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-xs text-slate-500">이름 (전표 내용으로도 씁니다)</span>
        <input value={s.title} onChange={(e) => set({ title: e.target.value })} maxLength={100} placeholder="예: 용돈, 실손보험, 학원비" className={input} />
      </label>

      {s.mode !== "journal" && (
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">회차 금액</span>
          <div className="flex items-baseline gap-1 border-b-2 border-slate-200 focus-within:border-teal-600">
            <MoneyInput label="금액" value={s.amount} onChange={(amount) => set({ amount })} className="min-w-0 flex-1 bg-transparent py-1 text-right text-2xl font-semibold outline-none" />
            <span className="text-slate-500">원</span>
          </div>
        </label>
      )}

      {s.mode === "expense" && <ExpenseFields s={s} set={set} expenseAccts={of("EXPENSE")} moneyAccts={of("ASSET", "LIABILITY")} members={data.members} me={me} sel={sel} />}
      {s.mode === "income" && (
        <>
          <AccountSelect label="수입 분류" value={s.incomeAcct} onChange={(incomeAcct) => set({ incomeAcct })} accounts={of("INCOME")} groupBy="none" {...sel} />
          <AccountSelect label="입금 계좌" value={s.depositTo} onChange={(depositTo) => set({ depositTo })} accounts={of("ASSET", "LIABILITY")} groupBy="subtype" {...sel} />
        </>
      )}
      {s.mode === "transfer" && (
        <>
          <AccountSelect label="보내는 곳(출금)" value={s.fromAcct} onChange={(fromAcct) => set({ fromAcct })} accounts={of("ASSET", "LIABILITY")} groupBy="subtype" {...sel} />
          <AccountSelect label="받는 곳" value={s.toAcct} onChange={(toAcct) => set({ toAcct })} accounts={of("ASSET", "LIABILITY")} groupBy="subtype" {...sel} />
        </>
      )}
      {s.mode === "journal" && <JournalFields s={s} set={set} accounts={avail} members={data.members} me={me} sel={sel} />}

      <fieldset className="flex flex-col gap-2 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
        <legend className="text-xs text-slate-500">반복 일정</legend>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="반복 단위" value={unit} onChange={(e) => setUnit(e.target.value as Schedule["unit"])} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5">
            <option value="MONTH">매월</option>
            <option value="WEEK">매주</option>
            <option value="YEAR">매년</option>
          </select>
          {unit === "YEAR" && (
            <select aria-label="월" value={month} onChange={(e) => setMonth(Number(e.target.value))} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5">
              {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}월</option>)}
            </select>
          )}
          {unit === "WEEK" ? (
            <select aria-label="요일" value={weekday} onChange={(e) => setWeekday(e.target.value as (typeof WEEKDAYS)[number])} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5">
              {WEEKDAYS.map((w) => <option key={w} value={w}>{WEEKDAY_KO[w]}요일</option>)}
            </select>
          ) : (
            <select aria-label="날짜" value={day} onChange={(e) => setDay(Number(e.target.value))} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5">
              {Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{i + 1}일</option>)}
            </select>
          )}
          <span className="text-xs text-slate-500">{scheduleLabel(schedule)}</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-slate-500">시작일</span>
            <input type="date" value={start} onChange={(e) => e.target.value && setStart(e.target.value)} className={input} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-slate-500">종료일 (선택)</span>
            <input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} className={input} />
          </label>
        </div>
        {!rule && (
          <p className="text-xs text-slate-500">
            첫 회차 {first}
            {past > 0 && <span className="text-amber-700"> · 시작일이 지나 오늘까지의 {past}회차 초안을 바로 만듭니다</span>}
          </p>
        )}
      </fieldset>

      <label className="flex flex-col gap-1">
        <span className="text-xs text-slate-500">메모 (선택)</span>
        <textarea value={s.memo} onChange={(e) => set({ memo: e.target.value })} maxLength={1000} rows={2} className={input} />
      </label>

      {!rule && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} className="accent-teal-700" />
          <span>바로 켜기 <span className="text-xs text-slate-400">(끄면 일시정지 상태로 저장)</span></span>
        </label>
      )}
      {rule?.status === "REVIEW" && <p className="text-xs text-slate-500">저장해도 &lsquo;확인 필요&rsquo; 상태로 남습니다. 목록에서 골라 켜세요.</p>}

      {!("error" in built) && <Preview built={built} byId={byId} members={data.members} />}
      {message && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-rose-700">{message}</div>}

      <button type="submit" disabled={busy} className="rounded-xl bg-teal-700 py-3 font-semibold text-white hover:bg-teal-800 disabled:bg-slate-300">
        {busy ? "저장 중…" : rule ? "저장" : "추가"}
      </button>
    </form>
  );
}
