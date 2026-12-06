// 보고서(손익·지출 귀속·순자산)와 월 마감, 비소비지출 분류.
// 집계는 모두 확정(POSTED) 전표 기준이다. 취소된 원거래와 취소 전표는 함께 들어가 서로 상쇄된다.
import { Hono } from "hono";
import type {
  ApiError,
  Attribution,
  BalanceSheetRow,
  CloseRequest,
  ClosingCheck,
  ClosingsResponse,
  ExpenseClassRequest,
  MemberOption,
  PeriodClosing,
  ReportAccount,
  ReportResponse,
} from "../shared/api";
import type { AppEnv } from "./auth";
import { Invalid, auditRow, body, run, todayKst } from "./write";

type DB = D1Database;

/** 비소비지출로 분류한 비용 계정의 subtype 값 */
export const NON_CONSUMPTION = "NON_CONSUMPTION";
const MAX_MONTHS = 240;

export const reportRoutes = new Hono<AppEnv>();

// ---------------------------------------------------------------- 기간
function isMonth(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
}
function monthEnd(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
}
function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to && out.length <= MAX_MONTHS; m = addMonths(m, 1)) out.push(m);
  return out;
}
/** from·to('YYYY-MM') 검사 → [첫날, 말일, 달 목록] */
function range(from: unknown, to: unknown): [string, string, string[]] {
  if (!isMonth(from) || !isMonth(to)) throw new Invalid("기간 형식이 올바르지 않습니다(YYYY-MM).");
  if (from > to) throw new Invalid("시작 달이 끝 달보다 늦습니다.");
  const months = monthsBetween(from, to);
  if (months.length > MAX_MONTHS) throw new Invalid(`기간은 ${MAX_MONTHS / 12}년까지 고를 수 있습니다.`);
  return [`${from}-01`, monthEnd(to), months];
}

const SIGNED = (incomeOrAsset: string) =>
  `CASE WHEN a.type IN (${incomeOrAsset}) THEN l.debit_minor-l.credit_minor ELSE l.credit_minor-l.debit_minor END`;

