// 장부 쓰기 API: 거래 입력, 초안 수정·확정·삭제, 확정 전표 취소(역분개).
// 회계 규칙의 최종 판정은 DB 트리거가 한다. 여기서는 입력 형식을 먼저 걸러 알기 쉬운 메시지를 주고,
// 트리거가 거절하면 그 사유를 한국어로 바꿔 422로 돌려준다. 여러 문장은 D1 batch()로 한 번에(원자적으로) 실행한다.
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ApiError, Attribution, CreateEntryRequest, ReverseEntryRequest, UpdateEntryRequest, WriteResult } from "../shared/api";
import type { AppEnv } from "./auth";

type DB = D1Database;

export const writeRoutes = new Hono<AppEnv>();

const MAX_AMOUNT = 1_000_000_000_000; // 1조원
const MAX_LINES = 20;

/** 입력 형식 오류 → 400 (worker/index.ts의 onError가 응답으로 바꾼다) */
export class Invalid extends Error {}

/** 한국 시간 기준 오늘 'YYYY-MM-DD' (트리거의 date('now','+9 hours')와 같음) */
export function todayKst(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

export function isDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function text(v: unknown, field: string, max: number, required = false): string | null {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) {
    if (required) throw new Invalid(`${field}을(를) 입력하세요.`);
    return null;
  }
  if (typeof v !== "string") throw new Invalid(`${field} 형식이 올바르지 않습니다.`);
  const t = v.trim();
  if (t.length > max) throw new Invalid(`${field}은(는) ${max}자 이하로 입력하세요.`);
  return t;
}

function amount(v: unknown): number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= MAX_AMOUNT ? v : -1;
}

/** 트리거·제약 메시지 → 사용자용 설명 */
const RULES: [RegExp, string, ContentfulStatusCode][] = [
  [/future transaction/, "오늘 이후 날짜의 거래는 확정할 수 없습니다. 초안으로 저장해 두세요.", 422],
  [/closed period/, "마감된 기간의 거래는 만들거나 바꿀 수 없습니다. 열린 기간에 조정 전표를 쓰세요.", 422],
  [/unbalanced entry/, "차변과 대변 합계가 같지 않습니다.", 422],
  [/minimum two lines/, "전표에는 두 줄 이상이 필요합니다.", 422],
  [/account not postable/, "거래일에 쓸 수 없는 계정이 있습니다(상위 계정, 개설 전 또는 해지 후).", 422],
  [/expense allocation mismatch/, "지출 귀속(공동·개인·미분류) 금액 합계가 비용 금액과 맞지 않습니다.", 422],
  [/allocation requires expense line/, "지출 귀속은 비용 계정에만 지정할 수 있습니다.", 422],
  [/special (posting|entry) requires admin|admin required/, "관리자만 할 수 있는 작업입니다.", 422],
  [/only own new entry or admin/, "다른 사람이 만든 초안은 관리자만 확정할 수 있습니다.", 422],
  [/creator no longer active/, "전표를 만든 사람이 더 이상 장부 구성원이 아닙니다.", 422],
  [/active member required/, "장부의 활성 구성원만 할 수 있습니다.", 422],
  [/import entry requires source/, "가져온 거래는 원본 연결이 있어야 확정할 수 있습니다.", 422],
  [/unresolved or future source/, "연결된 원본의 결제 수단이 미확정이거나 원본 날짜가 미래입니다. 원본을 먼저 정리하세요.", 422],
  [/invalid reversal target/, "취소할 수 없는 전표입니다(확정된 원거래만, 원거래일 이후 날짜로).", 422],
  [/reversal must exactly invert|reversal attribution mismatch|reversal premium delta mismatch/, "취소 전표가 원거래와 정확히 반대가 아닙니다.", 422],
  [/ux_posted_reversal|journal_entries\.ledger_id, journal_entries\.reversed_entry_id/, "이미 취소된 전표입니다.", 409],
  [/posted or closed entry immutable|journal_entries immutable/, "확정되었거나 마감된 전표는 바꿀 수 없습니다.", 409],
  [/FOREIGN KEY constraint failed/, "존재하지 않는 계정이나 구성원이 들어 있습니다.", 422],
  [/overlapping closed period/, "이미 마감된 기간과 겹칩니다.", 409],
  [/unposted entries in period/, "기간 안에 확정되지 않은 전표가 있어 마감할 수 없습니다. 검토함에서 먼저 정리하세요.", 422],
  [/period not ended/, "아직 끝나지 않은 기간은 마감할 수 없습니다.", 422],
  [/last active administrator|cannot disable last admin/, "마지막 관리자는 내보내거나 일반 구성원으로 바꿀 수 없습니다. 다른 관리자를 먼저 지정하세요.", 409],
  [/invitation already consumed or revoked/, "이미 사용했거나 폐기한 초대입니다.", 409],
  [/invalid invite consumption/, "초대가 만료되었거나 이미 이 장부의 구성원입니다.", 409],
  [/not shareable ledger/, "개인 장부나 보관된 장부에는 초대할 수 없습니다.", 422],
  [/active admin required|admin approval required/, "관리자만 할 수 있는 작업입니다.", 422],
  [/disabled member/, "사용이 중지된 사용자입니다.", 422],
  [/inactive or past recurrence/, "고정거래가 꺼져 있거나 기록 시작일 이전 회차입니다.", 422],
  [/recurring_occurrences\./, "이미 만든 고정거래 회차입니다.", 409],
];

