// 장부 읽기 API. 쓰기는 ./write.ts
import { Hono } from "hono";
import type {
  AccountOption,
  AccountsResponse,
  ApiError,
  Attribution,
  BalanceRow,
  EntryDetail,
  EntryLine,
  EntryStatus,
  EntrySummary,
  HomeResponse,
  InboxResponse,
  SourceInfo,
  TransactionsResponse,
} from "../shared/api";
import { type AppEnv, requireLedgerMember } from "./auth";
import { balanceRoutes } from "./balances";
import { memberRoutes } from "./members";
import { recurringRoutes } from "./recurring";
import { NON_CONSUMPTION, reportRoutes } from "./reports";
import { writeRoutes } from "./write";

type DB = D1Database;

// ---------------------------------------------------------------- 공용
/** 'YYYY-MM' → [첫날, 말일] */
export function monthRange(month: string): [string, string] | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return [`${month}-01`, `${month}-${String(last).padStart(2, "0")}`];
}

/** 한국 시간 기준 이번 달 */
export function currentMonth(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 7);
}

const ACCOUNT_LABEL = "CASE WHEN p.name IS NULL THEN a.name ELSE p.name || ' > ' || a.name END";

interface EntryRow {
  id: string;
  transaction_date: string;
  transaction_time: string | null;
  title: string | null;
  status: EntryStatus;
  entry_kind: string;
  origin: string;
}

const ENTRY_COLS = "e.id, e.transaction_date, e.transaction_time, e.title, e.status, e.entry_kind, e.origin";

/** 전표 목록에 분개 행을 붙인다(ID는 json_each로 넘겨 바인딩 개수 제한을 피한다). */
async function withLines(db: DB, ledgerId: string, rows: EntryRow[]): Promise<EntrySummary[]> {
  if (rows.length === 0) return [];
  const { results } = await db.prepare(
    `SELECT l.entry_id, l.line_no, l.account_id, ${ACCOUNT_LABEL} AS account, a.type, l.debit_minor, l.credit_minor
     FROM journal_lines l JOIN accounts a ON a.ledger_id=l.ledger_id AND a.id=l.account_id
     LEFT JOIN accounts p ON p.ledger_id=a.ledger_id AND p.id=a.parent_id
     WHERE l.ledger_id=? AND l.entry_id IN (SELECT value FROM json_each(?))
     ORDER BY l.entry_id, l.line_no`,
  ).bind(ledgerId, JSON.stringify(rows.map((r) => r.id))).all<{
    entry_id: string; line_no: number; account_id: string; account: string; type: EntryLine["type"];
    debit_minor: number; credit_minor: number;
  }>();
  const byEntry = new Map<string, EntryLine[]>();
  for (const l of results) {
    const list = byEntry.get(l.entry_id) ?? [];
    list.push({ lineNo: l.line_no, accountId: l.account_id, account: l.account, type: l.type, debit: l.debit_minor, credit: l.credit_minor });
    byEntry.set(l.entry_id, list);
  }
  return rows.map((r) => {
    const lines = byEntry.get(r.id) ?? [];
    return {
      id: r.id, date: r.transaction_date, time: r.transaction_time, title: r.title, status: r.status,
      kind: r.entry_kind, origin: r.origin, amount: lines.reduce((s, l) => s + l.debit, 0), lines,
    };
  });
}