// ---------------------------------------------------------------- 보고서
reportRoutes.get("/:ledgerId/report", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), me = c.get("memberId");
  const [start, end, months] = range(c.req.query("from"), c.req.query("to"));
  const today = todayKst();
  const asOf = end < today ? end : today;

  // 분개 행을 먼저 장부·날짜로 거른 뒤 계정과 붙인다(상관 서브쿼리는 쓰지 않는다: dev-gotchas 참고).
  const lineJoin = `FROM journal_entries e JOIN journal_lines l ON l.ledger_id=e.ledger_id AND l.entry_id=e.id
                    JOIN accounts a ON a.ledger_id=l.ledger_id AND a.id=l.account_id
                    WHERE e.ledger_id=? AND e.status='POSTED'`;
  const [accts, flows, attr, bs, members, insurance, pending] = await db.batch([
    db.prepare(`SELECT id, name, parent_id, type, subtype FROM accounts WHERE ledger_id=? AND type IN ('INCOME','EXPENSE') ORDER BY type DESC, code`).bind(L),
    db.prepare(`SELECT substr(e.transaction_date,1,7) AS month, l.account_id, sum(${SIGNED("'EXPENSE'")}) AS amount
                ${lineJoin} AND e.transaction_date BETWEEN ? AND ? AND a.type IN ('INCOME','EXPENSE') GROUP BY 1,2`).bind(L, start, end),
    db.prepare(`SELECT substr(transaction_date,1,7) AS month, attribution_type, member_id, sum(expense_minor) AS amount
                FROM v_expense_attribution WHERE ledger_id=? AND transaction_date BETWEEN ? AND ? GROUP BY 1,2,3`).bind(L, start, end),
    // 순자산 추이·재무상태: 기준일까지 전체 기간의 월별·계정별 증감을 받아 누적한다
    db.prepare(`SELECT substr(e.transaction_date,1,7) AS month, a.id, a.name, a.type, a.subtype, a.status, sum(${SIGNED("'ASSET'")}) AS amount
                ${lineJoin} AND e.transaction_date<=? AND a.type IN ('ASSET','LIABILITY') GROUP BY 1,2`).bind(L, end),
    db.prepare(`SELECT m.id, u.display_name FROM ledger_members m JOIN users u ON u.id=m.user_id WHERE m.ledger_id=? ORDER BY m.role, u.display_name`).bind(L),
    db.prepare(`SELECT count(*) AS n FROM insurance_policies p WHERE p.ledger_id=? AND NOT EXISTS(
                  SELECT 1 FROM insurance_valuations v WHERE v.ledger_id=p.ledger_id AND v.policy_id=p.id AND v.status='CONFIRMED' AND v.as_of_date<=?)`).bind(L, asOf),
    db.prepare(`SELECT (SELECT count(*) FROM journal_entries WHERE ledger_id=?1 AND status<>'POSTED' AND transaction_date BETWEEN ?2 AND ?3) AS drafts,
                       (SELECT count(*) FROM source_transactions WHERE ledger_id=?1 AND review_status='REVIEW' AND transaction_date BETWEEN ?2 AND ?3) AS sources`).bind(L, start, end),
  ]);

  const accounts: ReportAccount[] = (accts!.results as { id: string; name: string; parent_id: string | null; type: "INCOME" | "EXPENSE"; subtype: string }[])
    .map((a) => ({ id: a.id, name: a.name, parentId: a.parent_id, type: a.type, nonConsumption: a.type === "EXPENSE" && a.subtype === NON_CONSUMPTION }));

  // 월말 누적 잔액
  type BsRow = { month: string; id: string; name: string; type: "ASSET" | "LIABILITY"; subtype: string; status: string; amount: number };
  const bsRows = bs!.results as BsRow[];
  const byMonth = new Map<string, { assets: number; liabilities: number }>();
  const balance = new Map<string, BsRow & { balance: number }>();
  for (const r of bsRows) {
    const t = byMonth.get(r.month) ?? { assets: 0, liabilities: 0 };
    if (r.type === "ASSET") t.assets += r.amount;
    else t.liabilities += r.amount;
    byMonth.set(r.month, t);
    const b = balance.get(r.id) ?? { ...r, balance: 0 };
    b.balance += r.amount;
    balance.set(r.id, b);
  }
  let assets = 0, liabilities = 0;
  const netAssets: ReportResponse["netAssets"] = [];
  const delta = [...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b));
  let i = 0;
  for (const m of months) {
    for (; i < delta.length && delta[i]![0] <= m; i++) {
      assets += delta[i]![1].assets;
      liabilities += delta[i]![1].liabilities;
    }
    netAssets.push({ month: m, assets, liabilities });
  }
  const balanceSheet: BalanceSheetRow[] = [...balance.values()]
    .filter((b) => b.balance !== 0)
    .map((b) => ({ accountId: b.id, name: b.name, type: b.type, subtype: b.subtype, balance: b.balance, closed: b.status !== "ACTIVE" }));

  const pend = pending!.results[0] as { drafts: number; sources: number };
  return c.json<ReportResponse>({
    from: months[0]!, to: months[months.length - 1]!, months, accounts,
    flows: (flows!.results as { month: string; account_id: string; amount: number }[])
      .filter((f) => f.amount !== 0).map((f) => ({ month: f.month, accountId: f.account_id, amount: f.amount })),
    attribution: (attr!.results as { month: string; attribution_type: Attribution; member_id: string | null; amount: number }[])
      .filter((x) => x.amount !== 0).map((x) => ({ month: x.month, attribution: x.attribution_type, memberId: x.member_id, amount: x.amount })),
    members: (members!.results as { id: string; display_name: string }[])
      .map((m): MemberOption => ({ id: m.id, name: m.display_name, role: "MEMBER", isMe: m.id === me })),
    netAssets, balanceSheet, asOf,
    unvaluedInsurance: (insurance!.results[0] as { n: number }).n,
    pending: { drafts: pend.drafts, reviewSources: pend.sources },
    classified: accounts.some((a) => a.nonConsumption),
  });
});