function rejection(e: unknown): { body: ApiError; status: ContentfulStatusCode } | null {
  const msg = String((e as Error)?.message ?? e);
  if (!/SQLITE_CONSTRAINT|constraint failed/i.test(msg)) return null;
  for (const [re, message, status] of RULES)
    if (re.test(msg)) return { body: { error: status === 409 ? "conflict" : "rejected", message }, status };
  console.error("unmapped constraint", msg);
  return { body: { error: "rejected", message: "장부 규칙에 맞지 않아 저장하지 않았습니다." }, status: 422 };
}

/** 쓰기 실행: 거절 사유를 422/409로 바꾸고, 그 밖의 오류는 위로 던진다(500). */
export async function run(stmts: D1PreparedStatement[], db: DB) {
  try {
    await db.batch(stmts);
    return null;
  } catch (e) {
    const r = rejection(e);
    if (r) return r;
    throw e;
  }
}

export function auditRow(db: DB, ledgerId: string, actor: string, action: string, entityType: string, entityId: string,
  after: unknown, reason: string | null = null, before?: unknown) {
  return db.prepare(
    `INSERT INTO audit_logs (id, ledger_id, actor_user_id, action, entity_type, entity_id, before_json, after_json, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), ledgerId, actor, action, entityType, entityId, before === undefined ? null : JSON.stringify(before), JSON.stringify(after), reason);
}

function audit(db: DB, ledgerId: string, actor: string, action: string, entityId: string, after: unknown, reason: string | null = null, before?: unknown) {
  return auditRow(db, ledgerId, actor, action, "journal_entry", entityId, after, reason, before);
}

/** 확정과 함께: 연결된 원본 중 '확인 필요'였던 것을 '연결됨'으로 */
const linkSourcesStmt = (db: DB, ledgerId: string, entryId: string) =>
  db.prepare(`UPDATE source_transactions SET review_status='LINKED' WHERE ledger_id=? AND review_status IN ('NEW','REVIEW')
              AND id IN (SELECT source_transaction_id FROM journal_source_links WHERE ledger_id=? AND journal_entry_id=?)`).bind(ledgerId, ledgerId, entryId);

/** 고정거래 회차를 고칠 수 있는 조건(트리거 occurrence_update와 같음). 아니면 행을 건드리지 않는다. */
const OCC_EDITABLE = `EXISTS(SELECT 1 FROM recurring_rules r WHERE r.ledger_id=recurring_occurrences.ledger_id AND r.id=recurring_occurrences.rule_id
  AND r.status='ACTIVE' AND recurring_occurrences.expected_date>=r.start_date AND (r.end_date IS NULL OR recurring_occurrences.expected_date<=r.end_date)
  AND (r.activation_cutoff IS NULL OR recurring_occurrences.expected_date>r.activation_cutoff))`;

/** 확정과 함께: 고정거래가 만든 초안이면 그 회차를 '확정'으로 */
export const confirmOccurrenceStmt = (db: DB, ledgerId: string, entryId: string) =>
  db.prepare(`UPDATE recurring_occurrences SET state='CONFIRMED' WHERE ledger_id=? AND actual_entry_id=? AND state='MATCHED' AND ${OCC_EDITABLE}`)
    .bind(ledgerId, entryId);

/** 초안 삭제 전에: 고정거래 회차는 '건너뜀'으로 남기고 연결을 끊는다(규칙이 꺼져 있으면 회차 행을 지운다) */
const releaseOccurrenceStmts = (db: DB, ledgerId: string, entryId: string) => [
  db.prepare(`UPDATE recurring_occurrences SET state='SKIPPED', actual_entry_id=NULL WHERE ledger_id=? AND actual_entry_id=? AND ${OCC_EDITABLE}`)
    .bind(ledgerId, entryId),
  db.prepare("DELETE FROM recurring_occurrences WHERE ledger_id=? AND actual_entry_id=?").bind(ledgerId, entryId),
];

export const postStmt = (db: DB, ledgerId: string, entryId: string, userId: string) =>
  db.prepare(
    `UPDATE journal_entries SET status='POSTED', posted_by=?, posted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE ledger_id=? AND id=? AND status<>'POSTED'`,
  ).bind(userId, ledgerId, entryId);

// ---------------------------------------------------------------- 입력 검증
export interface CheckedEntry {
  date: string;
  time: string | null;
  title: string;
  memo: string | null;
  lines: { accountId: string; debit: number; credit: number }[];
  allocations: { lineNo: number; attribution: Attribution; memberId: string | null; amount: number }[];
  post: boolean;
}

export async function checkEntry(db: DB, ledgerId: string, raw: unknown): Promise<CheckedEntry> {
  if (!raw || typeof raw !== "object") throw new Invalid("요청 형식이 올바르지 않습니다.");
  const b = raw as Partial<CreateEntryRequest>;
  if (!isDate(b.date)) throw new Invalid("날짜 형식이 올바르지 않습니다(YYYY-MM-DD).");
  const time = text(b.time, "시간", 5);
  if (time !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Invalid("시간 형식이 올바르지 않습니다(HH:MM).");
  const title = text(b.title, "내용", 100, true)!;
  const memo = text(b.memo, "메모", 1000);

  if (!Array.isArray(b.lines) || b.lines.length < 2) throw new Invalid("전표에는 두 줄 이상이 필요합니다.");
  if (b.lines.length > MAX_LINES) throw new Invalid(`전표는 ${MAX_LINES}줄까지 입력할 수 있습니다.`);
  const lines = b.lines.map((l, i) => {
    const debit = amount(l?.debit), credit = amount(l?.credit);
    if (typeof l?.accountId !== "string" || !l.accountId) throw new Invalid(`${i + 1}번째 줄의 계정을 고르세요.`);
    if (debit < 0 || credit < 0 || (debit > 0) === (credit > 0))
      throw new Invalid(`${i + 1}번째 줄 금액이 올바르지 않습니다(차변이나 대변 한쪽에만 1원 이상의 정수).`);
    return { accountId: l.accountId, debit, credit };
  });
  const sum = (k: "debit" | "credit") => lines.reduce((s, l) => s + l[k], 0);
  if (sum("debit") !== sum("credit")) throw new Invalid("차변과 대변 합계가 같지 않습니다.");

  // 계정은 이 장부의 것이어야 하고, 귀속 검사를 위해 유형을 알아야 한다.
  const ids = [...new Set(lines.map((l) => l.accountId))];
  const { results: accts } = await db.prepare(
    "SELECT id, type, name, is_postable FROM accounts WHERE ledger_id=? AND id IN (SELECT value FROM json_each(?))",
  ).bind(ledgerId, JSON.stringify(ids)).all<{ id: string; type: string; name: string; is_postable: number }>();
  const acct = new Map(accts.map((a) => [a.id, a]));
  for (const id of ids) {
    const a = acct.get(id);
    if (!a) throw new Invalid("이 장부에 없는 계정이 있습니다.");
    if (!a.is_postable) throw new Invalid(`'${a.name}'은(는) 상위 계정이라 쓸 수 없습니다. 하위 계정을 고르세요.`);
  }

  const allocIn = Array.isArray(b.allocations) ? b.allocations : [];
  const memberIds = [...new Set(allocIn.map((x) => x?.memberId).filter((m): m is string => typeof m === "string"))];
  const activeMembers = new Set<string>();
  if (memberIds.length) {
    const { results } = await db.prepare(
      "SELECT id FROM ledger_members WHERE ledger_id=? AND status='ACTIVE' AND id IN (SELECT value FROM json_each(?))",
    ).bind(ledgerId, JSON.stringify(memberIds)).all<{ id: string }>();
    for (const r of results) activeMembers.add(r.id);
  }
  const allocations = allocIn.map((x) => {
    const lineNo = x?.lineNo, amt = amount(x?.amount);
    const line = typeof lineNo === "number" ? lines[lineNo - 1] : undefined;
    if (!line || acct.get(line.accountId)!.type !== "EXPENSE") throw new Invalid("지출 귀속은 비용 계정 줄에만 지정할 수 있습니다.");
    if (!["SHARED", "PERSONAL", "UNKNOWN"].includes(x.attribution)) throw new Invalid("지출 귀속 값이 올바르지 않습니다.");
    if (amt <= 0) throw new Invalid("지출 귀속 금액이 올바르지 않습니다.");
    let memberId: string | null = null;
    if (x.attribution === "PERSONAL") {
      if (typeof x.memberId !== "string" || !activeMembers.has(x.memberId)) throw new Invalid("개인 지출의 구성원을 고르세요.");
      memberId = x.memberId;
    }
    return { lineNo: lineNo as number, attribution: x.attribution, memberId, amount: amt };
  });
  lines.forEach((l, i) => {
    if (acct.get(l.accountId)!.type !== "EXPENSE") return;
    const got = allocations.filter((x) => x.lineNo === i + 1).reduce((s, x) => s + x.amount, 0);
    if (got !== l.debit + l.credit) throw new Invalid("비용마다 공동·개인·미분류 중 하나를 정하고, 나눈 금액의 합계를 비용 금액과 맞추세요.");
  });

  return { date: b.date, time, title, memo, lines, allocations, post: b.post === true };
}

/** 분개 행과 지출 귀속 INSERT (새 행 ID를 만든다) */
export function lineStmts(db: DB, ledgerId: string, entryId: string, e: CheckedEntry): D1PreparedStatement[] {
  const lineIds = e.lines.map(() => crypto.randomUUID());
  return [
    ...e.lines.map((l, i) =>
      db.prepare(
        "INSERT INTO journal_lines (id, ledger_id, entry_id, account_id, line_no, debit_minor, credit_minor) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).bind(lineIds[i]!, ledgerId, entryId, l.accountId, i + 1, l.debit, l.credit),
    ),
    ...e.allocations.map((x) =>
      db.prepare(
        "INSERT INTO expense_allocations (id, ledger_id, journal_line_id, attribution_type, member_id, amount_minor) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(crypto.randomUUID(), ledgerId, lineIds[x.lineNo - 1]!, x.attribution, x.memberId, x.amount),
    ),
  ];
}

/** 전표의 분개 행·귀속 삭제(초안만: 확정·마감 전표면 트리거가 거절한다) */
function clearLinesStmts(db: DB, ledgerId: string, entryId: string): D1PreparedStatement[] {
  return [
    db.prepare(`DELETE FROM expense_allocations WHERE ledger_id=? AND journal_line_id IN
                (SELECT id FROM journal_lines WHERE ledger_id=? AND entry_id=?)`).bind(ledgerId, ledgerId, entryId),
    db.prepare("DELETE FROM journal_lines WHERE ledger_id=? AND entry_id=?").bind(ledgerId, entryId),
  ];
}

/** 감사 기록용: 전표의 현재 분개·귀속 */
async function snapshot(db: DB, ledgerId: string, entryId: string) {
  const [lines, allocs] = await db.batch([
    db.prepare(`SELECT line_no, account_id, debit_minor, credit_minor FROM journal_lines WHERE ledger_id=? AND entry_id=? ORDER BY line_no`).bind(ledgerId, entryId),
    db.prepare(`SELECT l.line_no, x.attribution_type, x.member_id, x.amount_minor FROM expense_allocations x
                JOIN journal_lines l ON l.ledger_id=x.ledger_id AND l.id=x.journal_line_id
                WHERE x.ledger_id=? AND l.entry_id=? ORDER BY l.line_no, x.rowid`).bind(ledgerId, entryId),
  ]);
  return {
    lines: (lines!.results as { line_no: number; account_id: string; debit_minor: number; credit_minor: number }[])
      .map((l) => ({ accountId: l.account_id, debit: l.debit_minor, credit: l.credit_minor })),
    allocations: (allocs!.results as { line_no: number; attribution_type: Attribution; member_id: string | null; amount_minor: number }[])
      .map((x) => ({ lineNo: x.line_no, attribution: x.attribution_type, memberId: x.member_id, amount: x.amount_minor })),
  };
}

export async function body(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new Invalid("요청 형식이 올바르지 않습니다(JSON).");
  }
}

// ---------------------------------------------------------------- 라우트
/** 거래 입력: 초안으로 저장하거나, 저장과 동시에 확정한다. */
writeRoutes.post("/:ledgerId/entries", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId");
  const e = await checkEntry(db, L, await body(c));
  const id = crypto.randomUUID();

  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO journal_entries (id, ledger_id, transaction_date, transaction_time, title, memo, entry_kind, origin, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 'NORMAL', 'MANUAL', 'DRAFT', ?)`,
    ).bind(id, L, e.date, e.time, e.title, e.memo, user),
    ...lineStmts(db, L, id, e),
    audit(db, L, user, "ENTRY_CREATE", id, { date: e.date, title: e.title, lines: e.lines, allocations: e.allocations }),
  ];
  if (e.post) stmts.push(postStmt(db, L, id, user), audit(db, L, user, "ENTRY_POST", id, null));

  const r = await run(stmts, db);
  if (r) return c.json(r.body, r.status);
  return c.json<WriteResult>({ id, status: e.post ? "POSTED" : "DRAFT" }, 201);
});