function parseJson(text: string | null): Record<string, unknown> {
  try {
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

interface SourceRow {
  id: string; source_type: string; record_kind: string; transaction_date: string | null; raw_amount_minor: number | null;
  review_status: string; raw_payload_json: string;
}
const SOURCE_COLS = "s.id, s.source_type, s.record_kind, s.transaction_date, s.raw_amount_minor, s.review_status, s.raw_payload_json";

interface Evidence { reasons: string[]; tier: string | null }

/**
 * 원본별 이전 판정(migration_mappings.evidence_json). target_id에는 인덱스가 없어
 * 행마다 상관 서브쿼리로 찾으면 매핑 전체를 반복해 훑으므로(검토함 6초), ID 목록으로 한 번에 읽는다.
 */
async function evidenceFor(db: DB, ledgerId: string, sourceIds: string[]): Promise<Map<string, Evidence>> {
  const map = new Map<string, Evidence>();
  if (sourceIds.length === 0) return map;
  const { results } = await db.prepare(
    `SELECT target_id, evidence_json FROM migration_mappings
     WHERE ledger_id=? AND entity_kind IN ('TRANSACTION','OPENING') AND target_id IN (SELECT value FROM json_each(?))`,
  ).bind(ledgerId, JSON.stringify(sourceIds)).all<{ target_id: string; evidence_json: string | null }>();
  for (const r of results) {
    if (map.has(r.target_id)) continue;
    const ev = parseJson(r.evidence_json);
    map.set(r.target_id, {
      reasons: Array.isArray(ev.reasons) ? (ev.reasons as string[]) : [],
      tier: typeof ev.tier === "string" ? ev.tier : null,
    });
  }
  return map;
}

function toSource(r: SourceRow, evidence: Map<string, Evidence>): SourceInfo {
  const ev = evidence.get(r.id);
  return {
    id: r.id, sourceType: r.source_type, recordKind: r.record_kind, date: r.transaction_date, amount: r.raw_amount_minor,
    reviewStatus: r.review_status, raw: parseJson(r.raw_payload_json), reasons: ev?.reasons ?? [], tier: ev?.tier ?? null,
  };
}

// ---------------------------------------------------------------- 라우트
export const ledgerRoutes = new Hono<AppEnv>();
ledgerRoutes.use("/:ledgerId/*", requireLedgerMember);
ledgerRoutes.route("/", writeRoutes);
ledgerRoutes.route("/", reportRoutes);
ledgerRoutes.route("/", memberRoutes);
ledgerRoutes.route("/", balanceRoutes);
ledgerRoutes.route("/", recurringRoutes);

/** 입력 화면용 계정·구성원 목록 */
ledgerRoutes.get("/:ledgerId/accounts", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), me = c.get("memberId");
  const [accts, members, closings] = await db.batch([
    db.prepare(`SELECT a.id, a.name, ${ACCOUNT_LABEL} AS label, a.type, a.subtype, a.parent_id, a.is_postable, a.status, a.opened_on, a.closed_on
                FROM accounts a LEFT JOIN accounts p ON p.ledger_id=a.ledger_id AND p.id=a.parent_id
                WHERE a.ledger_id=? ORDER BY a.type, coalesce(p.code, a.code), p.code IS NOT NULL, a.code`).bind(L),
    db.prepare(`SELECT m.id, u.display_name, m.role FROM ledger_members m JOIN users u ON u.id=m.user_id
                WHERE m.ledger_id=? AND m.status='ACTIVE' AND u.status='ACTIVE' ORDER BY m.role, u.display_name`).bind(L),
    db.prepare("SELECT period_start AS start, period_end AS end FROM period_closings WHERE ledger_id=? ORDER BY period_start").bind(L),
  ]);
  return c.json<AccountsResponse>({
    accounts: (accts!.results as {
      id: string; name: string; label: string; type: AccountOption["type"]; subtype: string; parent_id: string | null;
      is_postable: number; status: string; opened_on: string | null; closed_on: string | null;
    }[]).map((a) => ({
      id: a.id, name: a.name, label: a.label, type: a.type, subtype: a.subtype, parentId: a.parent_id,
      usable: a.is_postable === 1 && a.status === "ACTIVE",
      postable: a.is_postable === 1, active: a.status === "ACTIVE", nonConsumption: a.type === "EXPENSE" && a.subtype === NON_CONSUMPTION, openedOn: a.opened_on, closedOn: a.closed_on,
    })),
    members: (members!.results as { id: string; display_name: string; role: "ADMIN" | "MEMBER" }[])
      .map((m) => ({ id: m.id, name: m.display_name, role: m.role, isMe: m.id === me })),
    closings: closings!.results as { start: string; end: string }[],
  });
});

