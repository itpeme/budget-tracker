// 고정거래(반복 규칙): 목록, 등록·수정·켜기·일시정지·종료(관리자), 때가 된 회차의 초안 만들기(구성원 누구나).
// 설계서 §9-5: 예정(회차)과 실제 전표를 나눠 두고, 한 번 만든 회차는 다시 만들지 않는다.
// 회차 초안은 출처 '시스템'으로 만들고 사람이 금액을 확인해 확정한다. 확정하면 회차가 '확정', 초안을 지우면 '건너뜀'이 된다(./write.ts).
// 옮겨 온 규칙(REVIEW)은 기록 시작일을 정해 켠다. 그 전 회차는 잔액 맞추기에 이미 들어 있으므로 만들지 않는다(activation_cutoff).
import { Hono } from "hono";
import type { ApiError, EntryLine, NewAllocation, RecurringResponse, RecurringRule, RecurringRunResult, RuleRequest, RuleStatus, RuleStatusRequest } from "../shared/api";
import { type Schedule, FREQUENCY, MONTH_END_POLICY, addDays, nextAfter, nextOnOrAfter, occurrencesBetween, parseSchedule } from "../shared/schedule";
import type { AppEnv } from "./auth";
import { type CheckedEntry, Invalid, auditRow, body, checkEntry, isDate, lineStmts, run, text, todayKst } from "./write";

export const recurringRoutes = new Hono<AppEnv>();

type DB = D1Database;
/** 한 번 실행에서 규칙 하나당 만드는 회차 수 상한(오래 꺼 둔 규칙이 한꺼번에 쏟아지지 않게) */
const MAX_PER_RUN = 12;
const UPCOMING_DAYS = 31;

interface RuleRow {
  id: string; name: string; status: RuleStatus; template_json: string; expected_amount_minor: number | null;
  start_date: string; end_date: string | null; next_run_date: string | null; activation_cutoff: string | null;
}
interface TplLine { line_no: number; account_id: string; debit_minor: number; credit_minor: number }
interface TplAlloc { line_no: number; attribution: NewAllocation["attribution"]; member_id: string | null; amount_minor: number }
/** template_json(이전 도구 형식 v1). 모르는 키(onblur 등)는 그대로 보존한다. */
interface Template {
  [k: string]: unknown;
  memo?: string | null;
  lines?: TplLine[];
  allocations?: TplAlloc[];
  schedule?: unknown;
  issues?: unknown;
  notes?: unknown;
}
interface Acct { id: string; label: string; type: EntryLine["type"]; status: string; is_postable: number; opened_on: string | null; closed_on: string | null }

const max = (...xs: (string | null | undefined)[]) => xs.filter((x): x is string => !!x).reduce((a, b) => (a > b ? a : b));
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function parseTpl(s: string): Template {
  try {
    const t = JSON.parse(s) as unknown;
    return t && typeof t === "object" ? (t as Template) : {};
  } catch {
    return {};
  }
}

function tplLines(t: Template): TplLine[] {
  if (!Array.isArray(t.lines)) return [];
  return t.lines
    .filter((l) => l && typeof l.account_id === "string" && Number.isSafeInteger(l.debit_minor) && Number.isSafeInteger(l.credit_minor))
    .sort((a, b) => a.line_no - b.line_no);
}

async function accountsOf(db: DB, L: string): Promise<Map<string, Acct>> {
  const { results } = await db.prepare(
    `SELECT a.id, CASE WHEN p.name IS NULL THEN a.name ELSE p.name || ' > ' || a.name END AS label, a.type, a.status, a.is_postable, a.opened_on, a.closed_on
     FROM accounts a LEFT JOIN accounts p ON p.ledger_id=a.ledger_id AND p.id=a.parent_id WHERE a.ledger_id=?`,
  ).bind(L).all<Acct>();
  return new Map(results.map((a) => [a.id, a]));
}