async function loadEntry(db: DB, ledgerId: string, id: string) {
  return db.prepare(
    `SELECT id, status, entry_kind, origin, created_by, transaction_date, transaction_time, title, memo, correction_reason,
            EXISTS(SELECT 1 FROM journal_source_links k WHERE k.ledger_id=e.ledger_id AND k.journal_entry_id=e.id) AS has_sources
     FROM journal_entries e WHERE ledger_id=? AND id=?`,
  ).bind(ledgerId, id).first<{
    id: string; status: string; entry_kind: string; origin: string; created_by: string; transaction_date: string; transaction_time: string | null;
    title: string | null; memo: string | null; correction_reason: string | null; has_sources: number;
  }>();
}

/** 사유가 꼭 있어야 하는 전표 종류(스키마 CHECK와 같음) */
const NEEDS_REASON = new Set(["REVERSAL", "ADJUSTMENT", "MIGRATION_ADJUSTMENT"]);

/** 초안 수정: 날짜·내용·메모와 분개 행·귀속을 통째로 바꾼다. post=true면 같은 batch에서 확정까지 한다.
 *  일반 전표는 만든 사람이나 관리자가, 시작 잔액·이전 조정 같은 특수 전표는 관리자만 고친다.
 *  전표 종류·출처·원본 연결은 바꾸지 않는다(가져온 거래는 원본과 이어진 채로 남는다). */