ledgerRoutes.get("/:ledgerId/home", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), me = c.get("memberId");
  const month = c.req.query("month") ?? currentMonth();
  const range = monthRange(month);
  if (!range) return c.json<ApiError>({ error: "bad_request", message: "month=YYYY-MM" }, 400);

  const [exp, bal, net, recent, review] = await db.batch([
    db.prepare(`SELECT attribution_type AS kind, member_id, sum(expense_minor) AS amount FROM v_expense_attribution
                WHERE ledger_id=? AND transaction_date BETWEEN ? AND ? GROUP BY 1,2`).bind(L, ...range),
    db.prepare(`SELECT a.id, a.name, a.type, a.subtype, a.status, b.balance_minor,
                  (SELECT max(r.as_of_date) FROM account_reconciliations r WHERE r.ledger_id=a.ledger_id AND r.account_id=a.id
                     AND r.state IN ('MATCHED','APPROVED','ADJUSTED')) AS reconciled_on
                FROM accounts a JOIN v_posted_account_balances b ON b.ledger_id=a.ledger_id AND b.account_id=a.id
                WHERE a.ledger_id=? AND a.type IN ('ASSET','LIABILITY') AND a.is_postable=1
                  AND (b.balance_minor<>0 OR a.status='ACTIVE')
                ORDER BY a.type, a.code`).bind(L),
    db.prepare("SELECT book_net_assets_minor AS book, unvalued_insurance_count AS unvalued FROM v_current_net_assets WHERE ledger_id=?").bind(L),
    db.prepare(`SELECT ${ENTRY_COLS} FROM journal_entries e WHERE e.ledger_id=? AND e.status='POSTED'
                ORDER BY e.transaction_date DESC, e.transaction_time DESC, e.id DESC LIMIT 5`).bind(L),
    db.prepare(`SELECT (SELECT count(*) FROM journal_entries WHERE ledger_id=?1 AND status<>'POSTED') AS drafts,
                       (SELECT count(*) FROM source_transactions WHERE ledger_id=?1 AND review_status='REVIEW') AS sources`).bind(L),
  ]);

  const expense = { shared: 0, mine: 0, othersPersonal: 0, unknown: 0 };
  for (const r of exp!.results as { kind: string; member_id: string | null; amount: number }[]) {
    if (r.kind === "SHARED") expense.shared += r.amount;
    else if (r.kind === "UNKNOWN") expense.unknown += r.amount;
    else if (r.member_id === me) expense.mine += r.amount;
    else expense.othersPersonal += r.amount;
  }
  const balances: BalanceRow[] = (bal!.results as {
    id: string; name: string; type: "ASSET" | "LIABILITY"; subtype: string; status: string; balance_minor: number; reconciled_on: string | null;
  }[]).map((r) => ({
    accountId: r.id, name: r.name, type: r.type, subtype: r.subtype, balance: r.balance_minor,
    closed: r.status !== "ACTIVE", reconciledOn: r.reconciled_on,
  }));
  const n = (net!.results[0] ?? { book: 0, unvalued: 0 }) as { book: number; unvalued: number };
  const rv = review!.results[0] as { drafts: number; sources: number };
  return c.json<HomeResponse>({
    month, expense, balances, netAssets: { book: n.book, unvaluedInsurance: n.unvalued },
    recent: await withLines(db, L, recent!.results as EntryRow[]),
    review: { draftEntries: rv.drafts, reviewSources: rv.sources },
  });
});

