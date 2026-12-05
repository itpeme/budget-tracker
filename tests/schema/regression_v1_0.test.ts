// 스키마 v1.0 회귀 검사 124개 — design-file/test_family_bookkeeping_v1_0.py 를 D1(로컬 workerd)로 옮김.
// 번호·이름·순서·데이터는 파이썬판과 같다. 가상 데이터만 쓴다(실제 ONBLUR 데이터 없음).
// 파이썬판과 다른 점:
//  - 01: D1 내부 테이블(_cf_*, d1_migrations와 그것이 만드는 sqlite_sequence)은 비교에서 뺀다.
//        (스키마 자체에는 AUTOINCREMENT가 없다.)
//  - 94·118·124: D1은 PRAGMA integrity_check를 허용하지 않아(SQLITE_AUTH) PRAGMA quick_check로 검사한다.
//        quick_check는 인덱스 내용과 테이블의 일치 여부는 보지 않는다.
//  - 109: SAVEPOINT 대신 D1 batch()의 원자성으로 검사한다(D1은 BEGIN/SAVEPOINT를 쓰지 않음).
//  - 거절 판정: sqlite3.IntegrityError 대신 D1 오류 메시지의 SQLITE_CONSTRAINT.
import { env } from "cloudflare:workers";
import { describe, expect } from "vitest";
import {
  ago,
  DAY,
  ins,
  ok,
  q,
  reject,
  rows,
  scalar,
  setup,
  sleep,
  stamp,
  update,
  type V,
} from "./helpers";

type Kw = Record<string, V>;
const S = (n: number, ch: string) => ch.repeat(n);

// ---------------------------------------------------------------- 도메인 도우미 (파이썬판과 같은 기본값)
const invite = (i: string, when?: Date) => {
  const d = when ?? ago(1000);
  return ins("invitations", {
    id: i, ledger_id: "L", token_hash: i.repeat(64).slice(0, 64), created_by: "admin",
    created_at: stamp(d), expires_at: stamp(new Date(d.getTime() + 7 * DAY)),
  });
};
const consume = (i: string, u: string) => update("invitations", i, { consumed_by: u, consumed_at: stamp() });
const approve = (i: string, u = "admin") =>
  update("ledger_members", "invite:" + i, { status: "ACTIVE", approved_by: u, approved_at: stamp() });
const acct = (id: string, type: string, ledger = "L", kw: Kw = {}) =>
  ins("accounts", { id, ledger_id: ledger, code: id, name: id, type, ...kw });
const entry = (i: string, o: { actor?: string; ledger?: string; date?: string } & Kw = {}) => {
  const { actor = "admin", ledger = "L", date = "2024-03-10", ...kw } = o;
  return ins("journal_entries", { id: i, ledger_id: ledger, transaction_date: date, created_by: actor, ...kw });
};
const line = (i: string, e: string, a: string, d = 0, c = 0, n = 1, ledger = "L") =>
  ins("journal_lines", { id: i, ledger_id: ledger, entry_id: e, account_id: a, line_no: n, debit_minor: d, credit_minor: c });
const alloc = (i: string, l: string, amt: number, kind = "SHARED", member: string | null = null, ledger = "L") =>
  ins("expense_allocations", { id: i, ledger_id: ledger, journal_line_id: l, amount_minor: amt, attribution_type: kind, member_id: member });
const post = (i: string, actor = "admin") => update("journal_entries", i, { status: "POSTED", posted_by: actor, posted_at: stamp() });
const spend = async (i: string, o: { actor?: string; amount?: number; source?: string } & Kw = {}) => {
  const { actor = "admin", amount = 5000, source: src = "card", ...kw } = o;
  await entry(i, { actor, ...kw });
  await line(i + "a", i, "food", amount);
  await line(i + "b", i, src, 0, amount, 2);
  await alloc(i + "x", i + "a", amount);
};
const transfer = async (i: string, a: string, b: string, amount = 1000, kw: Kw = {}) => {
  await entry(i, kw);
  await line(i + "a", i, a, amount);
  await line(i + "b", i, b, 0, amount, 2);
};
const source = (i: string, kind = "SMS", kw: Kw = {}) =>
  ins("source_transactions", { id: i, ledger_id: "L", source_type: kind, raw_payload_json: "{}", ...kw });
const link = (i: string, e: string, s: string) =>
  ins("journal_source_links", { id: i, ledger_id: "L", journal_entry_id: e, source_transaction_id: s });
