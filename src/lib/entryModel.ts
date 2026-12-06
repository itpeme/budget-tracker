// 입력 화면의 상태 ↔ 분개(행 + 지출 귀속) 변환. 화면과 떨어진 순수 함수라 테스트에서 직접 부른다.
import type { AccountOption, Attribution, EntryDetail, NewAllocation, NewEntryLine } from "../../shared/api";

export type Mode = "expense" | "income" | "transfer" | "journal";

/** 귀속 선택값: "SHARED" | "UNKNOWN" | "P:<구성원 ID>" */
export type AttrValue = string;

export function decodeAttr(v: AttrValue): { attribution: Attribution; memberId: string | null } {
  return v.startsWith("P:") ? { attribution: "PERSONAL", memberId: v.slice(2) } : { attribution: v as Attribution, memberId: null };
}

export function encodeAttr(attribution: string, memberId: string | null): AttrValue {
  return attribution === "PERSONAL" && memberId ? `P:${memberId}` : attribution;
}

/** 지출 나눔 한 줄. 첫 줄 금액은 '합계 − 나머지 줄'로 정해진다. */
export interface Part {
  key: number;
  accountId: string;
  attr: AttrValue;
  amount: number;
}

/** 직접 분개 한 줄. 같은 계정·같은 쪽 줄은 한 분개 행으로 합치고, 비용이면 줄마다 귀속을 단다. */
export interface JRow {
  key: number;
  accountId: string;
  side: "D" | "C";
  amount: number;
  attr: AttrValue;
}

export interface FormState {
  mode: Mode;
  date: string;
  /** 화면에서 고치지 않는 값(가져온 거래의 시각)은 그대로 돌려보낸다 */
  time: string | null;
  title: string;
  memo: string;
  correctionReason: string;
  /** 지출·수입·이체 금액(지출이면 결제 합계) */
  amount: number;
  parts: Part[];
  payFrom: string;
  incomeAcct: string;
  depositTo: string;
  fromAcct: string;
  toAcct: string;
  rows: JRow[];
}

let seq = 0;
export const nextKey = () => ++seq;

export function emptyRow(side: JRow["side"] = "D"): JRow {
  return { key: nextKey(), accountId: "", side, amount: 0, attr: "SHARED" };
}

/** 그 날짜·출처의 전표를 확정할 때 쓸 수 있는 계정인지(DB 트리거 entry_post_validate와 같은 규칙) */
export function usableOn(a: AccountOption, date: string, origin: string): boolean {
  if (!a.postable) return false;
  if (a.openedOn && date < a.openedOn) return false;
  if (a.closedOn && date > a.closedOn) return false;
  // 해지된 계정은 가져온 거래가 해지일 이전 날짜일 때만
  return a.active || (origin === "IMPORT" && a.closedOn !== null);
}

const isMoney = (t?: string) => t === "ASSET" || t === "LIABILITY";

/** 지출 첫 줄(나머지) 금액 */
export function remainder(s: Pick<FormState, "amount" | "parts">): number {
  return s.amount - s.parts.slice(1).reduce((n, p) => n + p.amount, 0);
}

export type Built = { lines: NewEntryLine[]; allocations: NewAllocation[] } | { error: string };

/** 화면 상태 → 분개 행·귀속. 입력이 모자라면 사용자에게 보여 줄 문장을 돌려준다. */
export function buildLines(s: FormState, accounts: Map<string, AccountOption>): Built {
  const type = (id: string) => accounts.get(id)?.type;
  const two = (debit: string, credit: string): Built => {
    if (!s.amount) return { error: "금액을 입력하세요." };
    if (!debit || !credit) return { error: "계정을 고르세요." };
    if (debit === credit) return { error: "같은 계정끼리는 옮길 수 없습니다." };
    return { lines: [{ accountId: debit, debit: s.amount, credit: 0 }, { accountId: credit, debit: 0, credit: s.amount }], allocations: [] };
  };

  if (s.mode === "income") return two(s.depositTo, s.incomeAcct);
  if (s.mode === "transfer") return two(s.toAcct, s.fromAcct);

  if (s.mode === "expense") {
    if (!s.amount) return { error: "금액을 입력하세요." };
    if (!s.payFrom) return { error: "결제 수단을 고르세요." };
    if (s.parts.some((p) => !p.accountId)) return { error: "분류를 고르세요." };
    if (s.parts.slice(1).some((p) => p.amount <= 0)) return { error: "나눈 금액을 입력하세요." };
    const first = remainder(s);
    if (first <= 0) return { error: "나눈 금액의 합계가 결제 금액보다 큽니다." };
    const amounts = s.parts.map((p, i) => (i === 0 ? first : p.amount));
    const rows: Omit<JRow, "key">[] = s.parts.map((p, i) => ({ accountId: p.accountId, side: "D", amount: amounts[i]!, attr: p.attr }));
    return group([...rows, { accountId: s.payFrom, side: "C", amount: s.amount, attr: "" }], type);
  }

  // 직접 분개
  const rows = s.rows.filter((r) => r.accountId || r.amount);
  if (rows.some((r) => !r.accountId)) return { error: "계정을 고르세요." };
  if (rows.some((r) => r.amount <= 0)) return { error: "줄마다 금액을 입력하세요." };
  const sum = (side: JRow["side"]) => rows.filter((r) => r.side === side).reduce((n, r) => n + r.amount, 0);
  const built = group(rows, type);
  if ("error" in built) return built;
  if (built.lines.length < 2) return { error: "분개는 두 줄 이상이어야 합니다." };
  if (sum("D") !== sum("C")) return { error: `차변과 대변 합계가 ${Math.abs(sum("D") - sum("C")).toLocaleString("ko-KR")}원 다릅니다.` };
  return built;
}