/** 회차 초안의 지출 귀속: 규칙에 적힌 귀속이 그 줄 금액과 맞으면 그대로, 아니면(옮겨 온 규칙) 미분류 */
function allocationsFor(t: Template, lines: TplLine[], accts: Map<string, Acct>, members: Set<string>): CheckedEntry["allocations"] {
  const saved = Array.isArray(t.allocations) ? t.allocations : [];
  return lines.flatMap((l, i) => {
    if (accts.get(l.account_id)?.type !== "EXPENSE") return [];
    const amount = l.debit_minor + l.credit_minor;
    const mine = saved.filter((x) => x.line_no === l.line_no && x.amount_minor > 0
      && ["SHARED", "PERSONAL", "UNKNOWN"].includes(x.attribution) && (x.attribution !== "PERSONAL" || (x.member_id && members.has(x.member_id))));
    if (mine.length && mine.reduce((s, x) => s + x.amount_minor, 0) === amount)
      return mine.map((x) => ({ lineNo: i + 1, attribution: x.attribution, memberId: x.attribution === "PERSONAL" ? x.member_id : null, amount: x.amount_minor }));
    return [{ lineNo: i + 1, attribution: "UNKNOWN" as const, memberId: null, amount }];
  });
}

/** 이 규칙의 회차를 date에 확정할 수 없게 하는 문제 */
function problemsOf(t: Template, schedule: Schedule | null, accts: Map<string, Acct>, date: string | null): string[] {
  const out: string[] = [];
  if (!schedule) out.push("일정 형식을 알 수 없습니다.");
  const lines = tplLines(t);
  if (Array.isArray(t.lines) && lines.length < t.lines.length) out.push("계정이 정해지지 않은 줄이 있습니다. '수정'에서 계정을 고르세요.");
  else if (lines.length < 2) out.push("분개가 없습니다.");
  else if (lines.reduce((s, l) => s + l.debit_minor - l.credit_minor, 0) !== 0) out.push("차변과 대변 합계가 다릅니다.");
  for (const l of lines) {
    const a = accts.get(l.account_id);
    if (!a) out.push("없는 계정이 들어 있습니다.");
    else if (!a.is_postable) out.push(`상위 계정이라 쓸 수 없음: ${a.label}`);
    else if (a.status !== "ACTIVE") out.push(`해지된 계정: ${a.label}`);
    else if (date && a.opened_on && date < a.opened_on) out.push(`${a.label} 개설일(${a.opened_on}) 전`);
    else if (date && a.closed_on && date > a.closed_on) out.push(`${a.label} 해지일(${a.closed_on}) 뒤`);
  }
  return [...new Set(out)];
}

const kindOf = (lines: CheckedEntry["lines"], accts: Map<string, Acct>) =>
  lines.some((l) => l.debit > 0 && accts.get(l.accountId)?.type === "EXPENSE") ? "expense"
    : lines.some((l) => l.credit > 0 && accts.get(l.accountId)?.type === "INCOME") ? "income" : "transfer";

const RULE_COLS = "id, name, status, template_json, expected_amount_minor, start_date, end_date, next_run_date, activation_cutoff";

const loadRule = (db: DB, L: string, id: string) =>
  db.prepare(`SELECT ${RULE_COLS}, (SELECT max(expected_date) FROM recurring_occurrences o WHERE o.ledger_id=r.ledger_id AND o.rule_id=r.id) AS last_date
              FROM recurring_rules r WHERE ledger_id=? AND id=?`).bind(L, id).first<RuleRow & { last_date: string | null }>();

const forbidden = { error: "forbidden", message: "고정거래 설정은 관리자만 바꿀 수 있습니다." } satisfies ApiError;