writeRoutes.put("/:ledgerId/entries/:entryId", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId"), id = c.req.param("entryId");
  const raw = await body(c);
  const cur = await loadEntry(db, L, id);
  if (!cur) return c.json<ApiError>({ error: "not_found" }, 404);
  if (cur.status === "POSTED") return c.json<ApiError>({ error: "conflict", message: "확정된 전표는 고칠 수 없습니다. 취소 전표를 만든 뒤 다시 입력하세요." }, 409);
  if (cur.entry_kind === "REVERSAL") return c.json<ApiError>({ error: "conflict", message: "취소 전표는 원거래와 정확히 반대여야 해서 고칠 수 없습니다." }, 409);
  const admin = c.get("role") === "ADMIN";
  if (cur.entry_kind !== "NORMAL" && !admin)
    return c.json<ApiError>({ error: "forbidden", message: "시작 잔액·조정 전표는 관리자만 고칠 수 있습니다." }, 403);
  if (cur.created_by !== user && !admin)
    return c.json<ApiError>({ error: "forbidden", message: "다른 사람이 만든 초안은 관리자만 고칠 수 있습니다." }, 403);

  const e = await checkEntry(db, L, raw);
  const cr = (raw as Partial<UpdateEntryRequest>).correctionReason;
  let reason = cur.correction_reason;
  if (cr !== undefined) {
    reason = text(cr, "조정 사유", 1000);
    if (reason === null && NEEDS_REASON.has(cur.entry_kind)) throw new Invalid("조정 사유를 입력하세요.");
  }

  const before = { date: cur.transaction_date, time: cur.transaction_time, title: cur.title, memo: cur.memo, correctionReason: cur.correction_reason, ...(await snapshot(db, L, id)) };
  const after = { date: e.date, time: e.time, title: e.title, memo: e.memo, correctionReason: reason, lines: e.lines, allocations: e.allocations };
  const stmts: D1PreparedStatement[] = [
    // 다른 사람이 그 사이 확정했다면 아래 DELETE에서 트리거가 거절해 batch 전체가 취소된다(409).
    db.prepare(
      `UPDATE journal_entries SET transaction_date=?, transaction_time=?, title=?, memo=?, correction_reason=?
       WHERE ledger_id=? AND id=? AND status<>'POSTED'`,
    ).bind(e.date, e.time, e.title, e.memo, reason, L, id),
    ...clearLinesStmts(db, L, id),
    ...lineStmts(db, L, id, e),
    audit(db, L, user, "ENTRY_UPDATE", id, after, null, before),
  ];
  if (e.post) stmts.push(postStmt(db, L, id, user), linkSourcesStmt(db, L, id), confirmOccurrenceStmt(db, L, id), audit(db, L, user, "ENTRY_POST", id, null));

  const r = await run(stmts, db);
  if (r) return c.json(r.body, r.status);
  return c.json<WriteResult>({ id, status: e.post ? "POSTED" : "DRAFT" });
});

