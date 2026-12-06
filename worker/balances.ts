// 잔액 맞추기: 기준일의 장부 잔액(확정분)을 실제 잔액과 비교하고, 차액을 '마이그레이션 잔액조정' 전표로 바로 확정한다(관리자).
// 해지된 계정은 해지일 기준으로 본다. 맞춘 결과는 account_reconciliations에 남긴다(balance_basis='POSTED_NATURAL_SIGN'; 이전 도구의 ONBLUR 대조 행과 구분).
import { Hono } from "hono";
import type { ApiError, AccountBalance, BalancesResponse, ReconcileRequest, ReconcileResult } from "../shared/api";
import type { AppEnv } from "./auth";
import { Invalid, auditRow, body, isDate, postStmt, run, text, todayKst } from "./write";

export const balanceRoutes = new Hono<AppEnv>();

const MAX_BALANCE = 1_000_000_000_000;
type DB = D1Database;

interface AccountRow {
  id: string; name: string; parent_name: string | null; type: "ASSET" | "LIABILITY"; subtype: string;
  status: AccountBalance["status"]; opened_on: string | null; closed_on: string | null;
}

/** 계정의 기준일까지 확정 잔액(자산은 차변−대변, 부채는 대변−차변) */
async function bookBalance(db: DB, L: string, accountId: string, type: string, date: string): Promise<number> {
  const r = await db.prepare(
    `SELECT coalesce(sum(l.debit_minor-l.credit_minor),0) AS n FROM journal_lines l JOIN journal_entries e ON e.ledger_id=l.ledger_id AND e.id=l.entry_id
     WHERE l.ledger_id=? AND l.account_id=? AND e.status='POSTED' AND e.transaction_date<=?`,
  ).bind(L, accountId, date).first<{ n: number }>();
  return type === "ASSET" ? r!.n : -r!.n;
}

const counterAccount = (db: DB, L: string) =>
  db.prepare("SELECT id, name FROM accounts WHERE ledger_id=? AND type='EQUITY' AND subtype='MIGRATION_ADJUSTMENT' AND is_postable=1 AND status='ACTIVE' ORDER BY code LIMIT 1")
    .bind(L).first<{ id: string; name: string }>();

balanceRoutes.get("/:ledgerId/balances", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId");
  const date = c.req.query("date") ?? todayKst();
  if (!isDate(date)) throw new Invalid("날짜 형식이 올바르지 않습니다(YYYY-MM-DD).");
  // 해지된 계정은 해지일과 기준일 중 이른 날로 본다
  const [accounts, sums, recons] = await db.batch([
    db.prepare(`SELECT a.id, a.name, p.name AS parent_name, a.type, a.subtype, a.status, a.opened_on, a.closed_on
                FROM accounts a LEFT JOIN accounts p ON p.ledger_id=a.ledger_id AND p.id=a.parent_id
                WHERE a.ledger_id=? AND a.type IN ('ASSET','LIABILITY') AND a.is_postable=1 ORDER BY a.type, a.code`).bind(L),
    db.prepare(`SELECT l.account_id,
                  sum(CASE WHEN e.status='POSTED' THEN l.debit_minor-l.credit_minor ELSE 0 END) AS posted,
                  sum(CASE WHEN e.status<>'POSTED' THEN 1 ELSE 0 END) AS drafts
                FROM journal_lines l JOIN journal_entries e ON e.ledger_id=l.ledger_id AND e.id=l.entry_id
                JOIN accounts a ON a.ledger_id=l.ledger_id AND a.id=l.account_id
                WHERE l.ledger_id=? AND e.transaction_date<=min(?, coalesce(a.closed_on, ?)) GROUP BY l.account_id`).bind(L, date, date),
    db.prepare(`SELECT r.account_id, r.as_of_date, r.source_balance_minor FROM account_reconciliations r
                WHERE r.ledger_id=? AND r.balance_basis='POSTED_NATURAL_SIGN'
                  AND r.as_of_date=(SELECT max(as_of_date) FROM account_reconciliations x WHERE x.ledger_id=r.ledger_id AND x.account_id=r.account_id AND x.balance_basis='POSTED_NATURAL_SIGN')`).bind(L),
  ]);
  const byId = new Map((sums!.results as { account_id: string; posted: number; drafts: number }[]).map((s) => [s.account_id, s]));
  const recById = new Map((recons!.results as { account_id: string; as_of_date: string; source_balance_minor: number }[]).map((r) => [r.account_id, r]));
  const rows: AccountBalance[] = (accounts!.results as AccountRow[]).map((a) => {
    const s = byId.get(a.id), rec = recById.get(a.id);
    const posted = s?.posted ?? 0;
    return {
      accountId: a.id, name: a.name, parentName: a.parent_name, type: a.type, subtype: a.subtype, status: a.status,
      openedOn: a.opened_on, closedOn: a.closed_on,
      asOf: a.closed_on && a.closed_on < date ? a.closed_on : date,
      balance: a.type === "ASSET" ? posted : -posted,
      drafts: s?.drafts ?? 0,
      lastReconciled: rec ? { date: rec.as_of_date, balance: rec.source_balance_minor } : null,
    };
  });
  const counter = await counterAccount(db, L);
  return c.json<BalancesResponse>({ date, rows, counterAccount: counter });
});