// ---------------------------------------------------------------- 월 마감
async function check(db: DB, L: string, from: string, to: string): Promise<ClosingCheck> {
  const [start, end] = range(from, to);
  const [overlaps, drafts, sources, totals] = await db.batch([
    db.prepare(`SELECT period_start AS start, period_end AS end FROM period_closings WHERE ledger_id=? AND period_start<=? AND period_end>=? ORDER BY period_start`).bind(L, end, start),
    db.prepare(`SELECT substr(transaction_date,1,7) AS month, count(*) AS count FROM journal_entries
                WHERE ledger_id=? AND status<>'POSTED' AND transaction_date BETWEEN ? AND ? GROUP BY 1 ORDER BY 1`).bind(L, start, end),
    db.prepare(`SELECT count(*) AS n FROM source_transactions WHERE ledger_id=? AND review_status='REVIEW' AND transaction_date BETWEEN ? AND ?`).bind(L, start, end),
    db.prepare(`SELECT count(DISTINCT e.id) AS entries,
                  coalesce(sum(CASE WHEN a.type='INCOME' THEN l.credit_minor-l.debit_minor END),0) AS income,
                  coalesce(sum(CASE WHEN a.type='EXPENSE' THEN l.debit_minor-l.credit_minor END),0) AS expense
                FROM journal_entries e JOIN journal_lines l ON l.ledger_id=e.ledger_id AND l.entry_id=e.id
                JOIN accounts a ON a.ledger_id=l.ledger_id AND a.id=l.account_id
                WHERE e.ledger_id=? AND e.status='POSTED' AND e.transaction_date BETWEEN ? AND ?`).bind(L, start, end),
  ]);
  const d = drafts!.results as { month: string; count: number }[];
  const t = totals!.results[0] as { entries: number; income: number; expense: number };
  const ov = overlaps!.results as { start: string; end: string }[];
  const ended = end < todayKst();
  const draftTotal = d.reduce((n, x) => n + x.count, 0);
  return {
    from, to, start, end, ended, overlaps: ov, drafts: d, draftTotal,
    reviewSources: (sources!.results[0] as { n: number }).n,
    entries: t.entries, income: t.income, expense: t.expense,
    ok: ended && ov.length === 0 && draftTotal === 0,
  };
}

reportRoutes.get("/:ledgerId/closings", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId");
  const [rows, first] = await db.batch([
    db.prepare(`SELECT p.id, p.period_start, p.period_end, p.closed_at, u.display_name, p.review_summary_json
                FROM period_closings p JOIN users u ON u.id=p.closed_by WHERE p.ledger_id=? ORDER BY p.period_start DESC`).bind(L),
    db.prepare("SELECT min(transaction_date) AS d FROM journal_entries WHERE ledger_id=?").bind(L),
  ]);
  const closings: PeriodClosing[] = (rows!.results as { id: string; period_start: string; period_end: string; closed_at: string; display_name: string; review_summary_json: string | null }[])
    .map((r) => ({
      id: r.id, start: r.period_start, end: r.period_end, closedAt: r.closed_at, closedBy: r.display_name,
      summary: r.review_summary_json ? (JSON.parse(r.review_summary_json) as ClosingCheck) : null,
    }));
  const firstMonth = (first!.results[0] as { d: string | null }).d?.slice(0, 7) ?? null;
  const lastEnd = closings.reduce<string | null>((m, x) => (m === null || x.end > m ? x.end : m), null);
  return c.json<ClosingsResponse>({
    closings, firstMonth,
    nextFrom: lastEnd ? addMonths(lastEnd.slice(0, 7), 1) : firstMonth,
    lastClosable: addMonths(todayKst().slice(0, 7), -1),
  });
});

/** 마감 전 점검(누구나 볼 수 있다) */
reportRoutes.get("/:ledgerId/closings/check", async (c) => {
  return c.json<ClosingCheck>(await check(c.env.DB, c.get("ledgerId"), c.req.query("from") ?? "", c.req.query("to") ?? ""));
});