ledgerRoutes.get("/:ledgerId/transactions", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId");
  const month = c.req.query("month");
  const q = (c.req.query("q") ?? "").trim();
  const status = c.req.query("status") ?? "POSTED";
  const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 50) || 50, 1), 200);
  const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);

  const where = ["e.ledger_id=?"];
  const params: (string | number)[] = [L];
  if (month) {
    const range = monthRange(month);
    if (!range) return c.json<ApiError>({ error: "bad_request", message: "month=YYYY-MM" }, 400);
    where.push("e.transaction_date BETWEEN ? AND ?");
    params.push(...range);
  }
  if (status !== "all") {
    if (!["POSTED", "DRAFT", "PENDING"].includes(status)) return c.json<ApiError>({ error: "bad_request", message: "status" }, 400);
    where.push("e.status=?");
    params.push(status);
  }
  if (q) {
    // 제목·메모·계정명(상위 계정 포함) 검색. LIKE 특수문자는 글자 그대로 찾는다.
    const like = `%${q.replace(/[!%_]/g, (m) => "!" + m)}%`;
    // 계정 조건은 상관 서브쿼리(EXISTS)로 쓰면 전표마다 분개 전체를 훑어 수십 초가 걸린다.
    // 맞는 계정의 전표 ID 목록을 한 번만 구한다(ix_lines_account 사용).
    where.push(`(e.title LIKE ? ESCAPE '!' OR e.memo LIKE ? ESCAPE '!' OR e.id IN (
      SELECT l.entry_id FROM accounts a LEFT JOIN accounts p ON p.ledger_id=a.ledger_id AND p.id=a.parent_id
      JOIN journal_lines l ON l.ledger_id=a.ledger_id AND l.account_id=a.id
      WHERE a.ledger_id=? AND (a.name LIKE ? ESCAPE '!' OR p.name LIKE ? ESCAPE '!')))`);
    params.push(like, like, L, like, like);
  }
  const whereSql = where.join(" AND ");

  const [count, page] = await db.batch([
    db.prepare(`SELECT count(*) AS n FROM journal_entries e WHERE ${whereSql}`).bind(...params),
    db.prepare(`SELECT ${ENTRY_COLS} FROM journal_entries e WHERE ${whereSql}
                ORDER BY e.transaction_date DESC, e.transaction_time DESC, e.id DESC LIMIT ${limit} OFFSET ${offset}`).bind(...params),
  ]);
  return c.json<TransactionsResponse>({
    items: await withLines(db, L, page!.results as EntryRow[]),
    total: (count!.results[0] as { n: number }).n, offset, limit,
  });
});

ledgerRoutes.get("/:ledgerId/entries/:entryId", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), id = c.req.param("entryId");
  const e = await db.prepare(`SELECT ${ENTRY_COLS}, e.memo, e.correction_reason, e.created_by, e.reversed_entry_id
                              FROM journal_entries e WHERE e.ledger_id=? AND e.id=?`)
    .bind(L, id).first<EntryRow & { memo: string | null; correction_reason: string | null; created_by: string; reversed_entry_id: string | null }>();
  if (!e) return c.json<ApiError>({ error: "not_found" }, 404);
  const [allocs, sources, reversal, closed, recurring] = await db.batch([
    db.prepare(`SELECT l.line_no, x.attribution_type, x.member_id, x.amount_minor FROM expense_allocations x
                JOIN journal_lines l ON l.ledger_id=x.ledger_id AND l.id=x.journal_line_id
                WHERE x.ledger_id=? AND l.entry_id=? ORDER BY l.line_no, x.rowid`).bind(L, id),
    db.prepare(`SELECT ${SOURCE_COLS} FROM journal_source_links k JOIN source_transactions s ON s.ledger_id=k.ledger_id AND s.id=k.source_transaction_id
                WHERE k.ledger_id=? AND k.journal_entry_id=?`).bind(L, id),
    db.prepare(`SELECT id, status FROM journal_entries WHERE ledger_id=? AND reversed_entry_id=?
                ORDER BY status='POSTED' DESC, created_at LIMIT 1`).bind(L, id),
    db.prepare("SELECT 1 FROM period_closings WHERE ledger_id=? AND ? BETWEEN period_start AND period_end").bind(L, e.transaction_date),
    db.prepare(`SELECT r.id, r.name, o.expected_date FROM recurring_occurrences o JOIN recurring_rules r ON r.ledger_id=o.ledger_id AND r.id=o.rule_id
                WHERE o.ledger_id=? AND o.actual_entry_id=?`).bind(L, id),
  ]);
  const [summary] = await withLines(db, L, [e]);
  const rec = recurring!.results[0] as { id: string; name: string; expected_date: string } | undefined;
  const rev = reversal!.results[0] as { id: string; status: EntryStatus } | undefined;
  const srcRows = sources!.results as SourceRow[];
  const evidence = await evidenceFor(db, L, srcRows.map((r) => r.id));
  return c.json<EntryDetail>({
    ...summary!, memo: e.memo, correctionReason: e.correction_reason,
    createdByMe: e.created_by === c.get("userId"), reversesEntryId: e.reversed_entry_id,
    reversedBy: rev ? { id: rev.id, status: rev.status } : null,
    allocations: (allocs!.results as { line_no: number; attribution_type: Attribution; member_id: string | null; amount_minor: number }[])
      .map((a) => ({ lineNo: a.line_no, attribution: a.attribution_type, memberId: a.member_id, amount: a.amount_minor })),
    sources: srcRows.map((r) => toSource(r, evidence)),
    closed: closed!.results.length > 0,
    recurring: rec ? { ruleId: rec.id, name: rec.name, date: rec.expected_date } : null,
  });
});