/** 같은 (계정, 쪽) 줄을 한 분개 행으로 합치고, 비용 줄은 귀속(같은 귀속끼리 합침)을 붙인다. */
function group(rows: Omit<JRow, "key">[], type: (id: string) => string | undefined): Built {
  const lines: NewEntryLine[] = [];
  const allocations: NewAllocation[] = [];
  const lineOf = new Map<string, number>();
  for (const r of rows) {
    const k = `${r.side}:${r.accountId}`;
    let n = lineOf.get(k);
    if (n === undefined) {
      lines.push({ accountId: r.accountId, debit: 0, credit: 0 });
      n = lines.length;
      lineOf.set(k, n);
    }
    const line = lines[n - 1]!;
    if (r.side === "D") line.debit += r.amount;
    else line.credit += r.amount;
    if (type(r.accountId) === "EXPENSE") {
      const { attribution, memberId } = decodeAttr(r.attr || "UNKNOWN");
      const same = allocations.find((x) => x.lineNo === n && x.attribution === attribution && (x.memberId ?? null) === memberId);
      if (same) same.amount += r.amount;
      else allocations.push({ lineNo: n, attribution, memberId, amount: r.amount });
    }
  }
  if (lines.length > 20) return { error: "분개는 20줄까지 입력할 수 있습니다." };
  return { lines, allocations };
}

/** 저장된 전표 → 화면 상태. 지출·수입·이체 모양이 아니면 직접 분개로 연다. */
export function stateFromEntry(e: EntryDetail, base: FormState): FormState {
  const s: FormState = {
    ...base, date: e.date, time: e.time, title: e.title ?? "", memo: e.memo ?? "", correctionReason: e.correctionReason ?? "",
  };
  const debits = e.lines.filter((l) => l.debit > 0);
  const credits = e.lines.filter((l) => l.credit > 0);
  const allocsOf = (lineNo: number) => e.allocations.filter((a) => a.lineNo === lineNo);

  if (credits.length === 1 && isMoney(credits[0]!.type) && debits.length > 0 && debits.every((l) => l.type === "EXPENSE")) {
    const parts: Part[] = debits.flatMap((l) => {
      const xs = allocsOf(l.lineNo);
      return xs.length
        ? xs.map((x) => ({ key: nextKey(), accountId: l.accountId, attr: encodeAttr(x.attribution, x.memberId), amount: x.amount }))
        : [{ key: nextKey(), accountId: l.accountId, attr: "UNKNOWN", amount: l.debit }];
    });
    return { ...s, mode: "expense", amount: credits[0]!.credit, payFrom: credits[0]!.accountId, parts };
  }
  if (e.lines.length === 2 && debits.length === 1 && credits.length === 1) {
    const [d, c] = [debits[0]!, credits[0]!];
    if (isMoney(d.type) && c.type === "INCOME") return { ...s, mode: "income", amount: d.debit, depositTo: d.accountId, incomeAcct: c.accountId };
    if (isMoney(d.type) && isMoney(c.type)) return { ...s, mode: "transfer", amount: d.debit, toAcct: d.accountId, fromAcct: c.accountId };
  }
  const rows: JRow[] = e.lines.flatMap((l) => {
    const side = l.debit > 0 ? ("D" as const) : ("C" as const);
    const xs = l.type === "EXPENSE" ? allocsOf(l.lineNo) : [];
    return xs.length
      ? xs.map((x) => ({ key: nextKey(), accountId: l.accountId, side, amount: x.amount, attr: encodeAttr(x.attribution, x.memberId) }))
      : [{ key: nextKey(), accountId: l.accountId, side, amount: l.debit + l.credit, attr: "UNKNOWN" }];
  });
  return { ...s, mode: "journal", rows };
}