// ---------------------------------------------------------------- 목록
recurringRoutes.get("/:ledgerId/recurring", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId");
  const [rules, recon] = await db.batch([
    db.prepare(`SELECT ${RULE_COLS},
                  (SELECT count(*) FROM recurring_occurrences o JOIN journal_entries e ON e.ledger_id=o.ledger_id AND e.id=o.actual_entry_id
                   WHERE o.ledger_id=r.ledger_id AND o.rule_id=r.id AND e.status<>'POSTED') AS drafts,
                  (SELECT max(expected_date) FROM recurring_occurrences o WHERE o.ledger_id=r.ledger_id AND o.rule_id=r.id) AS last_date
                FROM recurring_rules r WHERE r.ledger_id=? ORDER BY r.name, r.id`).bind(L),
    db.prepare("SELECT max(as_of_date) AS d FROM account_reconciliations WHERE ledger_id=? AND balance_basis='POSTED_NATURAL_SIGN'").bind(L),
  ]);
  const accts = await accountsOf(db, L);
  const today = todayKst();
  const lastRecon = (recon!.results[0] as { d: string | null } | undefined)?.d ?? null;
  const defaultStart = lastRecon ? addDays(lastRecon, 1) : today;
  const until = addDays(today, UPCOMING_DAYS);
  const upcoming: RecurringResponse["upcoming"] = [];

  const out: RecurringRule[] = (rules!.results as (RuleRow & { drafts: number; last_date: string | null })[]).map((r) => {
    const t = parseTpl(r.template_json);
    const schedule = parseSchedule(t.schedule);
    const lines = tplLines(t);
    const amount = r.expected_amount_minor ?? lines.reduce((s, l) => s + l.debit_minor, 0);
    // 확정 가능 여부를 볼 날짜: 켜진 규칙은 다음 회차, 옮겨 온 규칙은 기본 기록 시작일 이후 첫 회차
    const probeDate = r.status === "ACTIVE" ? r.next_run_date
      : r.status === "REVIEW" && schedule ? nextOnOrAfter(schedule, max(defaultStart, r.start_date)) : null;
    if (r.status === "ACTIVE" && schedule && r.next_run_date)
      for (const d of occurrencesBetween(schedule, r.next_run_date, r.end_date && r.end_date < until ? r.end_date : until))
        upcoming.push({ ruleId: r.id, name: r.name, date: d, amount });
    return {
      id: r.id, name: r.name, status: r.status, schedule, startDate: r.start_date, endDate: r.end_date,
      nextRunDate: r.next_run_date, activationCutoff: r.activation_cutoff, amount,
      memo: typeof t.memo === "string" && t.memo ? t.memo : null,
      lines: lines.map((l, i) => {
        const a = accts.get(l.account_id);
        return { lineNo: i + 1, accountId: l.account_id, account: a?.label ?? "(없는 계정)", type: a?.type ?? "ASSET", debit: l.debit_minor, credit: l.credit_minor };
      }),
      allocations: (Array.isArray(t.allocations) ? t.allocations : []).map((x) => ({
        lineNo: lines.findIndex((l) => l.line_no === x.line_no) + 1, attribution: x.attribution, memberId: x.member_id, amount: x.amount_minor,
      })).filter((x) => x.lineNo > 0),
      source: t.source === "ONBLUR_FIXED" ? "ONBLUR" : "MANUAL",
      problems: r.status === "ENDED" ? [] : problemsOf(t, schedule, accts, probeDate),
      notes: [...strings(t.issues), ...strings(t.notes)],
      drafts: r.drafts, lastDate: r.last_date,
    };
  });
  upcoming.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  return c.json<RecurringResponse>({ rules: out, defaultStart, upcoming });
});

// ---------------------------------------------------------------- 등록·수정
interface CheckedRule { name: string; memo: string | null; entry: CheckedEntry; schedule: Schedule; start: string; end: string | null }

async function checkRule(db: DB, L: string, raw: unknown): Promise<CheckedRule> {
  if (!raw || typeof raw !== "object") throw new Invalid("요청 형식이 올바르지 않습니다.");
  const b = raw as Partial<RuleRequest>;
  const name = text(b.name, "이름", 100, true)!;
  const schedule = parseSchedule(b.schedule);
  if (!schedule) throw new Invalid("반복 일정을 고르세요.");
  if (!isDate(b.startDate)) throw new Invalid("시작일 형식이 올바르지 않습니다(YYYY-MM-DD).");
  let end: string | null = null;
  if (b.endDate !== undefined && b.endDate !== null && b.endDate !== "") {
    if (!isDate(b.endDate)) throw new Invalid("종료일 형식이 올바르지 않습니다(YYYY-MM-DD).");
    if (b.endDate < b.startDate) throw new Invalid("종료일은 시작일 이후여야 합니다.");
    end = b.endDate;
  }
  // 분개·계정·귀속 검사는 거래 입력과 같은 규칙으로
  const entry = await checkEntry(db, L, { date: b.startDate, title: name, memo: b.memo, lines: b.lines, allocations: b.allocations, post: false });
  return { name, memo: entry.memo, entry, schedule, start: b.startDate, end };
}