/** 잔액 맞추기(관리자): 차액이 있으면 조정 전표를 만들어 확정하고, 결과를 기록한다 */
balanceRoutes.post("/:ledgerId/reconciliations", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId");
  if (c.get("role") !== "ADMIN") return c.json<ApiError>({ error: "forbidden", message: "잔액 맞추기는 관리자만 할 수 있습니다." }, 403);
  const b = (await body(c)) as Partial<ReconcileRequest>;
  if (typeof b?.accountId !== "string") throw new Invalid("계정을 고르세요.");
  if (!isDate(b.date)) throw new Invalid("날짜 형식이 올바르지 않습니다(YYYY-MM-DD).");
  if (typeof b.actualBalance !== "number" || !Number.isSafeInteger(b.actualBalance) || Math.abs(b.actualBalance) > MAX_BALANCE)
    throw new Invalid("실제 잔액은 원 단위 정수로 입력하세요.");
  const reason = text(b.reason, "사유", 500, true)!;
  const evidence = text(b.evidence, "근거", 200) ?? reason;
  const date = b.date, actual = b.actualBalance;

  const a = await db.prepare("SELECT id, name, type, status, opened_on, closed_on, is_postable FROM accounts WHERE ledger_id=? AND id=?")
    .bind(L, b.accountId).first<{ id: string; name: string; type: string; status: string; opened_on: string | null; closed_on: string | null; is_postable: number }>();
  if (!a || (a.type !== "ASSET" && a.type !== "LIABILITY") || !a.is_postable) throw new Invalid("자산·부채 계정만 맞출 수 있습니다.");
  if (a.closed_on && date > a.closed_on) throw new Invalid(`해지된 계정은 해지일(${a.closed_on}) 이전 날짜로만 맞출 수 있습니다.`);
  if (a.opened_on && date < a.opened_on) throw new Invalid(`개설일(${a.opened_on}) 이후 날짜로 맞추세요.`);
  const counter = await counterAccount(db, L);
  if (!counter) return c.json<ApiError>({ error: "rejected", message: "'마이그레이션 잔액조정' 자본 계정이 없습니다." }, 422);

  const book = await bookBalance(db, L, a.id, a.type, date);
  const diff = actual - book;
  const recId = crypto.randomUUID();
  const stmts: D1PreparedStatement[] = [];
  let entryId: string | null = null;
  if (diff !== 0) {
    entryId = crypto.randomUUID();
    // 계정 쪽: 자산은 늘면 차변, 부채는 늘면 대변. 상대는 자본(마이그레이션 잔액조정).
    const accountDebit = (a.type === "ASSET") === diff > 0;
    const amt = Math.abs(diff);
    // 해지·휴면 계정은 이전 데이터(가져오기)만 받으므로, 같은 batch 안에서 잠깐 활성으로 바꿨다가 되돌린다.
    // 해지일 이후 날짜 금지는 트리거가 그대로 지킨다(closed_on은 바꾸지 않는다).
    const reopen = a.status !== "ACTIVE";
    if (reopen) stmts.push(db.prepare("UPDATE accounts SET status='ACTIVE' WHERE ledger_id=? AND id=?").bind(L, a.id));
    stmts.push(
      db.prepare(`INSERT INTO journal_entries (id, ledger_id, transaction_date, title, memo, entry_kind, origin, status, created_by, correction_reason)
                  VALUES (?, ?, ?, ?, ?, 'MIGRATION_ADJUSTMENT', 'MANUAL', 'DRAFT', ?, ?)`)
        .bind(entryId, L, date, `잔액 맞추기: ${a.name}`, `장부 ${book.toLocaleString("ko-KR")}원 → 실제 ${actual.toLocaleString("ko-KR")}원`, user, reason),
      db.prepare("INSERT INTO journal_lines (id, ledger_id, entry_id, account_id, line_no, debit_minor, credit_minor) VALUES (?, ?, ?, ?, 1, ?, ?)")
        .bind(crypto.randomUUID(), L, entryId, a.id, accountDebit ? amt : 0, accountDebit ? 0 : amt),
      db.prepare("INSERT INTO journal_lines (id, ledger_id, entry_id, account_id, line_no, debit_minor, credit_minor) VALUES (?, ?, ?, ?, 2, ?, ?)")
        .bind(crypto.randomUUID(), L, entryId, counter.id, accountDebit ? 0 : amt, accountDebit ? amt : 0),
      postStmt(db, L, entryId, user),
      auditRow(db, L, user, "ENTRY_CREATE", "journal_entry", entryId, { date, kind: "MIGRATION_ADJUSTMENT", accountId: a.id, book, actual }, reason),
      auditRow(db, L, user, "ENTRY_POST", "journal_entry", entryId, null),
    );
    if (reopen) stmts.push(db.prepare("UPDATE accounts SET status=? WHERE ledger_id=? AND id=?").bind(a.status, L, a.id));
  }
  stmts.push(
    db.prepare(`INSERT INTO account_reconciliations (id, ledger_id, account_id, as_of_date, source_balance_minor, computed_balance_minor, balance_basis, state, evidence_ref, adjustment_entry_id, approved_by)
                VALUES (?, ?, ?, ?, ?, ?, 'POSTED_NATURAL_SIGN', ?, ?, ?, ?)`)
      .bind(recId, L, a.id, date, actual, book, diff === 0 ? "MATCHED" : "ADJUSTED", evidence, entryId, user),
    auditRow(db, L, user, "RECONCILE", "account_reconciliation", recId, { accountId: a.id, date, book, actual, entryId }, reason),
  );
  const r = await run(stmts, db);
  if (r) return c.json(r.body, r.status);
  return c.json<ReconcileResult>({ reconciliationId: recId, entryId, book, difference: diff }, 201);
});