ledgerRoutes.get("/:ledgerId/inbox", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId");
  const [drafts, links, sources, occs] = await db.batch([
    db.prepare(`SELECT ${ENTRY_COLS}, e.correction_reason FROM journal_entries e WHERE e.ledger_id=? AND e.status<>'POSTED'
                ORDER BY e.transaction_date, e.id`).bind(L),
    db.prepare(`SELECT k.journal_entry_id, k.source_transaction_id FROM journal_entries e
                JOIN journal_source_links k ON k.ledger_id=e.ledger_id AND k.journal_entry_id=e.id
                WHERE e.ledger_id=? AND e.status<>'POSTED'`).bind(L),
    db.prepare(`SELECT ${SOURCE_COLS} FROM source_transactions s WHERE s.ledger_id=? AND s.review_status='REVIEW'
                AND NOT EXISTS(SELECT 1 FROM journal_source_links k WHERE k.ledger_id=s.ledger_id AND k.source_transaction_id=s.id)
                ORDER BY s.transaction_date, s.id`).bind(L),
    db.prepare(`SELECT o.actual_entry_id FROM recurring_occurrences o JOIN journal_entries e ON e.ledger_id=o.ledger_id AND e.id=o.actual_entry_id
                WHERE o.ledger_id=? AND e.status<>'POSTED'`).bind(L),
  ]);
  const fromRule = new Set((occs!.results as { actual_entry_id: string }[]).map((o) => o.actual_entry_id));
  const draftRows = drafts!.results as (EntryRow & { correction_reason: string | null })[];
  const linkRows = links!.results as { journal_entry_id: string; source_transaction_id: string }[];
  const srcRows = sources!.results as SourceRow[];
  const evidence = await evidenceFor(db, L, [...linkRows.map((k) => k.source_transaction_id), ...srcRows.map((r) => r.id)]);

  // 초안 전표의 사유: 연결된 원본의 이전 판정 사유 + 시스템 조정의 정정 사유
  const why = new Map<string, string[]>();
  for (const k of linkRows) {
    const list = why.get(k.journal_entry_id) ?? [];
    list.push(...(evidence.get(k.source_transaction_id)?.reasons ?? []));
    why.set(k.journal_entry_id, list);
  }
  const items = await withLines(db, L, draftRows);
  return c.json<InboxResponse>({
    drafts: items.map((d, n) => {
      const reasons = [...(fromRule.has(d.id) ? ["고정거래 회차: 금액을 확인하고 확정하세요"] : []), ...new Set(why.get(d.id) ?? [])];
      const cr = draftRows[n]!.correction_reason;
      return { ...d, reasons: cr ? [...reasons, cr] : reasons };
    }),
    sources: srcRows.map((r) => toSource(r, evidence)),
  });
});
