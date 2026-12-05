import { useMemo, useState } from "react";
import type { AccountOption, AccountsResponse, Attribution, CreateEntryRequest, MemberOption, WriteResult } from "../../shared/api";
import { Sheet } from "../components/Sheet";
import { ErrorBox, Loading } from "../components/ui";
import { apiSend, failureText, useApi } from "../lib/api";
import { SUBTYPE_LABEL, todayKst, won } from "../lib/format";

type Mode = "expense" | "income" | "transfer";
const MODES: { id: Mode; label: string }[] = [
  { id: "expense", label: "지출" },
  { id: "income", label: "수입" },
  { id: "transfer", label: "이체" },
];

interface Props {
  ledgerId: string;
  onClose: () => void;
  onSaved: (r: WriteResult) => void;
}

/** 거래 입력: 지출·수입·이체를 복식 분개로 바꿔 저장한다. */
export function EntryForm({ ledgerId, onClose, onSaved }: Props) {
  const { data, error, reload } = useApi<AccountsResponse>(`/ledgers/${ledgerId}/accounts`);
  return (
    <Sheet title="거래 추가" onClose={onClose}>
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading /> : <Form ledgerId={ledgerId} data={data} onSaved={onSaved} />}
    </Sheet>
  );
}

/** 장부별로 마지막에 고른 값을 기억한다 */
function useRemembered(ledgerId: string, key: string, valid: (v: string) => boolean): [string, (v: string) => void] {
  const storageKey = `entry:${ledgerId}:${key}`;
  const [value, setValue] = useState(() => {
    const v = localStorage.getItem(storageKey) ?? "";
    return valid(v) ? v : "";
  });
  return [value, (v) => {
    setValue(v);
    if (v) localStorage.setItem(storageKey, v);
  }];
}