/** 마감(관리자). 되돌릴 수 없다: 스키마가 period_closings의 수정·삭제를 막는다. */
reportRoutes.post("/:ledgerId/closings", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId");
  if (c.get("role") !== "ADMIN") return c.json<ApiError>({ error: "forbidden", message: "월 마감은 관리자만 할 수 있습니다." }, 403);
  const b = (await body(c)) as Partial<CloseRequest>;
  const summary = await check(db, L, b?.from ?? "", b?.to ?? "");
  if (b.confirm !== b.to) throw new Invalid(`확인란에 마지막 달(${b.to})을 그대로 입력하세요.`);
  if (summary.overlaps.length) return c.json<ApiError>({ error: "conflict", message: "이미 마감된 기간과 겹칩니다." }, 409);
  if (!summary.ended) return c.json<ApiError>({ error: "rejected", message: "아직 끝나지 않은 기간은 마감할 수 없습니다." }, 422);
  if (summary.draftTotal) return c.json<ApiError>({ error: "rejected", message: `기간 안에 확정되지 않은 전표가 ${summary.draftTotal}건 있어 마감할 수 없습니다. 검토함에서 먼저 정리하세요.` }, 422);

  const id = crypto.randomUUID();
  const r = await run([
    db.prepare(`INSERT INTO period_closings (id, ledger_id, period_start, period_end, closed_by, review_summary_json) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(id, L, summary.start, summary.end, user, JSON.stringify(summary)),
    auditRow(db, L, user, "PERIOD_CLOSE", "period_closing", id, { start: summary.start, end: summary.end, entries: summary.entries }),
  ], db);
  if (r) return c.json(r.body, r.status);
  return c.json({ id, start: summary.start, end: summary.end }, 201);
});

// ---------------------------------------------------------------- 비소비지출 분류
/** 비소비지출 계정 목록을 통째로 정한다(관리자). 목록에 없는 비용 계정은 소비지출이 된다. */
reportRoutes.put("/:ledgerId/expense-classes", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId");
  if (c.get("role") !== "ADMIN") return c.json<ApiError>({ error: "forbidden", message: "지출 분류는 관리자만 바꿀 수 있습니다." }, 403);
  const b = (await body(c)) as Partial<ExpenseClassRequest>;
  if (!Array.isArray(b?.nonConsumption) || b.nonConsumption.some((x) => typeof x !== "string")) throw new Invalid("요청 형식이 올바르지 않습니다.");
  const want = new Set(b.nonConsumption);
  const { results } = await db.prepare("SELECT id, subtype, is_postable FROM accounts WHERE ledger_id=? AND type='EXPENSE'")
    .bind(L).all<{ id: string; subtype: string; is_postable: number }>();
  const known = new Map(results.map((a) => [a.id, a]));
  for (const id of want) {
    const a = known.get(id);
    if (!a) throw new Invalid("이 장부의 비용 계정이 아닌 것이 있습니다.");
    if (!a.is_postable) throw new Invalid("상위 계정은 분류하지 않습니다. 하위 계정을 고르세요.");
  }
  const before = results.filter((a) => a.subtype === NON_CONSUMPTION).map((a) => a.id).sort();
  const changes = results.filter((a) => (a.subtype === NON_CONSUMPTION) !== want.has(a.id));
  if (changes.length === 0) return c.json({ nonConsumption: before });
  const after = [...want].sort();
  const r = await run([
    ...changes.map((a) =>
      db.prepare("UPDATE accounts SET subtype=? WHERE ledger_id=? AND id=?").bind(want.has(a.id) ? NON_CONSUMPTION : "GENERAL", L, a.id)),
    auditRow(db, L, user, "EXPENSE_CLASS_UPDATE", "ledger", L, { nonConsumption: after }, null, { nonConsumption: before }),
  ], db);
  if (r) return c.json(r.body, r.status);
  return c.json({ nonConsumption: after });
});
