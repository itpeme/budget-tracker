import { useMemo, useState } from "react";
import type { AccountOption, AccountsResponse, EntryDetail, MemberOption, UpdateEntryRequest, WriteResult } from "../../shared/api";
import { Sheet } from "../components/Sheet";
import { ErrorBox, Loading } from "../components/ui";
import { apiSend, failureText, useApi } from "../lib/api";
import {
  type AttrValue, type Built, type FormState, type JRow, type Mode, type Part,
  buildLines, emptyRow, nextKey, remainder, stateFromEntry, usableOn,
} from "../lib/entryModel";
import { KIND_LABEL, SUBTYPE_LABEL, todayKst, won } from "../lib/format";

export const MODES: { id: Mode; label: string }[] = [
  { id: "expense", label: "지출" },
  { id: "income", label: "수입" },
  { id: "transfer", label: "이체" },
  { id: "journal", label: "분개" },
];

const TYPE_LABEL: Record<string, string> = { ASSET: "자산", LIABILITY: "부채", EQUITY: "자본", INCOME: "수입", EXPENSE: "비용" };
/** 사유가 꼭 있어야 하는 전표 종류(스키마 CHECK와 같음) */
const NEEDS_REASON = ["ADJUSTMENT", "MIGRATION_ADJUSTMENT"];

interface Props {
  ledgerId: string;
  /** 있으면 이 초안을 고친다 */
  entry?: EntryDetail;
  onClose: () => void;
  onSaved: (r: WriteResult) => void;
}

/** 거래 입력·초안 수정: 지출(나눠 입력 포함)·수입·이체·직접 분개를 복식 분개로 바꿔 저장한다. */
export function EntryForm({ ledgerId, entry, onClose, onSaved }: Props) {
  const { data, error, reload } = useApi<AccountsResponse>(`/ledgers/${ledgerId}/accounts`);
  return (
    <Sheet title={entry ? `초안 수정 · ${KIND_LABEL[entry.kind] ?? entry.kind}` : "거래 추가"} onClose={onClose}>
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading /> : <Form ledgerId={ledgerId} data={data} entry={entry} onSaved={onSaved} />}
    </Sheet>
  );
}

// ---------------------------------------------------------------- 마지막에 고른 값(새 입력만)
const REMEMBER = ["mode", "category", "payFrom", "income", "depositTo", "from", "to", "attribution"] as const;
type RememberKey = (typeof REMEMBER)[number];
const storageKey = (ledgerId: string, k: RememberKey) => `entry:${ledgerId}:${k}`;

function initialState(ledgerId: string, data: AccountsResponse, entry?: EntryDetail): FormState {
  const today = todayKst();
  const blank: FormState = {
    mode: "expense", date: today, time: null, title: "", memo: "", correctionReason: "", amount: 0,
    parts: [{ key: nextKey(), accountId: "", attr: "SHARED", amount: 0 }],
    payFrom: "", incomeAcct: "", depositTo: "", fromAcct: "", toAcct: "",
    rows: [emptyRow("D"), emptyRow("C")],
  };
  if (entry) return stateFromEntry(entry, blank);

  const get = (k: RememberKey) => localStorage.getItem(storageKey(ledgerId, k)) ?? "";
  const acct = (k: RememberKey, ...types: AccountOption["type"][]) => {
    const v = get(k);
    return data.accounts.some((a) => a.id === v && types.includes(a.type) && usableOn(a, today, "MANUAL")) ? v : "";
  };
  const mode = get("mode");
  const attr = get("attribution");
  const attrOk = attr === "SHARED" || attr === "UNKNOWN" || data.members.some((m) => `P:${m.id}` === attr);
  return {
    ...blank,
    mode: MODES.some((m) => m.id === mode) ? (mode as Mode) : "expense",
    parts: [{ key: nextKey(), accountId: acct("category", "EXPENSE"), attr: attrOk ? attr : "SHARED", amount: 0 }],
    payFrom: acct("payFrom", "ASSET", "LIABILITY"),
    incomeAcct: acct("income", "INCOME"),
    depositTo: acct("depositTo", "ASSET", "LIABILITY"),
    fromAcct: acct("from", "ASSET", "LIABILITY"),
    toAcct: acct("to", "ASSET", "LIABILITY"),
  };
}