function templateOf(v: CheckedRule, accts: Map<string, Acct>, old: Template = {}): Template {
  return {
    ...old,
    version: 1,
    source: old.source ?? "MANUAL",
    transaction_type: kindOf(v.entry.lines, accts),
    title: v.name,
    memo: v.memo,
    amount_minor: v.entry.lines.reduce((s, l) => s + l.debit, 0),
    lines: v.entry.lines.map((l, i) => ({ line_no: i + 1, account_id: l.accountId, debit_minor: l.debit, credit_minor: l.credit })),
    allocations: v.entry.allocations.map((x) => ({ line_no: x.lineNo, attribution: x.attribution, member_id: x.memberId, amount_minor: x.amount })),
    schedule: v.schedule,
    issues: [], // 사람이 고쳤으므로 이전 도구의 미확정 표시는 지운다
  };
}

recurringRoutes.post("/:ledgerId/recurring", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId");
  if (c.get("role") !== "ADMIN") return c.json<ApiError>(forbidden, 403);
  const raw = await body(c);
  const v = await checkRule(db, L, raw);
  const accts = await accountsOf(db, L);
  const t = templateOf(v, accts);
  const next = nextOnOrAfter(v.schedule, v.start);
  if (v.end && next > v.end) throw new Invalid("시작일과 종료일 사이에 회차가 없습니다.");
  const status = (raw as RuleRequest).activate === false ? "PAUSED" : "ACTIVE";
  if (status === "ACTIVE") {
    const p = problemsOf(t, v.schedule, accts, next);
    if (p.length) throw new Invalid(p.join(" · "));
  }
  const id = crypto.randomUUID();
  const r = await run([
    db.prepare(`INSERT INTO recurring_rules (id, ledger_id, name, template_json, expected_amount_minor, frequency, start_date, end_date, month_end_policy, next_run_date, activation_cutoff, status)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, L, v.name, JSON.stringify(t), t.amount_minor as number, FREQUENCY[v.schedule.unit], v.start, v.end, MONTH_END_POLICY[v.schedule.unit], next, addDays(v.start, -1), status),
    auditRow(db, L, user, "RULE_CREATE", "recurring_rule", id, { name: v.name, status, nextRunDate: next, template: t }),
  ], db);
  if (r) return c.json(r.body, r.status);
  return c.json({ id, status, nextRunDate: next }, 201);
});

recurringRoutes.put("/:ledgerId/recurring/:ruleId", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId"), id = c.req.param("ruleId");
  if (c.get("role") !== "ADMIN") return c.json<ApiError>(forbidden, 403);
  const cur = await loadRule(db, L, id);
  if (!cur) return c.json<ApiError>({ error: "not_found" }, 404);
  const v = await checkRule(db, L, await body(c));
  const accts = await accountsOf(db, L);
  const old = parseTpl(cur.template_json);
  const t = templateOf(v, accts, old);
  // 다음 회차: 시작일·기록 시작일·마지막으로 만든 회차 뒤. 켜진 규칙은 지난 날짜로 거슬러 만들지 않는다.
  let base = max(v.start, cur.activation_cutoff && addDays(cur.activation_cutoff, 1), cur.last_date && addDays(cur.last_date, 1));
  const today = todayKst();
  if (cur.status === "ACTIVE") base = max(base, cur.next_run_date && cur.next_run_date < today ? cur.next_run_date : today);
  const next = nextOnOrAfter(v.schedule, base);
  if (cur.status === "ACTIVE") {
    if (v.end && next > v.end) throw new Invalid("다음 회차가 종료일 뒤입니다. 그만 쓰려면 '종료'를 누르세요.");
    const p = problemsOf(t, v.schedule, accts, next);
    if (p.length) throw new Invalid(p.join(" · "));
  }
  const r = await run([
    db.prepare(`UPDATE recurring_rules SET name=?, template_json=?, expected_amount_minor=?, frequency=?, month_end_policy=?, start_date=?, end_date=?, next_run_date=?
                WHERE ledger_id=? AND id=?`)
      .bind(v.name, JSON.stringify(t), t.amount_minor as number, FREQUENCY[v.schedule.unit], MONTH_END_POLICY[v.schedule.unit], v.start, v.end, next, L, id),
    auditRow(db, L, user, "RULE_UPDATE", "recurring_rule", id, { name: v.name, nextRunDate: next, template: t }, null,
      { name: cur.name, startDate: cur.start_date, endDate: cur.end_date, nextRunDate: cur.next_run_date, template: old }),
  ], db);
  if (r) return c.json(r.body, r.status);
  return c.json({ id, status: cur.status, nextRunDate: next });
});

/** 켜기(기록 시작일 from부터) · 일시정지 · 종료 */
recurringRoutes.post("/:ledgerId/recurring/:ruleId/status", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId"), id = c.req.param("ruleId");
  if (c.get("role") !== "ADMIN") return c.json<ApiError>(forbidden, 403);
  const b = (await body(c)) as Partial<RuleStatusRequest>;
  if (!b || !["ACTIVE", "PAUSED", "ENDED"].includes(b.status as string)) throw new Invalid("상태 값이 올바르지 않습니다.");
  const cur = await loadRule(db, L, id);
  if (!cur) return c.json<ApiError>({ error: "not_found" }, 404);
  const to = b.status as RuleStatusRequest["status"];
  let next = cur.next_run_date, cutoff = cur.activation_cutoff;

  if (to === "ACTIVE") {
    const from = b.from ?? todayKst();
    if (!isDate(from)) throw new Invalid("기록 시작일 형식이 올바르지 않습니다(YYYY-MM-DD).");
    const t = parseTpl(cur.template_json);
    const schedule = parseSchedule(t.schedule);
    if (!schedule) throw new Invalid("일정 형식을 알 수 없어 켤 수 없습니다. 먼저 규칙을 고치세요.");
    // 옮겨 온 규칙은 기록 시작일 전날을 경계로 삼는다. 다시 켜는 규칙은 경계를 그대로 두어(이미 만든 회차와 맞물리게) 다음 회차만 옮긴다.
    if (cur.status === "REVIEW" || !cutoff) cutoff = addDays(from, -1);
    next = nextOnOrAfter(schedule, max(from, cur.start_date, addDays(cutoff, 1), cur.last_date && addDays(cur.last_date, 1)));
    if (cur.end_date && next > cur.end_date) throw new Invalid(`종료일(${cur.end_date})이 지나 켤 수 없습니다. 종료일을 고친 뒤 켜세요.`);
    const p = problemsOf(t, schedule, await accountsOf(db, L), next);
    if (p.length) throw new Invalid(`${cur.name}: ${p.join(" · ")}`);
  } else if (to === "PAUSED" && cur.status !== "ACTIVE") {
    throw new Invalid("켜져 있는 규칙만 일시정지할 수 있습니다.");
  }

  const r = await run([
    db.prepare("UPDATE recurring_rules SET status=?, next_run_date=?, activation_cutoff=? WHERE ledger_id=? AND id=?").bind(to, next, cutoff, L, id),
    auditRow(db, L, user, "RULE_STATUS", "recurring_rule", id, { status: to, nextRunDate: next, activationCutoff: cutoff }, null,
      { status: cur.status, nextRunDate: cur.next_run_date, activationCutoff: cur.activation_cutoff }),
  ], db);
  if (r) return c.json(r.body, r.status);
  return c.json({ id, status: to, nextRunDate: next });
});

// ---------------------------------------------------------------- 회차 초안 만들기
/** 켜진 규칙 중 오늘까지 때가 된 회차의 초안을 만든다. 여러 번 불러도 같은 회차를 두 번 만들지 않는다
 *  (회차 UNIQUE(규칙, 날짜)가 겹치면 그 규칙의 batch 전체가 취소된다). 앱을 열 때 화면이 부른다. */
recurringRoutes.post("/:ledgerId/recurring/run", async (c) => {
  const db = c.env.DB, L = c.get("ledgerId"), user = c.get("userId");
  const today = todayKst();
  const { results: due } = await db.prepare(`SELECT ${RULE_COLS} FROM recurring_rules WHERE ledger_id=? AND status='ACTIVE' AND next_run_date<=?`)
    .bind(L, today).all<RuleRow>();
  if (due.length === 0) return c.json<RecurringRunResult>({ created: 0 });

  const [accts, mem, cls] = await Promise.all([
    accountsOf(db, L),
    db.prepare("SELECT id FROM ledger_members WHERE ledger_id=? AND status='ACTIVE'").bind(L).all<{ id: string }>(),
    db.prepare("SELECT period_start AS s, period_end AS e FROM period_closings WHERE ledger_id=?").bind(L).all<{ s: string; e: string }>(),
  ]);
  const members = new Set(mem.results.map((m) => m.id));
  const closed = (d: string) => cls.results.some((p) => d >= p.s && d <= p.e);

  let created = 0;
  for (const rule of due) {
    const t = parseTpl(rule.template_json);
    const schedule = parseSchedule(t.schedule);
    const lines = tplLines(t);
    if (!schedule || lines.length < 2 || !rule.next_run_date) continue;
    const entry: CheckedEntry = {
      date: "", time: null, title: rule.name, memo: typeof t.memo === "string" && t.memo ? t.memo : null, post: false,
      lines: lines.map((l) => ({ accountId: l.account_id, debit: l.debit_minor, credit: l.credit_minor })),
      allocations: allocationsFor(t, lines, accts, members),
    };
    const amount = rule.expected_amount_minor ?? entry.lines.reduce((s, l) => s + l.debit, 0);

    const dates: string[] = [];
    let d = rule.next_run_date;
    while (d <= today && dates.length < MAX_PER_RUN && !(rule.end_date && d > rule.end_date)) {
      dates.push(d);
      d = nextAfter(schedule, d);
    }
    const ended = !!rule.end_date && d > rule.end_date;
    const stmts: D1PreparedStatement[] = [];
    let n = 0;
    for (const date of dates) {
      const occ = crypto.randomUUID();
      if (closed(date)) {
        // 마감된 기간에는 전표를 만들 수 없으므로 회차만 '건너뜀'으로 남긴다
        stmts.push(db.prepare(`INSERT INTO recurring_occurrences (id, ledger_id, rule_id, occurrence_key, expected_date, expected_amount_minor, state)
                               VALUES (?, ?, ?, ?, ?, ?, 'SKIPPED')`).bind(occ, L, rule.id, date, date, amount));
        continue;
      }
      const eid = crypto.randomUUID();
      stmts.push(
        db.prepare(`INSERT INTO journal_entries (id, ledger_id, transaction_date, title, memo, entry_kind, origin, status, created_by)
                    VALUES (?, ?, ?, ?, ?, 'NORMAL', 'SYSTEM', 'DRAFT', ?)`).bind(eid, L, date, rule.name, entry.memo, user),
        ...lineStmts(db, L, eid, entry),
        db.prepare(`INSERT INTO recurring_occurrences (id, ledger_id, rule_id, occurrence_key, expected_date, expected_amount_minor, actual_entry_id, state)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'MATCHED')`).bind(occ, L, rule.id, date, date, amount, eid),
        auditRow(db, L, user, "ENTRY_CREATE", "journal_entry", eid, { date, title: rule.name, recurringRuleId: rule.id, lines: entry.lines, allocations: entry.allocations }),
      );
      n++;
    }
    // 회차를 다 넣은 뒤에 다음 실행일을 옮긴다(회차 트리거가 규칙이 켜져 있는지 본다)
    stmts.push(db.prepare("UPDATE recurring_rules SET next_run_date=?, status=? WHERE ledger_id=? AND id=? AND next_run_date=?")
      .bind(d, ended ? "ENDED" : "ACTIVE", L, rule.id, rule.next_run_date));
    const r = await run(stmts, db);
    if (r) console.warn("recurring run skipped", rule.id, r.body.message); // 동시에 다른 요청이 만든 경우 등
    else created += n;
  }
  return c.json<RecurringRunResult>({ created });
});