/** 초안 확정 */
writeRoutes.post("/:ledgerId/entries/:entryId/post", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId"), id = c.req.param("entryId");
  const e = await loadEntry(db, L, id);
  if (!e) return c.json<ApiError>({ error: "not_found" }, 404);
  if (e.status === "POSTED") return c.json<ApiError>({ error: "conflict", message: "이미 확정된 전표입니다." }, 409);
  const r = await run([postStmt(db, L, id, user), linkSourcesStmt(db, L, id), confirmOccurrenceStmt(db, L, id), audit(db, L, user, "ENTRY_POST", id, null)], db);
  if (r) return c.json(r.body, r.status);
  return c.json<WriteResult>({ id, status: "POSTED" });
});

/** 초안 삭제: 직접 입력한 초안은 만든 사람·관리자, 가져오기·시스템(고정거래 등) 초안은 관리자.
 *  연결된 원본은 '무시'로, 고정거래 회차는 '건너뜀'으로 남긴다. */
writeRoutes.delete("/:ledgerId/entries/:entryId", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId"), id = c.req.param("entryId");
  const e = await loadEntry(db, L, id);
  if (!e) return c.json<ApiError>({ error: "not_found" }, 404);
  if (e.status === "POSTED") return c.json<ApiError>({ error: "conflict", message: "확정된 전표는 삭제할 수 없습니다. 취소 전표를 만드세요." }, 409);
  const admin = c.get("role") === "ADMIN";
  // 원본과 연결된 초안(가져오기 등)은 관리자만 지울 수 있고, 원본은 지우지 않고 '무시'로 남긴다
  if (e.origin !== "MANUAL" && !admin)
    return c.json<ApiError>({ error: "forbidden", message: e.has_sources ? "원본과 연결된 초안은 관리자만 삭제할 수 있습니다." : "시스템이 만든 초안은 관리자만 삭제할 수 있습니다." }, 403);
  if (e.created_by !== user && !admin)
    return c.json<ApiError>({ error: "forbidden", message: "다른 사람이 만든 초안은 관리자만 삭제할 수 있습니다." }, 403);
  const before = await snapshot(db, L, id);
  const { results: sources } = await db.prepare("SELECT source_transaction_id AS id FROM journal_source_links WHERE ledger_id=? AND journal_entry_id=?")
    .bind(L, id).all<{ id: string }>();
  const r = await run([
    ...clearLinesStmts(db, L, id),
    ...releaseOccurrenceStmts(db, L, id),
    ...(sources.length ? [
      db.prepare(`UPDATE source_transactions SET review_status='IGNORED' WHERE ledger_id=? AND id IN
                  (SELECT source_transaction_id FROM journal_source_links WHERE ledger_id=? AND journal_entry_id=?)`).bind(L, L, id),
      db.prepare("DELETE FROM journal_source_links WHERE ledger_id=? AND journal_entry_id=?").bind(L, id),
    ] : []),
    db.prepare("DELETE FROM journal_entries WHERE ledger_id=? AND id=? AND status<>'POSTED'").bind(L, id),
    audit(db, L, user, "ENTRY_DELETE", id, { date: e.transaction_date, title: e.title, ignoredSources: sources.map((x) => x.id) }, null,
      { kind: e.entry_kind, origin: e.origin, date: e.transaction_date, title: e.title, ...before }),
  ], db);
  if (r) return c.json(r.body, r.status);
  return c.body(null, 204);
});