const match = (i: string, a: string, b: string, kind = "DUPLICATE", status = "CONFIRMED", actor = "admin") => {
  const [x, y] = [a, b].sort();
  return ins("transaction_matches", {
    id: i, ledger_id: "L", source_a_id: x!, source_b_id: y!, match_type: kind, status,
    confirmed_by: status === "CONFIRMED" ? actor : null, confirmed_at: status === "CONFIRMED" ? stamp() : null,
  });
};
// 앱 경계(Workers API)의 대표 권한 질의. DB RLS가 아니다.
const authRead = async (user: string, ledger: string) =>
  Boolean(await scalar(
    "SELECT EXISTS(SELECT 1 FROM ledger_members m JOIN users u ON u.id=m.user_id JOIN ledgers l ON l.id=m.ledger_id " +
    "WHERE m.user_id=? AND m.ledger_id=? AND m.status='ACTIVE' AND u.status='ACTIVE' AND l.status='ACTIVE')", user, ledger));
const adminOk = async (user: string, ledger: string) =>
  (await authRead(user, ledger)) &&
  Boolean(await scalar("SELECT EXISTS(SELECT 1 FROM ledger_members WHERE user_id=? AND ledger_id=? AND role='ADMIN' AND status='ACTIVE')", user, ledger));
const expenseSum = () => scalar("SELECT sum(expense_minor) FROM v_expense_attribution WHERE ledger_id='L'");
const reversal = async (i: string, amount = 5000, attr = "SHARED", member: string | null = null, date = "2024-04-01") => {
  await entry(i, { date, entry_kind: "REVERSAL", reversed_entry_id: "purchase", correction_reason: "test" });
  await line(i + "a", i, "card", amount);
  await line(i + "b", i, "food", 0, amount, 2);
  await alloc(i + "x", i + "b", amount, attr, member);
};
const occ = (id: string, dt: string, key: string) =>
  ins("recurring_occurrences", { id, ledger_id: "L", rule_id: "rule", expected_date: dt, occurrence_key: key });
const inst = (i: string, no: number, amount = 600) =>
  ins("installment_schedules", { id: i, ledger_id: "L", card_id: "cc", purchase_entry_id: "installpurchase",
    installment_no: no, installment_total: 2, principal_minor: amount });
const integrityOk = async () => expect(await scalar("PRAGMA quick_check")).toBe("ok");
const fkClean = async () => expect(await rows("PRAGMA foreign_key_check")).toEqual([]);

const TABLES = ("users auth_identities auth_sessions families family_members invitations ledgers ledger_members accounts " +
  "bank_accounts credit_cards loans installment_schedules insurance_policies insurance_valuations journal_entries " +
  "journal_lines expense_allocations journal_source_links import_batches import_profiles source_transactions " +
  "transaction_matches classification_rules recurring_rules recurring_occurrences account_reconciliations audit_logs " +
  "period_closings backup_records migration_mappings change_requests").split(" ");