function remember(ledgerId: string, s: FormState) {
  const values: Record<RememberKey, string> = {
    mode: s.mode, category: s.parts[0]?.accountId ?? "", payFrom: s.payFrom, income: s.incomeAcct,
    depositTo: s.depositTo, from: s.fromAcct, to: s.toAcct, attribution: s.parts[0]?.attr ?? "",
  };
  for (const k of REMEMBER) if (values[k]) localStorage.setItem(storageKey(ledgerId, k), values[k]);
}

/** 분개 결과 → 직접 분개 줄(지출·수입·이체에서 분개 탭으로 넘어갈 때 이어서 고치도록) */
function rowsFromBuilt(b: Exclude<Built, { error: string }>): JRow[] {
  return b.lines.flatMap((l, i) => {
    const side = l.debit > 0 ? ("D" as const) : ("C" as const);
    const xs = b.allocations.filter((x) => x.lineNo === i + 1);
    return xs.length
      ? xs.map((x) => ({ key: nextKey(), accountId: l.accountId, side, amount: x.amount, attr: x.attribution === "PERSONAL" ? `P:${x.memberId}` : x.attribution }))
      : [{ key: nextKey(), accountId: l.accountId, side, amount: l.debit + l.credit, attr: "SHARED" }];
  });
}

// ---------------------------------------------------------------- 입력 화면
function Form({ ledgerId, data, entry, onSaved }: { ledgerId: string; data: AccountsResponse; entry?: EntryDetail; onSaved: (r: WriteResult) => void }) {
  const [s, setS] = useState<FormState>(() => initialState(ledgerId, data, entry));
  const set = (patch: Partial<FormState>) => setS((cur) => ({ ...cur, ...patch }));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const origin = entry?.origin ?? "MANUAL";
  const byId = useMemo(() => new Map(data.accounts.map((a) => [a.id, a])), [data]);
  const avail = useMemo(() => data.accounts.filter((a) => usableOn(a, s.date, origin)), [data, s.date, origin]);
  const of = (...types: AccountOption["type"][]) => avail.filter((a) => types.includes(a.type));
  const expenseAccts = of("EXPENSE"), incomeAccts = of("INCOME"), moneyAccts = of("ASSET", "LIABILITY");
  const me = data.members.find((m) => m.isMe);

  const built = buildLines(s, byId);
  const future = s.date > todayKst();
  const closed = data.closings.find((p) => s.date >= p.start && s.date <= p.end);
  const showReason = !!entry && (entry.kind !== "NORMAL" || !!entry.correctionReason);
  const reasonMissing = !!entry && NEEDS_REASON.includes(entry.kind) && !s.correctionReason.trim();

  const switchMode = (m: Mode) => {
    // 지금까지 입력한 분개를 분개 탭에서 이어서 고칠 수 있게 옮긴다
    if (m === "journal" && s.mode !== "journal" && !("error" in built)) set({ mode: m, rows: rowsFromBuilt(built) });
    else set({ mode: m });
  };

  const submit = async (post: boolean) => {
    if (closed) return setMessage("마감된 기간의 날짜입니다. 열린 기간의 날짜로 입력하세요.");
    if ("error" in built) return setMessage(built.error);
    if (!s.title.trim()) return setMessage("내용을 입력하세요.");
    if (reasonMissing) return setMessage("조정 사유를 입력하세요.");
    if (post && entry && entry.kind !== "NORMAL" && !confirm(`${KIND_LABEL[entry.kind] ?? entry.kind} 전표입니다. 금액과 계정을 확인했나요?
확정하면 고칠 수 없고 취소 전표로만 되돌릴 수 있습니다.`)) return;
    const req: UpdateEntryRequest = {
      date: s.date, time: s.time, title: s.title.trim(), memo: s.memo.trim() || null, post, ...built,
      ...(showReason ? { correctionReason: s.correctionReason.trim() || null } : {}),
    };
    setBusy(true);
    setMessage(null);
    try {
      const r = entry
        ? await apiSend<WriteResult>("PUT", `/ledgers/${ledgerId}/entries/${entry.id}`, req)
        : await apiSend<WriteResult>("POST", `/ledgers/${ledgerId}/entries`, req);
      if (!entry) remember(ledgerId, s);
      onSaved(r);
    } catch (e) {
      setMessage(failureText(e));
      setBusy(false);
    }
  };

  const input = "w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-teal-600";
  const sel = { byId, date: s.date };

  return (
    <form className="flex flex-col gap-4 text-sm" onSubmit={(e) => { e.preventDefault(); void submit(!future); }}>
      <div className="flex rounded-xl bg-slate-100 p-1" role="tablist" aria-label="거래 종류">
        {MODES.map((m) => (
          <button key={m.id} type="button" role="tab" aria-selected={s.mode === m.id} onClick={() => switchMode(m.id)}
            className={`flex-1 rounded-lg py-1.5 ${s.mode === m.id ? "bg-white font-semibold text-teal-700 shadow-sm" : "text-slate-500"}`}>
            {m.label}
          </button>
        ))}
      </div>

      {s.mode !== "journal" && (
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">{s.mode === "expense" && s.parts.length > 1 ? "결제 금액(합계)" : "금액"}</span>
          <div className="flex items-baseline gap-1 border-b-2 border-slate-200 focus-within:border-teal-600">
            <MoneyInput autoFocus={!entry} label="금액" value={s.amount} onChange={(amount) => set({ amount })}
              className="min-w-0 flex-1 bg-transparent py-1 text-right text-3xl font-semibold outline-none" />
            <span className="text-lg text-slate-500">원</span>
          </div>
        </label>
      )}

      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">날짜</span>
          <input type="date" value={s.date} onChange={(e) => e.target.value && set({ date: e.target.value })} className={input} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">내용</span>
          <input value={s.title} onChange={(e) => set({ title: e.target.value })} maxLength={100} placeholder="예: 마트 장보기" className={input} />
        </label>
      </div>

      {s.mode === "expense" && (
        <ExpenseFields s={s} set={set} expenseAccts={expenseAccts} moneyAccts={moneyAccts} members={data.members} me={me} sel={sel} />
      )}
      {s.mode === "income" && (
        <>
          <AccountSelect label="수입 분류" value={s.incomeAcct} onChange={(incomeAcct) => set({ incomeAcct })} accounts={incomeAccts} groupBy="none" {...sel} />
          <AccountSelect label="입금 계좌" value={s.depositTo} onChange={(depositTo) => set({ depositTo })} accounts={moneyAccts} groupBy="subtype" {...sel} />
        </>
      )}
      {s.mode === "transfer" && (
        <>
          <AccountSelect label="보내는 곳(출금)" value={s.fromAcct} onChange={(fromAcct) => set({ fromAcct })} accounts={moneyAccts} groupBy="subtype" {...sel} />
          <AccountSelect label="받는 곳" value={s.toAcct} onChange={(toAcct) => set({ toAcct })} accounts={moneyAccts} groupBy="subtype" {...sel} />
          <p className="-mt-2 text-xs text-slate-400">카드대금은 통장 → 카드, 대출 원금 상환은 통장 → 대출로 입력합니다. 소비로 집계되지 않습니다.</p>
        </>
      )}
      {s.mode === "journal" && <JournalFields s={s} set={set} accounts={avail} members={data.members} me={me} sel={sel} />}

      <label className="flex flex-col gap-1">
        <span className="text-xs text-slate-500">메모 (선택)</span>
        <textarea value={s.memo} onChange={(e) => set({ memo: e.target.value })} maxLength={1000} rows={2} className={input} />
      </label>

      {showReason && (
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">조정 사유{NEEDS_REASON.includes(entry!.kind) ? "" : " (선택)"}</span>
          <textarea value={s.correctionReason} onChange={(e) => set({ correctionReason: e.target.value })} maxLength={1000} rows={3} className={input} />
        </label>
      )}

      {!("error" in built) && <Preview built={built} byId={byId} members={data.members} />}

      {message && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-rose-700">{message}</div>}
      {future && <p className="text-xs text-amber-700">오늘 이후 날짜는 확정할 수 없어 초안으로만 저장됩니다.</p>}
      {closed && <p className="text-xs text-rose-700">{closed.start} ~ {closed.end}은(는) 마감된 기간이라 이 날짜로는 저장할 수 없습니다.</p>}

      <div className="flex gap-2">
        <button type="button" disabled={busy || !!closed} onClick={() => void submit(false)} className="flex-1 rounded-xl py-3 text-teal-700 ring-1 ring-slate-200 hover:bg-slate-50 disabled:text-slate-400">
          {entry ? "초안으로 저장" : "초안 저장"}
        </button>
        <button type="submit" disabled={busy || future || !!closed} className="flex-[2] rounded-xl bg-teal-700 py-3 font-semibold text-white hover:bg-teal-800 disabled:bg-slate-300">
          {busy ? "저장 중…" : entry ? "저장하고 확정" : "확정"}
        </button>
      </div>
    </form>
  );
}

export type Sel = { byId: Map<string, AccountOption>; date: string };

// ---------------------------------------------------------------- 지출(나눠 입력)
export function ExpenseFields({ s, set, expenseAccts, moneyAccts, members, me, sel }: {
  s: FormState; set: (p: Partial<FormState>) => void; expenseAccts: AccountOption[]; moneyAccts: AccountOption[];
  members: MemberOption[]; me?: MemberOption; sel: Sel;
}) {
  const setPart = (key: number, patch: Partial<Part>) => set({ parts: s.parts.map((p) => (p.key === key ? { ...p, ...patch } : p)) });
  const first = s.parts[0]!;
  const addPart = () => {
    // 흔한 경우(공동 + 개인)를 바로 쓰도록 첫 줄과 다른 귀속으로 시작한다
    const attr = first.attr === "SHARED" ? (me ? `P:${me.id}` : "UNKNOWN") : "SHARED";
    set({ parts: [...s.parts, { key: nextKey(), accountId: first.accountId, attr, amount: 0 }] });
  };
  const rest = remainder(s);

  return (
    <>
      <AccountSelect label="결제 수단" value={s.payFrom} onChange={(payFrom) => set({ payFrom })} accounts={moneyAccts} groupBy="subtype" {...sel} />
      {s.parts.length === 1 ? (
        <>
          <AccountSelect label="분류" value={first.accountId} onChange={(accountId) => setPart(first.key, { accountId })} accounts={expenseAccts} groupBy="parent" {...sel} />
          <AttributionPicker value={first.attr} onChange={(attr) => setPart(first.key, { attr })} members={members} me={me} />
          <button type="button" onClick={addPart} className="-mt-2 self-start text-xs text-teal-700 hover:underline">
            + 나눠서 입력 (분류별·공동/개인별)
          </button>
        </>
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-xs text-slate-500">나눠 입력 · 첫 줄은 남은 금액이 자동으로 들어갑니다</legend>
          {s.parts.map((p, i) => (
            <div key={p.key} className="flex flex-col gap-2 rounded-xl bg-slate-50 p-2.5 ring-1 ring-slate-200">
              <div className="flex gap-2">
                <div className="min-w-0 flex-1">
                  <AccountSelect label={`분류 ${i + 1}`} hideLabel value={p.accountId} onChange={(accountId) => setPart(p.key, { accountId })} accounts={expenseAccts} groupBy="parent" {...sel} />
                </div>
                {i > 0 && (
                  <button type="button" aria-label={`${i + 1}번째 줄 삭제`} onClick={() => set({ parts: s.parts.filter((x) => x.key !== p.key) })}
                    className="h-9 w-9 shrink-0 rounded-lg text-lg text-slate-400 hover:bg-white hover:text-rose-600">×</button>
                )}
              </div>
              <div className="flex gap-2">
                <AttrSelect value={p.attr} onChange={(attr) => setPart(p.key, { attr })} members={members} me={me} />
                {i === 0 ? (
                  <div className={`tabular flex flex-1 items-center justify-end rounded-lg px-3 py-2 ${rest > 0 ? "text-slate-600" : "bg-rose-50 text-rose-700"}`}
                    aria-label="남은 금액">
                    {won(rest)}
                  </div>
                ) : (
                  <MoneyInput label={`${i + 1}번째 금액`} value={p.amount} onChange={(amount) => setPart(p.key, { amount })}
                    className="tabular min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-right outline-none focus:border-teal-600" />
                )}
              </div>
            </div>
          ))}
          <button type="button" onClick={addPart} className="self-start text-xs text-teal-700 hover:underline">+ 한 줄 더</button>
        </fieldset>
      )}
    </>
  );
}

// ---------------------------------------------------------------- 직접 분개
export function JournalFields({ s, set, accounts, members, me, sel }: {
  s: FormState; set: (p: Partial<FormState>) => void; accounts: AccountOption[]; members: MemberOption[]; me?: MemberOption; sel: Sel;
}) {
  const setRow = (key: number, patch: Partial<JRow>) => set({ rows: s.rows.map((r) => (r.key === key ? { ...r, ...patch } : r)) });
  const sum = (side: JRow["side"]) => s.rows.filter((r) => r.side === side).reduce((n, r) => n + r.amount, 0);
  const [d, c] = [sum("D"), sum("C")];

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-xs text-slate-500">분개 · 비용 계정 줄에는 누구의 지출인지 고릅니다</legend>
      {s.rows.map((r, i) => (
        <div key={r.key} className="flex flex-col gap-2 rounded-xl bg-slate-50 p-2.5 ring-1 ring-slate-200">
          <div className="flex gap-2">
            <div className="flex shrink-0 rounded-lg bg-white p-0.5 ring-1 ring-slate-200" role="group" aria-label={`${i + 1}번째 줄 차변·대변`}>
              {(["D", "C"] as const).map((side) => (
                <button key={side} type="button" aria-pressed={r.side === side} onClick={() => setRow(r.key, { side })}
                  className={`rounded-md px-2 py-1 text-xs ${r.side === side ? "bg-teal-700 text-white" : "text-slate-500"}`}>
                  {side === "D" ? "차변" : "대변"}
                </button>
              ))}
            </div>
            <div className="min-w-0 flex-1">
              <AccountSelect label={`${i + 1}번째 줄 계정`} hideLabel value={r.accountId} onChange={(accountId) => setRow(r.key, { accountId })} accounts={accounts} groupBy="type" {...sel} />
            </div>
            <button type="button" aria-label={`${i + 1}번째 줄 삭제`} disabled={s.rows.length <= 2} onClick={() => set({ rows: s.rows.filter((x) => x.key !== r.key) })}
              className="h-9 w-9 shrink-0 rounded-lg text-lg text-slate-400 hover:bg-white hover:text-rose-600 disabled:invisible">×</button>
          </div>
          <div className="flex gap-2">
            {sel.byId.get(r.accountId)?.type === "EXPENSE" ? (
              <AttrSelect value={r.attr} onChange={(attr) => setRow(r.key, { attr })} members={members} me={me} />
            ) : <div className="flex-1" />}
            <MoneyInput label={`${i + 1}번째 줄 금액`} value={r.amount} onChange={(amount) => setRow(r.key, { amount })}
              className="tabular min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-right outline-none focus:border-teal-600" />
          </div>
        </div>
      ))}
      <div className="flex items-center justify-between">
        <button type="button" onClick={() => set({ rows: [...s.rows, emptyRow(d > c ? "C" : "D")] })} className="text-xs text-teal-700 hover:underline">+ 줄 추가</button>
        <span className={`tabular text-xs ${d === c ? "text-slate-500" : "text-rose-600"}`}>
          차변 {won(d)} · 대변 {won(c)}{d !== c && ` · 차이 ${won(Math.abs(d - c))}`}
        </span>
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------- 공용 입력 부품
export function MoneyInput({ value, onChange, label, className, autoFocus }: {
  value: number; onChange: (v: number) => void; label: string; className: string; autoFocus?: boolean;
}) {
  return (
    <input autoFocus={autoFocus} inputMode="numeric" aria-label={label} placeholder="0" className={`tabular ${className}`}
      value={value ? value.toLocaleString("ko-KR") : ""}
      onChange={(e) => onChange(Number(e.target.value.replace(/\D/g, "").slice(0, 13)) || 0)} />
  );
}

const SUBTYPE_ORDER = ["BANK", "CARD_PAYABLE", "SAVINGS", "BANK_LEGACY", "RECEIVABLE", "LOAN", "PRIVATE_BORROWING", "INSURANCE", "INVESTMENT_LEGACY", "HOUSING_DEPOSIT"];
function subtypeRank(a: AccountOption): number {
  const i = SUBTYPE_ORDER.indexOf(a.subtype);
  return i < 0 ? SUBTYPE_ORDER.length : i;
}

export function AccountSelect({ label: title, hideLabel, value, onChange, accounts, groupBy, byId, date }: {
  label: string; hideLabel?: boolean; value: string; onChange: (v: string) => void; accounts: AccountOption[];
  groupBy: "parent" | "subtype" | "type" | "none";
} & Sel) {
  const groups = new Map<string, AccountOption[]>();
  // 결제·입금에 자주 쓰는 계정(통장·카드)을 앞에 둔다
  const sorted = groupBy === "subtype" ? [...accounts].sort((a, b) => subtypeRank(a) - subtypeRank(b)) : accounts;
  for (const a of sorted) {
    const g = groupBy === "parent" ? (a.label.includes(" > ") ? a.label.split(" > ")[0]! : "기타")
      : groupBy === "subtype" ? `${a.type === "LIABILITY" ? "부채 · " : ""}${SUBTYPE_LABEL[a.subtype] ?? a.subtype}`
      : groupBy === "type" ? TYPE_LABEL[a.type] ?? a.type
      : "";
    groups.set(g, [...(groups.get(g) ?? []), a]);
  }
  // 고친 날짜에 쓸 수 없게 된 계정(또는 옮겨 온 거래의 해지 계정)도 선택값으로는 보여 준다
  const stray = value && !accounts.some((a) => a.id === value) ? byId.get(value) : undefined;
  const optionText = (a: AccountOption) => (groupBy === "type" ? a.label : a.name);
  return (
    <label className="flex flex-col gap-1">
      <span className={hideLabel ? "sr-only" : "text-xs text-slate-500"}>{title}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}
        className={`w-full rounded-xl border bg-white px-3 py-2 text-sm outline-none focus:border-teal-600 ${value ? "" : "text-slate-400"} ${stray ? "border-amber-400" : "border-slate-200"}`}>
        <option value="">선택하세요</option>
        {stray && <option value={stray.id}>{stray.label} (⚠ {date}에 확정 불가)</option>}
        {[...groups.entries()].map(([g, list]) =>
          g ? (
            <optgroup key={g} label={g}>
              {list.map((a) => <option key={a.id} value={a.id}>{optionText(a)}</option>)}
            </optgroup>
          ) : (
            list.map((a) => <option key={a.id} value={a.id}>{optionText(a)}</option>)
          ),
        )}
      </select>
    </label>
  );
}

function attrOptions(members: MemberOption[], me: MemberOption | undefined, value: AttrValue) {
  const options = [
    { id: "SHARED", label: "공동" },
    ...(me ? [{ id: `P:${me.id}`, label: "내 개인" }] : []),
    ...members.filter((m) => !m.isMe).map((m) => ({ id: `P:${m.id}`, label: `${m.name} 개인` })),
    { id: "UNKNOWN", label: "미분류" },
  ];
  // 지금은 구성원이 아닌 사람의 개인 지출로 저장된 초안
  if (value && !options.some((o) => o.id === value)) options.push({ id: value, label: "이전 구성원 개인" });
  return options;
}

function AttributionPicker({ value, onChange, members, me }: { value: AttrValue; onChange: (v: AttrValue) => void; members: MemberOption[]; me?: MemberOption }) {
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-xs text-slate-500">누구의 지출인가요?</legend>
      <div className="flex flex-wrap gap-2">
        {attrOptions(members, me, value).map((o) => (
          <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}
            className={`rounded-full px-3 py-1.5 ring-1 ${value === o.id ? "bg-teal-700 text-white ring-teal-700" : "text-slate-600 ring-slate-200 hover:bg-slate-50"}`}>
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function AttrSelect({ value, onChange, members, me }: { value: AttrValue; onChange: (v: AttrValue) => void; members: MemberOption[]; me?: MemberOption }) {
  return (
    <select aria-label="누구의 지출" value={value} onChange={(e) => onChange(e.target.value)}
      className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm outline-none focus:border-teal-600">
      {attrOptions(members, me, value).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
    </select>
  );
}

export function Preview({ built, byId, members }: { built: Exclude<Built, { error: string }>; byId: Map<string, AccountOption>; members: MemberOption[] }) {
  const name = (id: string) => byId.get(id)?.label ?? "";
  const who = (a: string, m?: string | null) =>
    a === "SHARED" ? "공동" : a === "UNKNOWN" ? "미분류" : `${members.find((x) => x.id === m)?.isMe ? "내" : members.find((x) => x.id === m)?.name ?? "이전 구성원"} 개인`;
  const split = built.allocations.length > 1;
  return (
    <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
      <div className="mb-1 font-medium text-slate-400">분개 미리보기</div>
      {built.lines.map((l, i) => (
        <div key={i}>
          <div className="flex justify-between gap-2">
            <span>{l.debit ? "차변" : "대변"} {name(l.accountId)}</span>
            <span className="tabular">{won(l.debit || l.credit)}</span>
          </div>
          {split && built.allocations.filter((x) => x.lineNo === i + 1).map((x, j) => (
            <div key={j} className="flex justify-between pl-4 text-slate-400">
              <span>└ {who(x.attribution, x.memberId)}</span>
              <span className="tabular">{won(x.amount)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