/** 확정 전표 취소: 원거래와 정확히 반대인 취소 전표를 만들어 바로 확정한다(관리자). */
writeRoutes.post("/:ledgerId/entries/:entryId/reverse", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId"), id = c.req.param("entryId");
  if (c.get("role") !== "ADMIN") return c.json<ApiError>({ error: "forbidden", message: "확정 전표 취소는 관리자만 할 수 있습니다." }, 403);
  const b = (await body(c)) as Partial<ReverseEntryRequest>;
  if (!isDate(b?.date)) throw new Invalid("취소 날짜 형식이 올바르지 않습니다(YYYY-MM-DD).");
  const reason = text(b.reason, "취소 사유", 500, true)!;

  const e = await loadEntry(db, L, id);
  if (!e) return c.json<ApiError>({ error: "not_found" }, 404);
  if (e.status !== "POSTED") return c.json<ApiError>({ error: "conflict", message: "확정 전표만 취소할 수 있습니다. 초안은 삭제하세요." }, 409);
  if (e.entry_kind === "REVERSAL") return c.json<ApiError>({ error: "conflict", message: "취소 전표는 다시 취소할 수 없습니다." }, 409);
  if (b.date < e.transaction_date) throw new Invalid("취소 날짜는 원거래 날짜 이후여야 합니다.");
  const dup = await db.prepare("SELECT 1 FROM journal_entries WHERE ledger_id=? AND reversed_entry_id=?").bind(L, id).first();
  if (dup) return c.json<ApiError>({ error: "conflict", message: "이미 취소 전표가 있습니다." }, 409);

  const [lines, allocs] = await db.batch([
    db.prepare(`SELECT id, account_id, line_no, debit_minor, credit_minor, insurance_policy_id, premium_delta_minor
                FROM journal_lines WHERE ledger_id=? AND entry_id=? ORDER BY line_no`).bind(L, id),
    db.prepare(`SELECT x.journal_line_id, x.attribution_type, x.member_id, x.amount_minor FROM expense_allocations x
                JOIN journal_lines l ON l.ledger_id=x.ledger_id AND l.id=x.journal_line_id
                WHERE x.ledger_id=? AND l.entry_id=?`).bind(L, id),
  ]);
  type Line = { id: string; account_id: string; line_no: number; debit_minor: number; credit_minor: number; insurance_policy_id: string | null; premium_delta_minor: number | null };
  const orig = lines!.results as Line[];
  const newLineId = new Map(orig.map((l) => [l.id, crypto.randomUUID()]));
  const rid = crypto.randomUUID();

  const r = await run([
    db.prepare(
      `INSERT INTO journal_entries (id, ledger_id, transaction_date, title, entry_kind, origin, status, created_by, reversed_entry_id, correction_reason)
       VALUES (?, ?, ?, ?, 'REVERSAL', 'MANUAL', 'DRAFT', ?, ?, ?)`,
    ).bind(rid, L, b.date, `취소: ${e.title ?? "(제목 없음)"}`.slice(0, 100), user, id, reason),
    ...orig.map((l) =>
      db.prepare(
        `INSERT INTO journal_lines (id, ledger_id, entry_id, account_id, line_no, debit_minor, credit_minor, insurance_policy_id, premium_delta_minor)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(newLineId.get(l.id)!, L, rid, l.account_id, l.line_no, l.credit_minor, l.debit_minor, l.insurance_policy_id,
        l.premium_delta_minor === null ? null : -l.premium_delta_minor),
    ),
    ...(allocs!.results as { journal_line_id: string; attribution_type: string; member_id: string | null; amount_minor: number }[]).map((x) =>
      db.prepare(
        "INSERT INTO expense_allocations (id, ledger_id, journal_line_id, attribution_type, member_id, amount_minor) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(crypto.randomUUID(), L, newLineId.get(x.journal_line_id)!, x.attribution_type, x.member_id, x.amount_minor),
    ),
    audit(db, L, user, "ENTRY_REVERSE", rid, { reversedEntryId: id, date: b.date }, reason),
    postStmt(db, L, rid, user),
  ], db);
  if (r) return c.json(r.body, r.status);
  return c.json<WriteResult>({ id: rid, status: "POSTED" }, 201);
});