function Form({ ledgerId, data, onSaved }: { ledgerId: string; data: AccountsResponse; onSaved: (r: WriteResult) => void }) {
  const usable = useMemo(() => data.accounts.filter((a) => a.usable), [data]);
  const byType = (...types: AccountOption["type"][]) => usable.filter((a) => types.includes(a.type));
  const expenseAccts = byType("EXPENSE");
  const incomeAccts = byType("INCOME");
  const moneyAccts = byType("ASSET", "LIABILITY");
  const has = (list: AccountOption[]) => (v: string) => list.some((a) => a.id === v);
  const me = data.members.find((m) => m.isMe);

  const [mode, setMode] = useRemembered(ledgerId, "mode", (v) => MODES.some((m) => m.id === v));
  const currentMode = (mode || "expense") as Mode;
  const [date, setDate] = useState(todayKst);
  const [amountText, setAmountText] = useState("");
  const [title, setTitle] = useState("");
  const [memo, setMemo] = useState("");
  const [category, setCategory] = useRemembered(ledgerId, "category", has(expenseAccts));
  const [payFrom, setPayFrom] = useRemembered(ledgerId, "payFrom", has(moneyAccts));
  const [incomeAcct, setIncomeAcct] = useRemembered(ledgerId, "income", has(incomeAccts));
  const [depositTo, setDepositTo] = useRemembered(ledgerId, "depositTo", has(moneyAccts));
  const [fromAcct, setFromAcct] = useRemembered(ledgerId, "from", has(moneyAccts));
  const [toAcct, setToAcct] = useRemembered(ledgerId, "to", has(moneyAccts));
  const [attribution, setAttribution] = useRemembered(ledgerId, "attribution", (v) => v === "SHARED" || v === "UNKNOWN" || data.members.some((m) => `P:${m.id}` === v));
  const attr = attribution || "SHARED";
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const amount = Number(amountText || "0");
  const future = date > todayKst();

  const pair: [string, string] =
    currentMode === "expense" ? [category, payFrom] : currentMode === "income" ? [depositTo, incomeAcct] : [toAcct, fromAcct];
  const missing =
    !amount ? "금액을 입력하세요."
    : !title.trim() ? "내용을 입력하세요."
    : !pair[0] || !pair[1] ? "계정을 고르세요."
    : pair[0] === pair[1] ? "같은 계정끼리는 옮길 수 없습니다."
    : null;

  const submit = async (post: boolean) => {
    if (missing) return setMessage(missing);
    const [debit, credit] = pair;
    let allocations: CreateEntryRequest["allocations"] = [];
    if (currentMode === "expense") {
      const [kind, memberId] = attr.startsWith("P:") ? ["PERSONAL" as Attribution, attr.slice(2)] : [attr as Attribution, null];
      allocations = [{ lineNo: 1, attribution: kind, memberId, amount }];
    }
    const req: CreateEntryRequest = {
      date, title: title.trim(), memo: memo.trim() || null, post, allocations,
      lines: [{ accountId: debit, debit: amount, credit: 0 }, { accountId: credit, debit: 0, credit: amount }],
    };
    setBusy(true);
    setMessage(null);
    try {
      onSaved(await apiSend<WriteResult>("POST", `/ledgers/${ledgerId}/entries`, req));
    } catch (e) {
      setMessage(failureText(e));
      setBusy(false);
    }
  };

  const input = "w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-teal-600";

  return (
    <form className="flex flex-col gap-4 text-sm" onSubmit={(e) => { e.preventDefault(); void submit(!future); }}>
      <div className="flex rounded-xl bg-slate-100 p-1" role="tablist" aria-label="거래 종류">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={currentMode === m.id}
            onClick={() => setMode(m.id)}
            className={`flex-1 rounded-lg py-1.5 ${currentMode === m.id ? "bg-white font-semibold text-teal-700 shadow-sm" : "text-slate-500"}`}
          >
            {m.label}
          </button>
        ))}
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-xs text-slate-500">금액</span>
        <div className="flex items-baseline gap-1 border-b-2 border-slate-200 focus-within:border-teal-600">
          <input
            autoFocus
            inputMode="numeric"
            aria-label="금액"
            value={amountText ? Number(amountText).toLocaleString("ko-KR") : ""}
            onChange={(e) => setAmountText(e.target.value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 13))}
            placeholder="0"
            className="tabular min-w-0 flex-1 bg-transparent py-1 text-right text-3xl font-semibold outline-none"
          />
          <span className="text-lg text-slate-500">원</span>
        </div>
      </label>

      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">날짜</span>
          <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className={input} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">내용</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} placeholder="예: 마트 장보기" className={input} />
        </label>
      </div>

      {currentMode === "expense" && (
        <>
          <AccountSelect label="분류" value={category} onChange={setCategory} accounts={expenseAccts} groupBy="parent" />
          <AccountSelect label="결제 수단" value={payFrom} onChange={setPayFrom} accounts={moneyAccts} groupBy="subtype" />
          <AttributionPicker value={attr} onChange={setAttribution} members={data.members} me={me} />
        </>
      )}
      {currentMode === "income" && (
        <>
          <AccountSelect label="수입 분류" value={incomeAcct} onChange={setIncomeAcct} accounts={incomeAccts} groupBy="none" />
          <AccountSelect label="입금 계좌" value={depositTo} onChange={setDepositTo} accounts={moneyAccts} groupBy="subtype" />
        </>
      )}
      {currentMode === "transfer" && (
        <>
          <AccountSelect label="보내는 곳(출금)" value={fromAcct} onChange={setFromAcct} accounts={moneyAccts} groupBy="subtype" />
          <AccountSelect label="받는 곳" value={toAcct} onChange={setToAcct} accounts={moneyAccts} groupBy="subtype" />
          <p className="-mt-2 text-xs text-slate-400">카드대금은 통장 → 카드, 대출 원금 상환은 통장 → 대출로 입력합니다. 소비로 집계되지 않습니다.</p>
        </>
      )}

      <label className="flex flex-col gap-1">
        <span className="text-xs text-slate-500">메모 (선택)</span>
        <textarea value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={1000} rows={2} className={input} />
      </label>

      {amount > 0 && pair[0] && pair[1] && pair[0] !== pair[1] && (
        <Preview debit={label(usable, pair[0])} credit={label(usable, pair[1])} amount={amount} />
      )}

      {message && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-rose-700">{message}</div>}
      {future && <p className="text-xs text-amber-700">오늘 이후 날짜는 확정할 수 없어 초안으로만 저장됩니다.</p>}

      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => void submit(false)} className="flex-1 rounded-xl py-3 text-teal-700 ring-1 ring-slate-200 hover:bg-slate-50 disabled:text-slate-400">
          초안 저장
        </button>
        <button type="submit" disabled={busy || future} className="flex-[2] rounded-xl bg-teal-700 py-3 font-semibold text-white hover:bg-teal-800 disabled:bg-slate-300">
          {busy ? "저장 중…" : "확정"}
        </button>
      </div>
    </form>
  );
}