describe("스키마 v1.0 회귀 검사 (D1)", () => {
  // ---------------------------------------------------- 기본 데이터
  setup(async () => {
    for (const u of ["admin", "member", "outsider", "pending", "other", "extra", "disabled"])
      await ins("users", { id: u, display_name: u, status: u === "disabled" ? "DISABLED" : "ACTIVE" });
    for (const [lid, u, kind] of [["L", "admin", "SHARED"], ["X", "other", "PERSONAL"]] as const)
      await ins("ledgers", { id: lid, name: lid, kind, created_by: u });
    for (const [i, u] of [["i1", "member"], ["i2", "pending"]] as const) {
      await invite(i);
      await consume(i, u);
    }
    await approve("i1");
    for (const [a, t] of [["bank", "ASSET"], ["bank2", "ASSET"], ["card", "LIABILITY"], ["loan", "LIABILITY"], ["food", "EXPENSE"],
      ["interest", "EXPENSE"], ["income", "INCOME"], ["equity", "EQUITY"], ["ins", "ASSET"], ["ins2", "ASSET"]] as const)
      await acct(a, t);
    await acct("group", "EXPENSE", "L", { is_postable: 0 });
    await acct("group2", "EXPENSE", "L", { is_postable: 0, parent_id: "group" });
    await acct("closed", "ASSET", "L", { status: "CLOSED", closed_on: "2020-01-01" });
    await acct("xbank", "ASSET", "X");
  }, "기본 사용자·장부·계정");

  ok("01 exact 32 table names vs design", async () => {
    const names = (await rows("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' AND name<>'d1_migrations'"))
      .map((r) => r[0] as string);
    expect(names.sort()).toEqual([...TABLES].sort());
  });
  ok("02 ledger creator auto admin", async () => expect(await adminOk("admin", "L")).toBe(true));
  ok("03 active member access", async () => expect(await authRead("member", "L")).toBe(true));
  ok("04 pending outsider cross-ledger deny (auth query)", async () =>
    expect([await authRead("pending", "L"), await authRead("outsider", "L"), await authRead("member", "X")]).toEqual([false, false, false]));
  ok("05 member not administrator (auth query)", async () => expect(await adminOk("member", "L")).toBe(false));
  reject("06 last admin downgrade", () => update("ledger_members", "bootstrap:L", { role: "MEMBER", approved_by: "admin", approved_at: stamp() }));
  reject("07 last admin disabled", () => update("users", "admin", { status: "DISABLED" }));
  reject("08 invitation reused", () => consume("i1", "extra"));
  reject("09 expired invitation cannot issue", () => invite("i3", ago(8 * DAY)));
  reject("10 ordinary member cannot approve", () => approve("i2", "member"));
  reject("11 direct active membership blocked", () =>
    ins("ledger_members", { id: "bad", ledger_id: "L", user_id: "outsider", status: "ACTIVE", role: "ADMIN", approved_by: "admin", approved_at: stamp() }));
  reject("12 pending without invite blocked", () => ins("ledger_members", { id: "bad", ledger_id: "L", user_id: "outsider" }));
  reject("13 member cannot create invite", () => {
    const d = ago(2000);
    return ins("invitations", { id: "bad", ledger_id: "L", token_hash: S(64, "b"), created_by: "member",
      created_at: stamp(d), expires_at: stamp(new Date(d.getTime() + 7 * DAY)) });
  });
  setup(() => ins("auth_identities", { id: "google", user_id: "admin", provider: "GOOGLE", provider_subject: "g1" }));
  reject("14 provider subject unique", () => ins("auth_identities", { id: "dup", user_id: "member", provider: "GOOGLE", provider_subject: "g1" }));
  ok("15 one user can link Apple separately", () => ins("auth_identities", { id: "apple", user_id: "admin", provider: "APPLE", provider_subject: "a1" }));
  reject("16 outsider creates journal", () => entry("bad", { actor: "outsider" }));
  reject("17 pending creates journal", () => entry("bad", { actor: "pending" }));
  reject("18 cross ledger creator", () => entry("bad", { actor: "member", ledger: "X" }));
  reject("19 posted direct insert", () => entry("bad", { status: "POSTED", posted_by: "admin", posted_at: stamp() }));
  reject("20 hierarchy cycle", () => update("accounts", "group", { parent_id: "group2" }));
  reject("21 wrong account parent type", () => acct("bad", "ASSET", "L", { parent_id: "group" }));
  reject("22 cross ledger parent", () => acct("bad", "ASSET", "L", { parent_id: "xbank" }));
  setup(() => spend("purchase", { actor: "member" }));
  ok("23 member balanced card expense posts", () => post("purchase", "member"));
  reject("24 posted header edit", () => update("journal_entries", "purchase", { title: "bad" }));
  reject("25 posted line edit", () => update("journal_lines", "purchasea", { debit_minor: 6000 }));
  reject("26 posted allocation edit", () => update("expense_allocations", "purchasex", { amount_minor: 1 }));
  reject("27 posted line delete", () => q("DELETE FROM journal_lines WHERE id='purchasea'"));
  reject("28 posted line insert", () => line("bad", "purchase", "food", 1, 0, 3));
  setup(async () => {
    await entry("draft");
    await line("drafta", "draft", "bank", 1);
  });
  reject("29 move draft line into posted entry", () => update("journal_lines", "drafta", { entry_id: "purchase", line_no: 3 }));
  reject("30 cross ledger account", () => line("bad", "draft", "xbank", 1, 0, 2));
  reject("31 zero line", () => line("bad", "draft", "bank", 0, 0, 2));
  reject("32 negative debit", () => line("bad", "draft", "bank", -1, 0, 2));
  reject("33 noninteger debit", () => line("bad", "draft", "bank", 1.5, 0, 2));
  reject("34 both debit credit", () => line("bad", "draft", "bank", 1, 1, 2));
  setup(() => line("draftb", "draft", "bank2", 0, 2, 2));
  reject("35 unbalanced entry", () => post("draft"));
  setup(async () => {
    await entry("single");
    await line("singlea", "single", "bank", 1);
  });
  reject("36 fewer than two lines", () => post("single"));
  setup(async () => {
    await entry("grouped");
    await line("groupeda", "grouped", "group", 10);
    await line("groupedb", "grouped", "bank", 0, 10, 2);
    await alloc("groupedx", "groupeda", 10);
  });
  reject("37 group account posting", () => post("grouped"));
  setup(() => transfer("closedacct", "closed", "bank"));
  reject("38 closed account posting", () => post("closedacct"));
  setup(async () => {
    await spend("allocbad");
    await update("expense_allocations", "allocbadx", { amount_minor: 10 });
  });
  reject("39 allocation sum mismatch", () => post("allocbad"));
  reject("40 other ledger member allocation", () => alloc("bad", "allocbada", 10, "PERSONAL", "bootstrap:X"));
  reject("41 allocation on nonexpense", () => alloc("bad", "allocbadb", 10));
  setup(() => transfer("payment", "card", "bank", 5000));
  ok("42 card payment posts without expense", () => post("payment"));
  ok("43 payment does not double count expense", async () => expect(await expenseSum()).toBe(5000));
  setup(() => transfer("banktransfer", "bank2", "bank", 2000));
  ok("44 transfer posts", () => post("banktransfer"));
  setup(async () => {
    await entry("splitloan");
    await line("splitloan1", "splitloan", "loan", 800);
    await line("splitloan2", "splitloan", "interest", 200, 0, 2);
    await line("splitloan3", "splitloan", "bank", 0, 1000, 3);
    await alloc("splitloanx", "splitloan2", 200);
  });
  ok("45 loan split posting", () => post("splitloan"));
  ok("46 loan principal excluded from expenses", async () => expect(await expenseSum()).toBe(5200));
  reject("47 member cannot create reversal", () =>
    entry("bad", { actor: "member", entry_kind: "REVERSAL", reversed_entry_id: "purchase", correction_reason: "test" }));
  setup(() => reversal("badrev", 4999));
  reject("48 wrong reversal amount", () => post("badrev"));
  setup(() => reversal("badattr", 5000, "PERSONAL", "invite:i1"));
  reject("49 wrong reversal attribution", () => post("badattr"));
  setup(() => reversal("rev"));
  ok("50 exact full reversal", () => post("rev"));
  setup(() => reversal("rev2"));
  reject("51 duplicate full reversal", () => post("rev2"));
  ok("52 reversal net expense", async () => expect(await expenseSum()).toBe(200));
  // 초안이 없는 깨끗한 달 마감
  setup(() => ins("period_closings", { id: "close", ledger_id: "L", period_start: "2023-01-01", period_end: "2023-01-31", closed_by: "admin" }));
  reject("53 insert closed date", () => entry("bad", { date: "2023-01-02" }));
  reject("54 move draft to closed date", () => update("journal_entries", "draft", { transaction_date: "2023-01-02" }));
  reject("55 overlapping close", () =>
    ins("period_closings", { id: "bad", ledger_id: "L", period_start: "2023-01-15", period_end: "2023-02-01", closed_by: "admin" }));
  reject("56 ordinary member cannot close", () =>
    ins("period_closings", { id: "bad", ledger_id: "L", period_start: "2023-02-01", period_end: "2023-02-28", closed_by: "member" }));
  reject("57 close with drafts", () =>
    ins("period_closings", { id: "bad", ledger_id: "L", period_start: "2024-03-01", period_end: "2024-03-31", closed_by: "admin" }));
  setup(() => transfer("future", "bank", "bank2", 1000, { date: "2099-01-01" }));
  reject("58 future cannot post", () => post("future"));
  // 가져오기 원본
  setup(() => ins("import_batches", { id: "batch", ledger_id: "L", source_type: "BANK_EXCEL", file_sha256: S(64, "a"), parser_version: "1", imported_by: "admin" }));
  reject("59 identical file batch", () =>
    ins("import_batches", { id: "batch2", ledger_id: "L", source_type: "BANK_EXCEL", file_sha256: S(64, "a"), parser_version: "2", imported_by: "admin" }));
  setup(async () => {
    await source("s1", "SMS", { raw_amount_minor: 5000, fingerprint: "same" });
    await source("s2", "KAKAO", { raw_amount_minor: 5000, fingerprint: "same" });
    await source("s3", "CARD_EXCEL", { raw_amount_minor: 5000, fingerprint: "same" });
    await source("s4", "SMS", { raw_amount_minor: 5000, fingerprint: "same" });
  });
  ok("60 identical fingerprint legal distinct observations", async () =>
    expect(await scalar("SELECT count(*) FROM source_transactions WHERE fingerprint='same'")).toBe(4));
  setup(() => source("external", "BANK_EXCEL", { source_account_key: "k", source_type_code: "approval", source_record_id: "ref1", raw_amount_minor: -100 }));
  reject("61 exact provider id duplicate", () =>
    source("external2", "BANK_EXCEL", { source_account_key: "k", source_type_code: "approval", source_record_id: "ref1" }));
  setup(() => source("raw1", "ONBLUR", { source_book_key: "family", source_type_code: "expense", source_file_sha256: S(64, "f"),
    source_row_number: 1, source_record_id: "o1", raw_amount_minor: -100 }));
  reject("62 exact onblur id duplicate", () => source("raw2", "ONBLUR", { source_book_key: "family", source_type_code: "expense",
    source_file_sha256: S(64, "g"), source_row_number: 2, source_record_id: "o1" }));
  reject("63 identical source file row", () => source("raw2", "ONBLUR", { source_book_key: "family", source_type_code: "expense",
    source_file_sha256: S(64, "f"), source_row_number: 1 }));
  setup(() => source("rawzero", "ONBLUR", { source_book_key: "family", source_type_code: "opening", source_file_sha256: S(64, "f"),
    source_row_number: 2, raw_amount_minor: 0, record_kind: "OPENING" }));
  ok("64 original signed zero values preserved", async () =>
    expect([await scalar("SELECT raw_amount_minor FROM source_transactions WHERE id='raw1'"),
      await scalar("SELECT raw_amount_minor FROM source_transactions WHERE id='rawzero'")]).toEqual([-100, 0]));
  reject("65 raw evidence immutable", () => update("source_transactions", "raw1", { raw_amount_minor: 100 }));
  reject("66 raw deletion blocked", () => q("DELETE FROM source_transactions WHERE id='raw1'"));
  setup(async () => {
    await spend("imp1", { origin: "IMPORT" });
    await spend("imp2", { origin: "IMPORT" });
  });
  reject("67 import without source cannot post", () => post("imp1"));
  setup(async () => {
    await link("lk1", "imp1", "s1");
    await link("lk4", "imp2", "s4");
    await match("m12", "s1", "s2");
    await match("m23", "s2", "s3");
  });
  reject("68 transitive duplicate third source different journal", () => link("bad", "imp2", "s3"));
  reject("69 merge two already linked groups", () => match("bad", "s3", "s4"));
  setup(() => match("cand", "s3", "s4", "DUPLICATE", "CANDIDATE"));
  reject("70 candidate confirmation transitive conflict", () =>
    update("transaction_matches", "cand", { status: "CONFIRMED", confirmed_by: "admin", confirmed_at: stamp() }));
  setup(async () => {
    await link("lk2", "imp1", "s2");
    await link("lk3", "imp1", "s3");
  });
  reject("71 single source cannot link twice", () => link("bad", "imp2", "s1"));
  reject("72 link move across duplicate groups", () => update("journal_source_links", "lk3", { journal_entry_id: "imp2" }));
  reject("73 zero source not a journal event", () => link("bad", "imp2", "rawzero"));
  ok("74 three source observations one journal posted", () => post("imp1"));
  reject("75 posted source link cannot delete", () => q("DELETE FROM journal_source_links WHERE id='lk1'"));
  reject("76 confirmed match cannot modify", () => update("transaction_matches", "m12", { status: "REJECTED" }));
  reject("77 member cannot confirm match", () => match("bad", "s1", "s4", "RELATED", "CONFIRMED", "member"));
  setup(async () => {
    await source("t1", "BANK_EXCEL", { raw_amount_minor: -100 });
    await source("t2", "BANK_EXCEL", { raw_amount_minor: 100 });
    await transfer("tx", "bank2", "bank", 100, { origin: "IMPORT" });
    await transfer("tx2", "bank2", "bank", 100, { origin: "IMPORT" });
    await match("mt", "t1", "t2", "TRANSFER");
    await link("tl1", "tx", "t1");
  });
  reject("78 transfer sides cannot post separately", () => link("bad", "tx2", "t2"));
  setup(() => link("tl2", "tx", "t2"));
  ok("79 linked transfer posts once", () => post("tx"));
  // 보험과 나머지 테이블
  setup(async () => {
    await ins("insurance_policies", { id: "policy", ledger_id: "L", account_id: "ins", policy_name: "P",
      legacy_paid_baseline_minor: 1000, baseline_date: "2024-01-01", baseline_basis: "verified premiums" });
    await ins("insurance_policies", { id: "policy2", ledger_id: "L", account_id: "ins2", policy_name: "P2" });
    await transfer("ip", "ins", "bank", 1000);
    await post("ip");
    await ins("insurance_valuations", { id: "v1", ledger_id: "L", policy_id: "policy", as_of_date: "2024-04-01", value_minor: 1200,
      valuation_basis: "surrender", recorded_by: "admin", status: "CONFIRMED" });
    await ins("insurance_valuations", { id: "v2", ledger_id: "L", policy_id: "policy", as_of_date: "2024-04-01", value_minor: 1300,
      valuation_basis: "surrender", recorded_by: "admin", status: "CONFIRMED", supersedes_id: "v1" });
  });
  ok("80 valuation supersession", async () =>
    expect(await scalar("SELECT value_minor FROM v_current_insurance_values WHERE policy_id='policy'")).toBe(1300));
  ok("81 unvalued insurance not zero value", async () =>
    expect(await scalar("SELECT value_minor FROM v_current_insurance_values WHERE policy_id='policy2'")).toBe(null));
  ok("82 insurance valuation substitutes not adds", async () =>
    expect(await scalar("SELECT valued_known_subtotal_minor-book_net_assets_minor FROM v_current_net_assets WHERE ledger_id='L'")).toBe(300));
  reject("83 incorrect policy supersession", () => ins("insurance_valuations", { id: "bad", ledger_id: "L", policy_id: "policy2",
    as_of_date: "2024-04-01", value_minor: 1, valuation_basis: "test", recorded_by: "admin", status: "CONFIRMED", supersedes_id: "v2" }));
  reject("84 confirmed valuation immutable", () => update("insurance_valuations", "v2", { value_minor: 999 }));
  reject("85 normal member valuation confirm", () => ins("insurance_valuations", { id: "bad", ledger_id: "L", policy_id: "policy2",
    as_of_date: "2024-04-01", value_minor: 1, valuation_basis: "test", recorded_by: "member", status: "CONFIRMED" }));
  setup(() => ins("recurring_rules", { id: "rule", ledger_id: "L", name: "r", template_json: "{}", frequency: "MONTHLY",
    start_date: "2024-01-01", month_end_policy: "LAST_DAY", next_run_date: "2024-05-01", activation_cutoff: "2024-04-30", status: "ACTIVE" }));
  reject("86 old recurrence not regenerated", () => occ("bad", "2024-04-01", "old"));
  setup(() => occ("occ", "2024-05-01", "may"));
  reject("87 duplicate recurrence date", () => occ("bad", "2024-05-01", "may2"));
  setup(() => ins("account_reconciliations", { id: "rec", ledger_id: "L", account_id: "bank", as_of_date: "2024-05-01",
    computed_balance_minor: -10, balance_basis: "BOOK" }));
  ok("88 unknown balance not zero", async () =>
    expect(await scalar("SELECT difference_minor FROM account_reconciliations WHERE id='rec'")).toBe(null));
  reject("89 cannot approve missing balance", () =>
    update("account_reconciliations", "rec", { state: "APPROVED", approved_by: "admin", evidence_ref: "proof" }));
  reject("90 mapping target cross ledger", () => ins("migration_mappings", { id: "bad", ledger_id: "L", source_system: "ONBLUR",
    source_book_key: "family", entity_kind: "ACCOUNT", source_key: "s", target_id: "xbank", mapping_status: "CONFIRMED",
    reviewed_by: "admin", reviewed_at: stamp() }));
  setup(() => ins("change_requests", { id: "request", ledger_id: "L", journal_entry_id: "purchase", requested_by: "member",
    request_kind: "CANCEL", proposed_json: "{}", reason: "error" }));
  reject("91 member cannot approve correction", () =>
    update("change_requests", "request", { status: "APPROVED", decided_by: "member", decided_at: stamp(), correction_entry_id: "rev" }));
  ok("92 admin approves linked reversal", () =>
    update("change_requests", "request", { status: "APPROVED", decided_by: "admin", decided_at: stamp(), correction_entry_id: "rev" }));
  setup(() => ins("audit_logs", { id: "audit", ledger_id: "L", actor_user_id: "admin", action: "TEST", entity_type: "entry", entity_id: "purchase" }));
  reject("93 audit append only", () => update("audit_logs", "audit", { action: "changed" }));
  ok("94 integrity check", integrityOk);
  ok("95 foreign key check", fkClean);
  // 추가 공격 시나리오와 앱 계약 예시
  reject("96 REPLACE cannot overwrite posted header", () =>
    q("INSERT OR REPLACE INTO journal_entries(id,ledger_id,transaction_date,created_by) VALUES('purchase','L','2024-03-10','admin')"));
  reject("97 REPLACE cannot delete raw source alternate key", () =>
    q("INSERT OR REPLACE INTO source_transactions(id,ledger_id,source_type,source_book_key,source_type_code,source_file_sha256,source_row_number,raw_payload_json) " +
      "VALUES('bad','L','ONBLUR','family','expense',?,1,'{}')", S(64, "f")));
  reject("98 REPLACE cannot silently replace source link", () =>
    q("INSERT OR REPLACE INTO journal_source_links(id,ledger_id,journal_entry_id,source_transaction_id) VALUES('bad','L','imp1','s1')"));
  reject("99 REPLACE cannot replace linked login subject", () =>
    q("INSERT OR REPLACE INTO auth_identities(id,user_id,provider,provider_subject) VALUES('bad','member','GOOGLE','g1')"));
  reject("100 REPLACE cannot rewrite active member", () =>
    q("INSERT OR REPLACE INTO ledger_members(id,ledger_id,user_id,role,status) VALUES('bad','L','member','MEMBER','PENDING')"));
  // 발급과 사용 사이에 실제로 만료되는 초대(원래 7일 유효기간)
  setup(async () => {
    await invite("near", ago(7 * DAY - 500));
    await sleep(650);
  }, "곧 만료되는 초대");
  reject("101 invite expires before consumption", () => consume("near", "extra"));
  ok("102 expired invitation has no pending membership", async () =>
    expect(await scalar("SELECT count(*) FROM ledger_members WHERE user_id='extra'")).toBe(0));
  setup(() => spend("another", { actor: "admin" }));
  reject("103 member cannot post another creator draft", () => post("another", "member"));
  setup(async () => {
    await source("hyb", "CARD_EXCEL", { raw_amount_minor: 200, payment_mode: "UNKNOWN" });
    await spend("hybentry", { amount: 200, origin: "IMPORT" });
    await link("hyblink", "hybentry", "hyb");
  });
  reject("104 unknown payment mode prevents posting", () => post("hybentry"));
  setup(() => update("source_transactions", "hyb", { payment_mode: "CREDIT" }));
  ok("105 verified payment mode permits posting", () => post("hybentry"));
  setup(async () => {
    await source("future_source", "SMS", { raw_amount_minor: 100, transaction_date: "2099-01-01" });
    await spend("future_import", { amount: 100, origin: "IMPORT" });
    await link("future_link", "future_import", "future_source");
  });
  reject("106 future source cannot post via old entry date", () => post("future_import"));
  setup(() => source("opening1", "ONBLUR", { record_kind: "OPENING", source_book_key: "family", source_type_code: "opening",
    source_file_sha256: S(64, "f"), source_row_number: 3, raw_amount_minor: 100 }));
  reject("107 opening record not linked to ordinary transaction", () => link("bad", "imp2", "opening1"));
  setup(async () => {
    await transfer("openingentry", "bank", "equity", 100, { origin: "IMPORT", entry_kind: "OPENING" });
    await link("openinglink", "openingentry", "opening1");
  });
  ok("108 opening only once", () => post("openingentry"));
  // 원자성: 파이썬판의 SAVEPOINT 대신 D1 batch() — 한 문장이라도 거절되면 묶음 전체가 되돌아가야 한다.
  ok("109 rollback all statements after invalid posting", async () => {
    const st = (sql: string, ...p: V[]) => env.DB.prepare(sql).bind(...p);
    let err: unknown = null;
    try {
      await env.DB.batch([
        st("INSERT INTO journal_entries (id,ledger_id,transaction_date,created_by) VALUES ('atomic','L','2024-03-10','admin')"),
        st("INSERT INTO journal_lines (id,ledger_id,entry_id,account_id,line_no,debit_minor,credit_minor) VALUES ('atomic1','L','atomic','bank',1,50,0)"),
        st("INSERT INTO journal_lines (id,ledger_id,entry_id,account_id,line_no,debit_minor,credit_minor) VALUES ('atomic2','L','atomic','bank2',2,0,49)"),
        st("UPDATE journal_entries SET status='POSTED',posted_by='admin',posted_at=? WHERE id='atomic'", stamp()),
      ]);
    } catch (e) {
      err = e;
    }
    expect(err, "불균형 확정은 거절되어야 함").not.toBeNull();
    expect(await scalar("SELECT count(*) FROM journal_entries WHERE id='atomic'")).toBe(0);
    expect(await scalar("SELECT count(*) FROM journal_lines WHERE entry_id='atomic'")).toBe(0);
  });
  // 보험료는 명시적 납입 표시이며 장부 자산·평가액과 같지 않다.
  setup(async () => {
    await transfer("premium", "ins", "bank", 300, { date: "2024-05-01" });
    await update("journal_lines", "premiuma", { insurance_policy_id: "policy", premium_delta_minor: 400 });
    await post("premium");
  });
  ok("110 verified baseline plus actual premium markers", async () =>
    expect(await scalar("SELECT cumulative_paid_minor FROM v_insurance_paid_totals WHERE policy_id='policy'")).toBe(1400));
  ok("111 unknown premium baseline remains NULL", async () =>
    expect(await scalar("SELECT cumulative_paid_minor FROM v_insurance_paid_totals WHERE policy_id='policy2'")).toBe(null));
  setup(async () => {
    await transfer("premium_old", "ins", "bank", 100, { date: "2023-12-01" });
    await update("journal_lines", "premium_olda", { insurance_policy_id: "policy", premium_delta_minor: 100 });
    await post("premium_old");
  });
  ok("112 prebaseline premiums not double counted", async () =>
    expect(await scalar("SELECT cumulative_paid_minor FROM v_insurance_paid_totals WHERE policy_id='policy'")).toBe(1400));
  // 할부 일정 자체는 분개나 비용을 만들지 않는다.
  setup(async () => {
    await ins("credit_cards", { id: "cc", ledger_id: "L", account_id: "card", alias: "card", card_type: "CREDIT" });
    await spend("installpurchase", { amount: 1200 });
    await post("installpurchase");
    await inst("inst1", 1);
    await inst("inst2", 2);
  });
  reject("113 installment principal cannot exceed original purchase", () => update("installment_schedules", "inst2", { principal_minor: 700 }));
  reject("114 installment cannot be paid by purchase itself", () =>
    update("installment_schedules", "inst1", { status: "PAID", payment_entry_id: "installpurchase" }));
  setup(async () => {
    await transfer("instpay", "card", "bank", 600);
    await post("instpay");
  });
  ok("115 installment actual payment links to posted settlement", () =>
    update("installment_schedules", "inst1", { status: "PAID", payment_entry_id: "instpay" }));
  reject("116 paid installment immutable", () => update("installment_schedules", "inst1", { principal_minor: 1 }));
  ok("117 final foreign key check", fkClean);
  ok("118 final integrity check", integrityOk);
  // 카드대금 결제 관측은 하나의 사건이며 구매와 구별된다.
  setup(async () => {
    await source("payobs1", "BANK_EXCEL", { raw_amount_minor: -1200 });
    await source("payobs2", "CARD_EXCEL", { raw_amount_minor: 1200 });
    await transfer("settlement1", "card", "bank", 1200, { origin: "IMPORT" });
    await transfer("settlement2", "card", "bank", 1200, { origin: "IMPORT" });
    await match("settlement_match", "payobs1", "payobs2", "CARD_PAYMENT");
    await link("settlementlink1", "settlement1", "payobs1");
  });
  reject("119 payment observations cannot create separate settlement", () => link("bad", "settlement2", "payobs2"));
  setup(async () => {
    await link("settlementlink2", "settlement1", "payobs2");
    await post("settlement1");
  });
  ok("120 purchase and settlement can remain related distinct events", () => match("purchase_related_payment", "s1", "payobs1", "RELATED"));
  // 실제 확정 거래가 있는 달을 마감하고, 열린 다음 달에 역분개한다.
  setup(async () => {
    await spend("historic", { date: "2022-01-01", amount: 70 });
    await post("historic");
    await ins("period_closings", { id: "historic_close", ledger_id: "L", period_start: "2022-01-01", period_end: "2022-01-31", closed_by: "admin" });
  });
  reject("121 reversal cannot be backdated into closed period", () =>
    entry("bad", { date: "2022-01-03", entry_kind: "REVERSAL", reversed_entry_id: "historic", correction_reason: "test" }));
  setup(async () => {
    await entry("historicrev", { date: "2022-02-01", entry_kind: "REVERSAL", reversed_entry_id: "historic", correction_reason: "test" });
    await line("historicrev1", "historicrev", "card", 70);
    await line("historicrev2", "historicrev", "food", 0, 70, 2);
    await alloc("historicrevx", "historicrev2", 70);
  });
  ok("122 reversal in subsequent open period", () => post("historicrev"));
  ok("123 final FK integrity after settlement", fkClean);
  ok("124 final DB integrity after settlement", integrityOk);

});