const label = (list: AccountOption[], id: string) => list.find((a) => a.id === id)?.label ?? "";

const SUBTYPE_ORDER = ["BANK", "CARD_PAYABLE", "SAVINGS", "BANK_LEGACY", "RECEIVABLE", "LOAN", "PRIVATE_BORROWING", "INSURANCE", "INVESTMENT_LEGACY", "HOUSING_DEPOSIT"];
function subtypeRank(a: AccountOption): number {
  const i = SUBTYPE_ORDER.indexOf(a.subtype);
  return i < 0 ? SUBTYPE_ORDER.length : i;
}

function AccountSelect({ label: title, value, onChange, accounts, groupBy }: {
  label: string; value: string; onChange: (v: string) => void; accounts: AccountOption[]; groupBy: "parent" | "subtype" | "none";
}) {
  const groups = new Map<string, AccountOption[]>();
  // 결제·입금에 자주 쓰는 계정(통장·카드)을 앞에 둔다
  const sorted = groupBy === "subtype" ? [...accounts].sort((a, b) => subtypeRank(a) - subtypeRank(b)) : accounts;
  for (const a of sorted) {
    const g = groupBy === "parent" ? (a.label.includes(" > ") ? a.label.split(" > ")[0]! : "기타")
      : groupBy === "subtype" ? `${a.type === "LIABILITY" ? "부채 · " : ""}${SUBTYPE_LABEL[a.subtype] ?? a.subtype}`
      : "";
    groups.set(g, [...(groups.get(g) ?? []), a]);
  }
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-slate-500">{title}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-teal-600 ${value ? "" : "text-slate-400"}`}
      >
        <option value="">선택하세요</option>
        {[...groups.entries()].map(([g, list]) =>
          g ? (
            <optgroup key={g} label={g}>
              {list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </optgroup>
          ) : (
            list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)
          ),
        )}
      </select>
    </label>
  );
}

function AttributionPicker({ value, onChange, members, me }: { value: string; onChange: (v: string) => void; members: MemberOption[]; me?: MemberOption }) {
  const options = [
    { id: "SHARED", label: "공동" },
    ...(me ? [{ id: `P:${me.id}`, label: "내 개인" }] : []),
    ...members.filter((m) => !m.isMe).map((m) => ({ id: `P:${m.id}`, label: `${m.name} 개인` })),
    { id: "UNKNOWN", label: "미분류" },
  ];
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-xs text-slate-500">누구의 지출인가요?</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            aria-pressed={value === o.id}
            onClick={() => onChange(o.id)}
            className={`rounded-full px-3 py-1.5 ring-1 ${value === o.id ? "bg-teal-700 text-white ring-teal-700" : "text-slate-600 ring-slate-200 hover:bg-slate-50"}`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function Preview({ debit, credit, amount }: { debit: string; credit: string; amount: number }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
      <div className="mb-1 font-medium text-slate-400">분개 미리보기</div>
      <div className="flex justify-between"><span>차변 {debit}</span><span className="tabular">{won(amount)}</span></div>
      <div className="flex justify-between"><span>대변 {credit}</span><span className="tabular">{won(amount)}</span></div>
    </div>
  );
}
