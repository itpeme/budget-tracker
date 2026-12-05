"""ONBLUR 가계부(가족·겟돈(누나)) → v1.0 스키마(D1) 시험 이전 변환기.

입력 (커밋 금지 폴더):
  migration_data/onblur_transactions_complete_2026-11-29.zip
  migration_data/onblur_settings_available_2026-11-29.zip
  migration_data/supplements/onblur_manual_additions_*.csv   (내보내기 이후 ONBLUR에 추가한 거래)
  migration_data/review_decisions.csv                         (B/C 행·계정에 대한 사용자 결정, 선택)
  design-file/onblur_family_account_mapping_v0_9_2.md         (가족 155개 매핑 기준)
  tools/onblur_migration/onblur_sister_account_mapping_v0_1.md (겟돈(누나) 68개 매핑 후보)
  design-file/family_bookkeeping_schema_v1_0.sql              (시험 DB 생성용)

출력 (migration_data/out/, 커밋 금지):
  onblur_seed.sql     D1/SQLite에 그대로 실행하는 시드 SQL (BEGIN/COMMIT 없음, 장부 2개)
  trial.sqlite        스키마 + 시드를 적용한 시험 DB (검증용)
  review_queue.csv    검토가 필요한 원본 행과 사유
  report.md           분석·검증 보고서

원칙 (설계서 v1.0 §7, §9, §10):
  - 원본 행은 전부 source_transactions에 보존한다.
  - 분개는 ONBLUR 잔액 의미를 그대로 옮긴다: 잔액 증가 = 차변, 감소 = 대변.
  - A등급만 POSTED. B등급은 DRAFT 분개 후보, C등급은 분개 없이 원본만 보존.
  - review_decisions.csv의 결정을 반영한다: POST(초안대로 확정), POST_AS(계정을 바꿔 확정),
    SOURCE_ONLY(원본만 유지로 종결), SET_DATES(계정 시작·종료일 조정). 결정 대상이 없으면 중단한다.
  - 과거 지출 귀속은 UNKNOWN. 0원은 연결하지 않는다.
  - ONBLUR 고정거래는 recurring_rules로 옮긴다: 종료 → ENDED, 진행 → REVIEW(전환일 확정 후 활성화).
    과거 fixed 거래에 대응하는 회차는 만들지 않는다.
  - 카드대금 결제는 ONBLUR에 기록하지 않았다(사용자 확인 2026-12-04). 카드별 누적 사용액을
    결제계좌에서 한 번에 갚은 것으로 보는 DRAFT 조정 분개 후보를 만든다.
실행: python -X utf8 tools/onblur_migration/convert.py
"""
from __future__ import annotations

import calendar
import csv
import hashlib
import json
import re
import sqlite3
import sys
import uuid
import zipfile
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIG = ROOT / "migration_data"
EXTRACT = MIG / "extracted"
OUT = MIG / "out"
TX_DIR = EXTRACT / "onblur_transactions"
SET_DIR = EXTRACT / "settings"
SUPP_DIR = MIG / "supplements"
DECISIONS = MIG / "review_decisions.csv"
SCHEMA_SQL = ROOT / "design-file" / "family_bookkeeping_schema_v1_0.sql"

SNAPSHOT = "2026-11-29"
PARSER_VERSION = "onblur-convert/0.3"
NS = uuid.UUID("6f1c3a52-6a0e-4c55-9a43-0f7d1c1e2b10")

OWNER_KEY = "owner"
OWNER_NAME = "우동훈"     # 새 앱 사용자 표시명(사용자 결정 2026-12-04)
ONBLUR_NICK = "think"     # ONBLUR 관리자 닉네임; Google/Apple 로그인 연결은 Workers 인증 구현 후

CARD_SETTLEMENT_REASON = (
    "ONBLUR에는 카드대금 결제를 기록하지 않았다(사용자 확인 2026-12-04). "
    "기준일까지 쌓인 카드 사용액을 결제계좌에서 한 번에 갚은 것으로 보는 이전 조정 후보. "
    "전환일의 실제 미결제액만큼 금액을 줄인 뒤 관리자가 확정한다.")


def uid(*parts: str) -> str:
    return str(uuid.uuid5(NS, "|".join(parts)))


USER_ID = uid("user", OWNER_KEY)


@dataclass(frozen=True)
class Book:
    name: str
    key: str
    tx_file: str
    mapping: Path
    expect_tx: int
    expect_opening: int
    expect_types: tuple[int, int, int]   # 비용, 수익, 이체

    def bid(self, *parts: str) -> str:
        """장부 소속 ID. 가족 장부는 0.1판과 같은 ID를 유지한다."""
        return uid(*parts) if self.key == "family" else uid(self.key, *parts)

    @property
    def ledger_id(self) -> str:
        return uid("ledger", self.key)


BOOKS = (
    Book("가족", "family", "onblur_transactions_family_2026-11-29.csv",
         ROOT / "design-file" / "onblur_family_account_mapping_v0_9_2.md", 9919, 73, (8279, 355, 1285)),
    Book("겟돈(누나)", "sister", "onblur_transactions_sister_2026-11-29.csv",
         ROOT / "tools" / "onblur_migration" / "onblur_sister_account_mapping_v0_1.md", 305, 4, (159, 127, 19)),
)


# ---------------------------------------------------------------- 입력
def ensure_extracted() -> None:
    if TX_DIR.exists() and SET_DIR.exists():
        return
    with zipfile.ZipFile(MIG / "onblur_transactions_complete_2026-11-29.zip") as z:
        z.extractall(EXTRACT)
    with zipfile.ZipFile(MIG / "onblur_settings_available_2026-11-29.zip") as z:
        z.extractall(SET_DIR)


def read_csv(path: Path) -> list[dict]:
    with path.open(encoding="utf-8-sig", newline="") as fh:
        return list(csv.DictReader(fh))


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def parse_mapping(path: Path) -> dict[str, dict]:
    """매핑표의 표 행을 원본 키별로 읽는다(가족 v0.9.2와 겟돈 v0.1은 같은 열 구성)."""
    out: dict[str, dict] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^\| (asset|card|category|subcategory):(\d+) \|", line)
        if not m:
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        key = cells[0]
        if m.group(1) in ("asset", "card"):
            typ, _, sub = cells[6].partition(" / ")
            note = cells[9]
            disp = re.search(r"신규 표시명: ([^.]+?)\.", note)
            out[key] = dict(code=cells[5], type=typ.strip(), subtype=sub.strip(),
                            status=cells[8], note=note,
                            display=disp.group(1).strip() if disp else None)
        else:
            out[key] = dict(code=cells[2], type=cells[3], policy=cells[4],
                            status=cells[6], note=cells[7])
    return out


@dataclass
class Settings:
    assets: list[dict]
    cards: list[dict]
    cats: list[dict]
    subs: list[dict]
    fixed: list[dict]
    closing: dict[str, int]
    op_path: Path
    openings: list[dict]
    supplements: list[tuple[Path, str, list[dict]]]
    decisions: list[dict]


def load_settings() -> Settings:
    closing = {r["moneybook"]: int(r["closing_day"]) for r in read_csv(SET_DIR / "onblur_closing_days_2026-11-29.csv")
               if r["rule_type"] == "default"}
    op_path = TX_DIR / "onblur_opening_balances_2026-11-29.csv"
    supp = [(p, sha256(p), read_csv(p)) for p in sorted(SUPP_DIR.glob("onblur_manual_additions_*.csv"))]
    return Settings(
        assets=read_csv(SET_DIR / "onblur_asset_accounts_2026-11-29.csv"),
        cards=read_csv(SET_DIR / "onblur_card_accounts_2026-11-29.csv"),
        cats=read_csv(SET_DIR / "onblur_categories_2026-11-29.csv"),
        subs=read_csv(SET_DIR / "onblur_subcategories_2026-11-29.csv"),
        fixed=read_csv(SET_DIR / "onblur_fixed_transactions_2026-11-29.csv"),
        closing=closing, op_path=op_path, openings=read_csv(op_path), supplements=supp,
        decisions=load_decisions())


DECISION_ACTIONS = {"POST", "POST_AS", "SOURCE_ONLY", "SET_DATES"}


def load_decisions() -> list[dict]:
    """사용자 결정표. 열: ledger,group,target,action,debit,credit,value,note ('#'으로 시작하는 ledger는 주석)."""
    if not DECISIONS.exists():
        return []
    rows = [r for r in read_csv(DECISIONS) if r["ledger"] and not r["ledger"].startswith("#")]
    for r in rows:
        if r["action"] not in DECISION_ACTIONS:
            raise ValueError(f"알 수 없는 결정 action: {r}")
    return rows


# ---------------------------------------------------------------- SQL 출력
def lit(v) -> str:
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, int):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


class Sql:
    def __init__(self) -> None:
        self.lines: list[str] = []

    def comment(self, text: str) -> None:
        self.lines.append(f"\n-- {text}")

    def insert(self, table: str, **kw) -> None:
        cols = ",".join(kw)
        vals = ",".join(lit(v) for v in kw.values())
        self.lines.append(f"INSERT INTO {table}({cols}) VALUES({vals});")

    def raw(self, stmt: str) -> None:
        self.lines.append(stmt)

    def text(self) -> str:
        return "\n".join(self.lines) + "\n"


NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"


# ---------------------------------------------------------------- 모델
@dataclass
class FinAccount:
    key: str          # asset:8 / card:5
    name: str         # ONBLUR 원본명
    start: str
    end: str | None   # 만기일(자산) — 카드는 없음
    opening: int
    current: int | None
    group: str
    m: dict
    card: dict | None = None
    account_id: str | None = None   # UNRESOLVED면 None
    eff_start: str | None = None    # 사용자 결정(SET_DATES)으로 조정한 유효기간. None이면 원본 값
    eff_end: str | None = None

    @property
    def resolved(self) -> bool:
        return self.m["type"] in ("ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE")

    @property
    def start_(self) -> str:
        return self.eff_start or self.start

    @property
    def end_(self) -> str | None:
        return self.eff_end or self.end

    def in_range(self, d: str) -> bool:
        """새 장부 기준 유효기간(결정 반영)."""
        return self.start_ <= d and (self.end_ is None or d <= self.end_)

    def in_orig_range(self, d: str) -> bool:
        """ONBLUR 원본 유효기간(ONBLUR 잔액 계산 규칙 재현용)."""
        return self.start <= d and (self.end is None or d <= self.end)


@dataclass
class Candidate:
    source_id: str
    record_kind: str      # TRANSACTION / OPENING
    date: str
    time: str | None
    title: str | None
    memo: str | None
    amount: int
    debit: str | None = None     # account_id
    credit: str | None = None
    tier: str = "A"
    reasons: list[str] = field(default_factory=list)
    row: dict = field(default_factory=dict)
    fin_keys: list[str] = field(default_factory=list)
    supplement: bool = False
    decision: str | None = None   # "그룹 action" (사용자 결정 반영 시)

    def flag(self, tier: str, reason: str) -> None:
        self.reasons.append(reason)
        if tier == "C" or (tier == "B" and self.tier == "A"):
            self.tier = tier
        if tier == "X":
            self.tier = "X"


@dataclass
class BookResult:
    book: Book
    candidates: list[Candidate]
    recon: list[dict]
    fins: dict[str, FinAccount]
    accounts: list[dict]
    rules: list[dict]
    settlements: list[dict]
    tx_sha: str
    n_supp: int
    posted_bal: Counter
    date_changes: list[dict] = field(default_factory=list)


# ---------------------------------------------------------------- 반복 규칙 도우미
WEEKDAYS = {"월": "MON", "화": "TUE", "수": "WED", "목": "THU", "금": "FRI", "토": "SAT", "일": "SUN"}


def parse_schedule(raw: str) -> tuple[str, dict]:
    first = raw.splitlines()[0].strip() if raw else ""
    m = re.match(r"매월 (\d+)일", first)
    if m:
        return "MONTHLY", {"unit": "MONTH", "day_of_month": int(m.group(1))}
    m = re.match(r"매주 (.)요일", first)
    if m:
        return "WEEKLY", {"unit": "WEEK", "weekday": WEEKDAYS[m.group(1)]}
    return "UNKNOWN", {"raw": raw}


def next_run(freq: str, sched: dict, start: str, after: str) -> str | None:
    """after 다음 날 이후 첫 실행일. 짧은 달은 말일로 당긴다."""
    d0 = max(date.fromisoformat(start), date.fromisoformat(after) + timedelta(days=1))
    if freq == "MONTHLY":
        y, mo = d0.year, d0.month
        while True:
            cand = date(y, mo, min(sched["day_of_month"], calendar.monthrange(y, mo)[1]))
            if cand >= d0:
                return cand.isoformat()
            y, mo = (y + 1, 1) if mo == 12 else (y, mo + 1)
    if freq == "WEEKLY":
        wd = list(WEEKDAYS.values()).index(sched["weekday"])
        return (d0 + timedelta(days=(wd - d0.weekday()) % 7)).isoformat()
    return None


def ui_choice(raw: str) -> str | None:
    """ONBLUR 선택 상자 표시값(JSON 배열). '... 선택'은 미선택."""
    vals = json.loads(raw) if raw else []
    v = vals[0].strip() if vals else ""
    return None if (not v or v.endswith(" 선택")) else v


# ---------------------------------------------------------------- 장부 변환
def convert_book(book: Book, st: Settings, sql: Sql) -> BookResult:
    bid = book.bid
    ledger_id = book.ledger_id
    owner_member_id = "bootstrap:" + ledger_id   # ledger_bootstrap_admin 트리거가 만드는 ID
    mapping = parse_mapping(book.mapping)

    tx_path = TX_DIR / book.tx_file
    tx_rows = read_csv(tx_path)
    assert all(r["moneybook"] == book.name for r in tx_rows)
    mine = lambda rows: [r for r in rows if r["moneybook"] == book.name]
    assets, cards, cats, subs, fixed = (mine(st.assets), mine(st.cards), mine(st.cats), mine(st.subs), mine(st.fixed))
    supps = [(p, sha, mine(rows)) for p, sha, rows in st.supplements]
    supps = [s for s in supps if s[2]]

    sql.comment(f"==================== 장부: {book.name} ====================")
    sql.insert("ledgers", id=ledger_id, name=book.name, kind="SHARED",
               source_closing_day=st.closing.get(book.name), created_by=USER_ID)

    # ---------------------------------------------------- 계정
    accounts: list[dict] = []

    def add_account(code: str, name: str, typ: str, subtype="GENERAL", parent=None, postable=1,
                    status="ACTIVE", opened=None, closed=None, group=None) -> str:
        aid = bid("account", code)
        accounts.append(dict(id=aid, ledger_id=ledger_id, code=code, name=name, type=typ, subtype=subtype,
                             parent_id=parent, is_postable=postable, status=status, opened_on=opened,
                             closed_on=closed, original_group=group))
        return aid

    equity_opening = add_account("EQ-001", "기초자본", "EQUITY", "OPENING_EQUITY")
    add_account("EQ-002", "마이그레이션 잔액조정", "EQUITY", "MIGRATION_ADJUSTMENT")

    fins: dict[str, FinAccount] = {}
    for r in assets:
        key = "asset:" + r["export_row_number"]
        fins[key] = FinAccount(key, r["name"], r["start_date"], r["maturity_date"] or None,
                               int(r["starting_balance"]),
                               int(r["current_balance"]) if r["current_balance"] != "" else None,
                               r["group"], mapping[key])
    for r in cards:
        key = "card:" + r["export_row_number"]
        fins[key] = FinAccount(key, r["name"], r["accumulate_start"], None,
                               int(r["accumulate_amount"] or 0), None, "카드:" + r["type"], mapping[key], card=r)

    # ---------------------------------------------------- 사용자 결정
    decisions = [d for d in st.decisions if d["ledger"] == book.name]
    date_changes: list[dict] = []
    for d in decisions:
        if d["action"] != "SET_DATES":
            continue
        assert d["target"].startswith("account:"), d
        name = d["target"].split(":", 1)[1]
        hit = [f for f in fins.values() if f.name == name]
        if len(hit) != 1:
            raise ValueError(f"SET_DATES 대상 계정이 하나가 아님: {d['target']} ({len(hit)})")
        f = hit[0]
        for part in d["value"].split(";"):
            k, _, v = part.strip().partition("=")
            date.fromisoformat(v)
            if k == "start":
                f.eff_start = v
            elif k == "end":
                f.eff_end = v
            else:
                raise ValueError(f"SET_DATES value 형식: start=YYYY-MM-DD;end=YYYY-MM-DD ({d})")
        date_changes.append(dict(group=d["group"], name=f.name, start=f.start, end=f.end,
                                 new_start=f.start_, new_end=f.end_, note=d["note"]))
    row_decisions = [d for d in decisions if d["action"] != "SET_DATES"]

    for f in fins.values():
        if not f.resolved:
            continue
        closed = f.end_ if (f.end_ and f.end_ <= SNAPSHOT and f.end_ >= f.start_) else None
        f.account_id = add_account(f.m["code"], f.m["display"] or f.name, f.m["type"], f.m["subtype"],
                                   status="CLOSED" if closed else "ACTIVE", opened=f.start_, closed=closed,
                                   group=f.group)

    by_name: dict[str, list[FinAccount]] = defaultdict(list)
    for f in fins.values():
        by_name[f.name].append(f)

    # 분류: 하위 분류가 있는 비용 대분류는 집계용, 나머지는 분개 가능
    cat_acct: dict[tuple[str, str], str] = {}   # (type, category) -> id
    sub_acct: dict[tuple[str, str], str] = {}   # (category, sub) -> id
    cat_has_sub: dict[tuple[str, str], bool] = {}
    cat_code: dict[tuple[str, str], str] = {}
    for r in cats:
        m = mapping["category:" + r["export_row_number"]]
        k = (r["transaction_type"], r["category"])
        cat_has_sub[k] = int(r["subcategory_count"] or 0) > 0
        cat_code[k] = m["code"]
        cat_acct[k] = add_account(m["code"], r["category"], "EXPENSE" if r["transaction_type"] == "expense" else "INCOME",
                                  postable=0 if cat_has_sub[k] else 1)
    for r in subs:
        m = mapping["subcategory:" + r["export_row_number"]]
        sub_acct[(r["parent_category"], r["name"])] = add_account(
            m["code"], r["name"], "EXPENSE", parent=cat_acct[("expense", r["parent_category"])])
    # 하위 분류가 있는 대분류에 직접 입력한 거래 → 그 대분류 아래 '미분류' 계정
    all_rows = tx_rows + [r for _, _, rows in supps for r in rows]
    uncat: dict[str, str] = {}
    for c in sorted({r["category"] for r in all_rows if r["transaction_type"] == "expense" and not r["subcategory"]
                     and cat_has_sub.get(("expense", r["category"]))}):
        uncat[c] = add_account(cat_code[("expense", c)] + "-U", "미분류", "EXPENSE", parent=cat_acct[("expense", c)])

    sql.comment(f"계정 {len(accounts)}개 (집계용 상위 계정 먼저)")
    for a in sorted(accounts, key=lambda a: a["parent_id"] is not None):
        sql.insert("accounts", **a)
    acct_type = {a["id"]: a["type"] for a in accounts}

    def find_fin(name: str, d: str) -> tuple[FinAccount | None, str | None]:
        cands = by_name.get(name)
        if not cands:
            return None, f"계정 미확인({name})"
        if len(cands) > 1:
            cands = [f for f in cands if f.in_range(d)]
            if len(cands) != 1:
                return None, f"중복 이름 귀속 불가({name})"
        f = cands[0]
        if not f.account_id:
            return None, f"회계 유형 미확정 계정({name})"
        return f, None

    # 금융 계정 상세 (보험은 반복 규칙 연결 때문에 규칙 뒤에 넣는다)
    sql.comment("금융 계정 상세 (은행·대출·카드)")
    bank_detail: dict[str, str] = {}
    for f in fins.values():
        if not f.account_id:
            continue
        st_ = f.m["subtype"]
        status = "CLOSED" if (f.end and f.end <= SNAPSHOT) else "ACTIVE"
        if st_ in ("BANK", "BANK_LEGACY", "SAVINGS"):
            bk = bid("bank", f.key)
            bank_detail[f.name] = bk
            sql.insert("bank_accounts", id=bk, ledger_id=ledger_id, account_id=f.account_id, alias=f.m["display"] or f.name,
                       opened_on=f.start, status=status)
        elif f.m["type"] == "LIABILITY" and st_ in ("LOAN", "PRIVATE_BORROWING"):
            sql.insert("loans", id=bid("loan", f.key), ledger_id=ledger_id, account_id=f.account_id, loan_type=st_,
                       lender_name=None, start_date=f.start,
                       maturity_date=f.end if (f.end and f.end >= f.start) else None, status=status)
    card_ids: dict[str, str] = {}
    for f in fins.values():
        if f.card is None:
            continue
        c = f.card
        ctype = {"신용": "CREDIT", "체크": "DEBIT", "하이브리드": "HYBRID"}[c["type"]]
        cid = bid("card", f.key)
        card_ids[f.key] = cid
        sql.insert("credit_cards", id=cid, ledger_id=ledger_id, account_id=f.account_id, alias=f.name, card_type=ctype,
                   payment_bank_account_id=bank_detail.get(c["settlement_bank"]) if c["settlement_bank"] else None,
                   payment_day=int(c["settlement_day"]) if c["settlement_day"] else None,
                   status="CLOSED" if c["expired"] == "true" else "ACTIVE")

    # 기준일 이후 행을 결정으로 확정하면, 같은 날짜의 반복 규칙 회차가 다시 생기지 않도록 다음 실행일을 넘긴다.
    post_keys = {d["target"] for d in row_decisions if d["action"] in ("POST", "POST_AS")}
    covered = {(r["title"], r["date"]) for r in all_rows
               if r["export_row_key"] in post_keys and r["date"] > SNAPSHOT}

    # ---------------------------------------------------- 반복 규칙 (ONBLUR 고정거래)
    sql.comment(f"반복 규칙 {len(fixed)}개 (ONBLUR 고정거래; 종료=ENDED, 진행=REVIEW)")
    rules: list[dict] = []
    premium_rules: dict[str, list[str]] = defaultdict(list)
    for r in fixed:
        key = "fixed:" + r["export_row_number"]
        typ = {"비용": "expense", "수익": "income", "이체": "transfer"}[r["transaction_type_display"]]
        start = r["list_start_date"]
        ended = r["state"] == "ended"
        end = (r["list_end_date"] or None) if ended else None
        issues: list[str] = []
        notes: list[str] = []
        if end and end < start:
            issues.append(f"종료일({end})이 시작일보다 이름")
            end = None
        amount = int(r["amount_number"] or r["ui_money_number"] or 0)
        fee = int(r["ui_fees_number"] or 0)
        out_name = ui_choice(r["ui_output_account_no_selected_text"])
        in_name = ui_choice(r["ui_input_account_no_selected_text"])
        cat_name = ui_choice(r["ui_category_no_selected_text"])
        freq, sched = parse_schedule(r["schedule_raw"])
        if freq == "UNKNOWN":
            issues.append("반복 주기 해석 불가")

        def fin_of(name: str | None, role: str) -> FinAccount | None:
            if not name:
                issues.append(f"{role} 계정 미선택")
                return None
            f, err = find_fin(name, start)
            if err:
                issues.append(err)
            return f

        def cat_of(name: str | None, kind: str) -> str | None:
            if not name:
                return None
            if ">" in name:
                a, b = name.split(">", 1)
                return sub_acct.get((a.strip(), b.strip()))
            k = (kind, name)
            return None if cat_has_sub.get(k) else cat_acct.get(k)

        src = dst = None
        if typ == "expense":
            src = fin_of(out_name, "출금")
            debit = cat_of(cat_name, "expense")
            credit = src.account_id if src else None
            if not debit:
                issues.append(f"비용 분류 미확정({cat_name or '미선택'})")
        elif typ == "income":
            dst = fin_of(out_name, "입금")
            debit = dst.account_id if dst else None
            credit = cat_of(cat_name, "income")
            if not credit:
                issues.append(f"수익 분류 미확정({cat_name or '미선택'})")
        else:
            src, dst = fin_of(out_name, "출금"), fin_of(in_name, "입금")
            debit, credit = (dst.account_id if dst else None), (src.account_id if src else None)
            if cat_name:
                notes.append(f"ONBLUR 이체에 붙은 분류 표시({cat_name})는 참고로만 보존")
        lines = [dict(line_no=1, account_id=debit, debit_minor=amount, credit_minor=0),
                 dict(line_no=2, account_id=credit, debit_minor=0, credit_minor=amount)]
        if fee:
            fee_acc = cat_of(cat_name, "expense")
            if not fee_acc:
                issues.append("수수료 비용 분류 미확정")
            lines.append(dict(line_no=3, account_id=fee_acc, debit_minor=fee, credit_minor=0, role="FEE"))
            lines[1]["credit_minor"] += fee
            notes.append("ONBLUR 이체 수수료를 별도 비용 행으로 추정")
        hour, minute = ui_choice(r["ui_fixedItem_hour_selected_text"]), ui_choice(r["ui_fixedItem_minute_selected_text"])
        tm = f"{(hour or '00시')[:-1]}:{(minute or '00분')[:-1]}"
        status = "ENDED" if ended else "REVIEW"
        nxt = None if ended else next_run(freq, sched, start, SNAPSHOT)
        while nxt and (r["name"], nxt) in covered:
            notes.append(f"{nxt} 회차는 이전 원본으로 확정됨 → 다음 실행일을 넘김")
            nxt = next_run(freq, sched, start, nxt)
        template = dict(
            version=1, source="ONBLUR_FIXED", transaction_type=typ, title=r["name"], memo=r["ui_memo_raw"] or None,
            amount_minor=amount, fee_minor=fee or None, lines=lines, schedule=sched,
            time=None if tm == "00:00" else tm, nonspend_label=ui_choice(r["ui_is_nonspend_selected_text"]),
            issues=issues, notes=notes,
            onblur=dict(key=key, state=r["state"], fixed_type=r["fixed_type_display"], list_start_date=start,
                        list_end_date=r["list_end_date"] or None, end_date_status=r["list_end_date_status"] or None,
                        schedule_raw=r["schedule_raw"], account_display_raw=r["account_display_raw"],
                        category_display_raw=r["category_display_raw"], output_account=out_name,
                        input_account=in_name, category=cat_name))
        rid = bid("recurring", key)
        sql.insert("recurring_rules", id=rid, ledger_id=ledger_id, name=r["name"],
                   template_json=json.dumps(template, ensure_ascii=False), expected_amount_minor=amount + fee,
                   frequency=freq, start_date=start, end_date=end,
                   month_end_policy="LAST_DAY_IF_SHORT" if freq == "MONTHLY" else "NOT_APPLICABLE",
                   next_run_date=nxt, activation_cutoff=None if ended else SNAPSHOT, status=status)
        if not ended and typ == "transfer" and dst and dst.m["subtype"] == "INSURANCE":
            premium_rules[dst.key].append(rid)
        rules.append(dict(id=rid, key=key, name=r["name"], type=typ, amount=amount + fee, freq=freq, sched=sched,
                          start=start, end=end, status=status, next_run=nxt, issues=issues, notes=notes))

    sql.comment("보험 상세 (진행 중인 납입 반복 규칙이 하나면 연결)")
    for f in fins.values():
        if f.account_id and f.m["subtype"] == "INSURANCE":
            linked = premium_rules.get(f.key, [])
            sql.insert("insurance_policies", id=bid("policy", f.key), ledger_id=ledger_id, account_id=f.account_id,
                       policy_name=f.name, start_date=f.start,
                       maturity_date=f.end if (f.end and f.end >= f.start) else None,
                       recurring_rule_id=linked[0] if len(linked) == 1 else None,
                       status="REVIEW" if (f.end and f.end <= SNAPSHOT) else "ACTIVE")

    # ---------------------------------------------------- 원본 적재
    tx_sha, op_sha = sha256(tx_path), sha256(st.op_path)
    batch_tx, batch_op = bid("batch", tx_sha), bid("batch", op_sha)
    batches = [(batch_tx, tx_sha, tx_path.name), (batch_op, op_sha, st.op_path.name)]
    batches += [(bid("batch", sha), sha, p.name) for p, sha, _ in supps]
    sql.comment("가져오기 배치")
    for bk, sha, name in batches:
        sql.insert("import_batches", id=bk, ledger_id=ledger_id, source_type="ONBLUR", file_sha256=sha, file_name=name,
                   source_snapshot_date=SNAPSHOT, parser_version=PARSER_VERSION, imported_by=USER_ID, state="COMPLETED")

    def resolve_fin(name: str, d: str, c: Candidate) -> FinAccount | None:
        cands = by_name.get(name)
        if not cands:
            c.flag("C", f"계정 미확인({name or '빈 값'})")
            return None
        if len(cands) > 1:
            hit = [f for f in cands if f.in_range(d)]
            if len(hit) != 1:
                c.flag("C", f"중복 이름 귀속 불가({name})")
                return None
            f = hit[0]
            c.reasons.append(f"참고: 중복 이름 날짜 귀속({name}→{f.m['display']})")
        else:
            f = cands[0]
            if not f.in_range(d):
                c.flag("B", f"계정 유효기간 밖({f.name} {f.start}~{f.end or ''})")
        c.fin_keys.append(f.key)
        if not f.resolved:
            c.flag("C", f"회계 유형 미확정 계정({f.name})")
            return None
        if f.m["status"] == "REVIEW":
            c.flag("B", f"검토 대상 계정({f.name})")
        return f

    candidates: list[Candidate] = []
    sources_sql: list[tuple[str, dict]] = []
    tx_sources = [(tx_rows, batch_tx, tx_sha, False)] + [(rows, bid("batch", sha), sha, True) for _, sha, rows in supps]

    for rows, batch, sha, is_supp in tx_sources:
        for i, r in enumerate(rows, start=1):
            sid = bid("source", book.key, r["export_row_key"])
            amt = int(r["amount"])
            typ = r["transaction_type"]
            c = Candidate(sid, "TRANSACTION", r["date"], r["time"] or None, r["title"] or None, r["memo"] or None, amt,
                          row=r, supplement=is_supp)
            payment_mode = None
            if typ == "expense":
                fin = resolve_fin(r["account"], r["date"], c)
                if r["account"] in by_name and by_name[r["account"]][0].key.startswith("card:"):
                    payment_mode = "UNKNOWN" if not by_name[r["account"]][0].resolved else "CREDIT"
                exp = None
                cat = r["category"]
                if r["subcategory"]:
                    exp = sub_acct.get((cat, r["subcategory"]))
                    if r["subcategory"] == "주식투자":
                        c.flag("C", "특수 분류(기타>주식투자): 자산 취득 여부 확인")
                elif cat == "신용카드":
                    c.flag("C", "특수 분류(신용카드): 연회비/카드대금 구분")
                elif not cat:
                    c.flag("C", "비용 분류 미확인")
                elif cat in uncat:
                    exp = uncat[cat]
                    c.flag("B", f"대분류만 입력({cat}) → 미분류 하위 계정")
                else:
                    exp = cat_acct.get(("expense", cat))
                # 한쪽만 정해져도 남겨 둔다(POST_AS 결정이 나머지 쪽을 채운다). 확정·초안은 양쪽이 다 있어야 한다.
                c.debit, c.credit = exp, (fin.account_id if fin else None)
            elif typ == "income":
                fin = resolve_fin(r["account"], r["date"], c)
                inc = cat_acct.get(("income", r["category"]))
                if r["category"] == "주식차익":
                    c.flag("C", "특수 분류(주식차익): 원가·실현손익 확인")
                if fin and fin.m["type"] == "LIABILITY":
                    c.flag("B", "부채 계정으로 들어온 수익")
                c.debit, c.credit = (fin.account_id if fin else None), inc
            elif typ == "transfer":
                src = resolve_fin(r["from"], r["date"], c)
                dst = resolve_fin(r["to"], r["date"], c)
                if any(k.startswith("card:") for k in c.fin_keys):
                    payment_mode = "UNKNOWN" if any(not fins[k].resolved for k in c.fin_keys) else "CREDIT"
                if src and dst and src.key == dst.key:
                    c.flag("B", f"같은 계정 간 이체({src.name}): 잔액 변화 없음, 입력 의도 확인")
                c.debit, c.credit = (dst.account_id if dst else None), (src.account_id if src else None)
            else:
                raise ValueError(typ)

            if amt == 0:
                c.flag("X", "0원 거래: 원본만 보존")
            elif amt < 0:
                c.flag("B", "음수 금액: 환불·정정 여부 확인")
                c.debit, c.credit = c.credit, c.debit
            if is_supp:
                c.reasons.append("참고: 내보내기 이후 추가분(supplements, 화면 입력 옮김)")
            elif r["date"] > SNAPSHOT:
                c.flag("B", "기준일 이후(미래) 거래: 보류")
            if r["time"] == "":
                c.reasons.append("참고: 시각 미확인")
            candidates.append(c)

            stid = f"{r['source_type_code']}:{r['source_transaction_id']}" if r["source_transaction_id"] else None
            sources_sql.append((sid, dict(
                id=sid, ledger_id=ledger_id, import_batch_id=batch, source_type="ONBLUR", record_kind="TRANSACTION",
                source_book_key=book.key, source_type_code=typ, source_record_id=stid, export_row_key=r["export_row_key"],
                source_file_sha256=sha, source_row_number=i, raw_payload_json=json.dumps(r, ensure_ascii=False),
                raw_amount_minor=amt, currency=r["currency"], transaction_date=r["date"], transaction_time=r["time"] or None,
                direction={"expense": "OUT", "income": "IN", "transfer": "TRANSFER"}[typ], merchant=r["merchant"] or None,
                source_account_key=c.fin_keys[0] if c.fin_keys else None, payment_mode=payment_mode, submitted_by=USER_ID)))

    for i, r in enumerate(st.openings, start=1):
        if r["moneybook"] != book.name:
            continue
        sid = bid("source", book.key, "opening", r["export_row_key"])
        amt = int(r["amount"])
        c = Candidate(sid, "OPENING", r["date"], None, r["title"] or None, None, amt, row=r)
        fin = resolve_fin(r["opening_account_display"], r["date"], c)
        if fin:
            assert fin.start == r["date"] and fin.opening == amt, (fin.key, r["date"], amt)
            if amt > 0:
                c.debit, c.credit = fin.account_id, equity_opening
            elif amt < 0:
                c.debit, c.credit = equity_opening, fin.account_id
                if fin.m["type"] == "ASSET":
                    c.flag("B", "자산 계정의 음수 시작잔액")
        if amt == 0:
            c.flag("X", "0원 시작잔액: 기록만 보존")
        candidates.append(c)
        stid = f"{r['source_type_code']}:{r['source_transaction_id']}" if r["source_transaction_id"] else None
        sources_sql.append((sid, dict(
            id=sid, ledger_id=ledger_id, import_batch_id=batch_op, source_type="ONBLUR", record_kind="OPENING",
            source_book_key=book.key, source_type_code="opening", source_record_id=stid, export_row_key=r["export_row_key"],
            source_file_sha256=op_sha, source_row_number=i, raw_payload_json=json.dumps(r, ensure_ascii=False),
            raw_amount_minor=amt, currency=r["currency"], transaction_date=r["date"], transaction_time=None,
            direction=None, merchant=None, source_account_key=c.fin_keys[0] if c.fin_keys else None,
            payment_mode="UNKNOWN" if c.fin_keys and not fins[c.fin_keys[0]].resolved else None,
            submitted_by=USER_ID)))

    # 분개 대상이 없는데 C/X가 아닌 경우는 없어야 한다
    for c in candidates:
        if c.tier in ("A", "B") and not (c.debit and c.credit):
            c.flag("C", "분개 계정 결정 불가")

    # 행 단위 사용자 결정
    by_key: dict[str, list[Candidate]] = defaultdict(list)
    for c in candidates:
        by_key[c.row["export_row_key"]].append(c)

    def ref_account(ref: str, d_: str) -> str:
        kind, _, name = ref.partition(":")
        if kind == "fin":
            f, err = find_fin(name, d_)
            if err:
                raise ValueError(f"결정 계정 참조 실패: {ref} ({err})")
            return f.account_id
        if kind == "exp":
            cat, _, sub = name.partition(">")
            aid = uncat.get(cat) if sub == "미분류" else (sub_acct.get((cat, sub)) if sub else
                                                       (None if cat_has_sub.get(("expense", cat)) else cat_acct.get(("expense", cat))))
        elif kind == "inc":
            aid = cat_acct.get(("income", name))
        else:
            aid = None
        if not aid:
            raise ValueError(f"결정 계정 참조 실패: {ref}")
        return aid

    for d in row_decisions:
        hit = by_key.get(d["target"], [])
        if len(hit) != 1:
            raise ValueError(f"결정 대상 행이 하나가 아님: {book.name} {d['target']} ({len(hit)})")
        c = hit[0]
        if c.tier == "X":
            raise ValueError(f"0원 행에는 결정을 적용할 수 없음: {d['target']}")
        c.decision = f"{d['group']} {d['action']}"
        if d["action"] == "SOURCE_ONLY":
            c.tier = "C"
            c.debit = c.credit = None
            c.reasons.append(f"결정({d['group']}): 원본만 유지" + (f" — {d['note']}" if d["note"] else ""))
            continue
        if d["action"] == "POST_AS":
            if d["debit"]:
                c.debit = ref_account(d["debit"], c.date)
            if d["credit"]:
                c.credit = ref_account(d["credit"], c.date)
        if not (c.debit and c.credit) or c.debit == c.credit:
            raise ValueError(f"결정 후에도 분개 계정이 불완전함: {d['target']} {c.debit} {c.credit}")
        c.tier = "A"
        c.reasons.append(f"결정({d['group']}): {'초안대로 확정' if d['action'] == 'POST' else '계정 지정 후 확정'}"
                         + (f" — {d['note']}" if d["note"] else ""))

    review_status = {"A": "LINKED", "B": "REVIEW", "C": "REVIEW", "X": "IGNORED"}
    sql.comment(f"원본 {len(sources_sql)}행 (거래 + 기초 항목 + 추가분)")
    tier_of = {c.source_id: c.tier for c in candidates}
    closed_src = {c.source_id for c in candidates if c.decision and c.tier == "C"}
    for sid, row in sources_sql:
        row["review_status"] = "IGNORED" if sid in closed_src else review_status[tier_of[sid]]
        sql.insert("source_transactions", **row)

    # ---------------------------------------------------- 분개 (A=POSTED, B=DRAFT)
    sql.comment("분개 후보 (DRAFT로 생성 → 라인·배분·원본 연결 → A등급만 확정)")
    post_ids: list[str] = []

    def emit_lines(eid: str, debit: str, credit: str, amount: int) -> None:
        for n, (acc, d, cr) in enumerate(((debit, amount, 0), (credit, 0, amount)), start=1):
            lid = bid("line", eid, str(n))
            sql.insert("journal_lines", id=lid, ledger_id=ledger_id, entry_id=eid, account_id=acc, line_no=n,
                       debit_minor=d, credit_minor=cr)
            if acct_type[acc] == "EXPENSE":
                sql.insert("expense_allocations", id=bid("alloc", lid), ledger_id=ledger_id, journal_line_id=lid,
                           attribution_type="UNKNOWN", amount_minor=amount)

    for c in candidates:
        if c.tier not in ("A", "B"):
            continue
        eid = bid("entry", c.source_id)
        sql.insert("journal_entries", id=eid, ledger_id=ledger_id, transaction_date=c.date, transaction_time=c.time,
                   title=c.title, memo=c.memo, entry_kind="OPENING" if c.record_kind == "OPENING" else "NORMAL",
                   origin="IMPORT", status="DRAFT", created_by=USER_ID)
        emit_lines(eid, c.debit, c.credit, abs(c.amount))
        sql.insert("journal_source_links", id=bid("link", eid), ledger_id=ledger_id, journal_entry_id=eid,
                   source_transaction_id=c.source_id)
        if c.tier == "A":
            post_ids.append(eid)
    sql.comment(f"A등급 {len(post_ids)}건 확정")
    for eid in post_ids:
        sql.raw(f"UPDATE journal_entries SET status='POSTED',posted_by={lit(USER_ID)},posted_at={NOW} WHERE id={lit(eid)};")

    # ---------------------------------------------------- 잔액 (ONBLUR 부호: 차변-대변)
    posted_bal: Counter = Counter()
    all_bal: Counter = Counter()      # 0원 제외 모든 행을 ONBLUR 방식으로 합산(검토 대상 포함)
    onblur_bal: Counter = Counter()   # ONBLUR 규칙 추정: 미래·유효기간 밖 제외
    fin_of_acct = {f.account_id: f.key for f in fins.values() if f.account_id}
    for c in candidates:
        if c.tier == "A":   # 확정 잔액은 실제 분개 계정 기준(POST_AS로 바뀐 계정 반영)
            amt = abs(c.amount)
            if c.debit in fin_of_acct:
                posted_bal[fin_of_acct[c.debit]] += amt
            if c.credit in fin_of_acct:
                posted_bal[fin_of_acct[c.credit]] -= amt
        for k in c.fin_keys:
            v = _signed(c, k)
            all_bal[k] += v
            if c.record_kind == "OPENING" or (c.date <= SNAPSHOT and fins[k].in_orig_range(c.date)):
                onblur_bal[k] += v

    # ---------------------------------------------------- 카드대금 일괄 결제 후보 (DRAFT 조정)
    settlements: list[dict] = []
    for f in fins.values():
        if f.card is None or not f.account_id or f.m["subtype"] != "CARD_PAYABLE":
            continue
        owed = -posted_bal[f.key]
        if owed <= 0:
            continue
        note = None
        bank, _ = find_fin(f.card["settlement_bank"], SNAPSHOT) if f.card["settlement_bank"] else (None, None)
        if not bank:
            bank, _ = find_fin("급여", SNAPSHOT)
            note = "ONBLUR 결제계좌 미선택 → 급여 계좌로 가정"
        draft_owed = -sum(_signed(c, f.key) for c in candidates if c.tier == "B")
        settlements.append(dict(card=f, bank=bank, amount=owed, note=note, draft_excluded=draft_owed))
    if settlements:
        sql.comment(f"카드대금 일괄 결제 후보 {len(settlements)}건 (MIGRATION_ADJUSTMENT, DRAFT — 실제 미결제액 확인 후 확정)")
    for s in settlements:
        f = s["card"]
        eid = bid("card_settlement", f.key)
        memo = f"기준일까지 확정(A) 카드 사용액 합계. 결제계좌: {s['bank'].name}." + (f" {s['note']}." if s["note"] else "")
        if s["draft_excluded"]:
            memo += f" 검토 중(DRAFT) 사용액 {s['draft_excluded']:,}원은 빠져 있음."
        sql.insert("journal_entries", id=eid, ledger_id=ledger_id, transaction_date=SNAPSHOT,
                   title=f"카드대금 일괄 결제 후보({f.name})", memo=memo, entry_kind="MIGRATION_ADJUSTMENT",
                   origin="SYSTEM", status="DRAFT", created_by=USER_ID, correction_reason=CARD_SETTLEMENT_REASON)
        emit_lines(eid, f.account_id, s["bank"].account_id, s["amount"])

    # ---------------------------------------------------- 매핑 기록
    sql.comment("이전 매핑 (원본 계정·분류 + 반복 규칙 + 구성원 + 원본 행별 판정)")
    status_map = {"CONFIRMED": "CONFIRMED", "PROPOSED": "PROPOSED", "REVIEW": "REVIEW", "POLICY_CONFIRMED": "REVIEW"}
    code_to_id = {a["code"]: a["id"] for a in accounts}

    def mapping_row(kind: str, key: str, target: str | None, status: str, evidence: dict) -> str:
        if status == "CONFIRMED" and target is None:
            status = "REVIEW"
        mid = bid("mapping", kind, key)
        row = dict(id=mid, ledger_id=ledger_id, source_system="ONBLUR", source_book_key=book.key,
                   entity_kind=kind, source_key=key, source_snapshot_key=SNAPSHOT, target_id=target,
                   mapping_status=status, evidence_json=json.dumps(evidence, ensure_ascii=False))
        if status == "CONFIRMED":
            row["reviewed_by"] = USER_ID
        cols = list(row) + (["reviewed_at"] if status == "CONFIRMED" else [])
        vals = [lit(v) for v in row.values()] + ([NOW] if status == "CONFIRMED" else [])
        sql.raw(f"INSERT INTO migration_mappings({','.join(cols)}) VALUES({','.join(vals)});")
        return mid

    doc = book.mapping.stem
    for key, m in mapping.items():
        kind = {"asset": "ACCOUNT", "card": "CARD", "category": "CATEGORY", "subcategory": "SUBCATEGORY"}[key.split(":")[0]]
        target = card_ids.get(key) if kind == "CARD" else code_to_id.get(m["code"])
        mapping_row(kind, key, target, status_map[m["status"]],
                    {"mapping_doc": doc, "code": m["code"], "doc_status": m["status"], "note": m["note"]})
    for rl in rules:
        mid = mapping_row("RECURRING", rl["key"], rl["id"], "REVIEW" if rl["issues"] else "PROPOSED",
                          {"onblur_state": "ended" if rl["status"] == "ENDED" else "active",
                           "issues": rl["issues"], "notes": rl["notes"]})
        sql.raw(f"UPDATE recurring_rules SET source_mapping_id={lit(mid)} WHERE id={lit(rl['id'])};")
    mapping_row("MEMBER", ONBLUR_NICK, owner_member_id, "PROPOSED",
                {"onblur_role": "관리자", "new_display_name": OWNER_NAME, "note": "Google/Apple 로그인 연결 전 임시 사용자"})
    mstat = {"A": "PROPOSED", "B": "REVIEW", "C": "REVIEW", "X": "EXCLUDED"}
    for c in candidates:
        kind = "OPENING" if c.record_kind == "OPENING" else "TRANSACTION"
        closed = bool(c.decision) and c.tier == "C"
        mapping_row(kind, c.row["export_row_key"], c.source_id, "EXCLUDED" if closed else mstat[c.tier],
                    {"tier": c.tier, "reasons": c.reasons, "onblur_accounts": c.fin_keys, "decision": c.decision})

    # ---------------------------------------------------- 잔액 대사 1단계 (원본 재현)
    sql.comment("잔액 대사 1단계: ONBLUR 제공 잔액 vs 확정 분개 잔액 (부호: ONBLUR 방식, 차변-대변)")
    recon = []
    for f in fins.values():
        if f.current is None:
            continue
        rec = dict(key=f.key, name=f.m["display"] or f.name, onblur=f.current, posted=posted_bal[f.key],
                   all_rows=all_bal[f.key], onblur_rule=onblur_bal[f.key])
        recon.append(rec)
        if f.account_id:
            sql.insert("account_reconciliations", id=bid("recon", f.key, SNAPSHOT), ledger_id=ledger_id,
                       account_id=f.account_id, as_of_date=SNAPSHOT, source_balance_minor=f.current,
                       computed_balance_minor=posted_bal[f.key], balance_basis="ONBLUR_SIGNED_BALANCE_POSTED_ONLY",
                       state="MATCHED" if f.current == posted_bal[f.key] else "REVIEW",
                       evidence_ref="onblur_asset_accounts_2026-11-29.csv")

    sql.comment("감사 로그")
    tiers = Counter(c.tier for c in candidates)
    sql.insert("audit_logs", id=bid("audit", "migration", SNAPSHOT), ledger_id=ledger_id, actor_user_id=USER_ID,
               action="MIGRATION_IMPORT", entity_type="ledger", entity_id=ledger_id,
               after_json=json.dumps({"parser": PARSER_VERSION, "tiers": tiers, "sources": len(sources_sql),
                                      "recurring_rules": len(rules), "card_settlement_drafts": len(settlements)},
                                     ensure_ascii=False),
               reason=f"ONBLUR {book.name} 가계부 시험 이전")

    return BookResult(book, candidates, recon, fins, accounts, rules, settlements, tx_sha,
                      sum(len(rows) for _, _, rows in supps), posted_bal, date_changes)


def _signed(c: Candidate, key: str) -> int:
    """원본 행이 ONBLUR 계정 잔액을 바꾸는 양(자산 +, 부채 −)."""
    if key not in c.fin_keys or c.amount == 0:
        return 0
    if c.record_kind == "OPENING":
        return c.amount
    typ = c.row["transaction_type"]
    if typ == "transfer":
        if len(c.fin_keys) != 2:
            return 0
        return (-c.amount if c.fin_keys[0] == key else 0) + (c.amount if c.fin_keys[1] == key else 0)
    return c.amount if typ == "income" else -c.amount


def main() -> int:
    ensure_extracted()
    OUT.mkdir(parents=True, exist_ok=True)
    st = load_settings()

    sql = Sql()
    sql.raw("-- ONBLUR 가계부 시험 이전 시드: 가족 + 겟돈(누나) (자동 생성; 원본 금융 데이터 포함 — 커밋 금지)")
    sql.raw(f"-- parser={PARSER_VERSION} snapshot={SNAPSHOT}")
    sql.raw("-- 빈 v1.0 스키마 DB에 실행. D1: wrangler d1 execute <db> --file=... (BEGIN/COMMIT 없음)")
    sql.raw("PRAGMA foreign_keys=ON;")
    sql.comment("사용자 (장부 생성 시 bootstrap 관리자 자동 등록)")
    sql.insert("users", id=USER_ID, display_name=OWNER_NAME)

    results = [convert_book(b, st, sql) for b in BOOKS]

    old = OUT / "onblur_family_seed.sql"   # 0.1판 출력(가족만). 새 시드로 대체.
    if old.exists():
        old.unlink()
    seed_path = OUT / "onblur_seed.sql"
    seed_path.write_text(sql.text(), encoding="utf-8")

    # ---------------------------------------------------- 시험 DB 적용
    trial = OUT / "trial.sqlite"
    if trial.exists():
        trial.unlink()
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    db.executescript(SCHEMA_SQL.read_text(encoding="utf-8"))
    # 시드 파일에는 BEGIN/COMMIT이 없다(D1 규칙). 로컬 시험에서만 한 트랜잭션으로 묶어 속도를 낸다.
    db.executescript("BEGIN;\n" + seed_path.read_text(encoding="utf-8") + "\nCOMMIT;")
    checks = {res.book.key: verify(db, res) for res in results}
    checks["_all"] = verify_global(db)
    with sqlite3.connect(trial) as disk:
        db.backup(disk)
    disk.close()
    db.close()

    write_review_queue(results)
    write_report(results, checks, seed_path, st)
    summary = {res.book.name: {"tiers": Counter(c.tier for c in res.candidates), "rules": len(res.rules),
                               "card_settlements": len(res.settlements)} for res in results}
    failed = {k: {n: v for n, v in cs.items() if v["hard"] and not v["ok"]} for k, cs in checks.items()}
    print(json.dumps({"summary": summary, "failed": failed}, ensure_ascii=False, indent=1))
    return 0 if not any(failed.values()) else 1


# ---------------------------------------------------------------- 검증
def verify(db, res: BookResult) -> dict:
    b, L = res.book, res.book.ledger_id
    s = lambda q, *p: db.execute(q, (L,) + p).fetchone()[0]   # 첫 번째 ? 는 항상 ledger_id
    want = Counter(c.tier for c in res.candidates)
    checks = {}

    def chk(name, actual, expected, hard=True):
        checks[name] = dict(actual=actual, expected=expected, ok=actual == expected, hard=hard)

    chk("원본 행 수(내보내기 거래)", s("SELECT count(*) FROM source_transactions WHERE ledger_id=? AND source_file_sha256=?", res.tx_sha),
        b.expect_tx)
    chk("원본 행 수(내보내기 이후 추가분)", s("SELECT count(*) FROM source_transactions WHERE ledger_id=? AND record_kind='TRANSACTION' "
                                     "AND source_file_sha256<>?", res.tx_sha), res.n_supp)
    chk("원본 행 수(기초 항목)", s("SELECT count(*) FROM source_transactions WHERE ledger_id=? AND record_kind='OPENING'"), b.expect_opening)
    chk("유형별 원본(비용/수익/이체)",
        [s("SELECT count(*) FROM source_transactions WHERE ledger_id=? AND source_file_sha256=? AND source_type_code=?", res.tx_sha, t)
         for t in ("expense", "income", "transfer")], list(b.expect_types))
    chk("다른 가계부 혼입", s("SELECT count(*) FROM source_transactions WHERE ledger_id=? AND json_extract(raw_payload_json,'$.moneybook')<>?",
                       b.name), 0)
    chk("확정 분개 수", s("SELECT count(*) FROM journal_entries WHERE ledger_id=? AND status='POSTED'"), want["A"])
    chk("검토용 DRAFT 분개 수(원본 연결)", s("SELECT count(*) FROM journal_entries WHERE ledger_id=? AND status='DRAFT' AND origin='IMPORT'"),
        want["B"])
    chk("카드대금 일괄 결제 후보(DRAFT)", s("SELECT count(*) FROM journal_entries WHERE ledger_id=? AND status='DRAFT' AND origin='SYSTEM' "
                                     "AND entry_kind='MIGRATION_ADJUSTMENT'"), len(res.settlements))
    chk("분개 없는 원본(C+0원)", s("SELECT count(*) FROM source_transactions x WHERE x.ledger_id=? AND NOT EXISTS("
                             "SELECT 1 FROM journal_source_links k WHERE k.source_transaction_id=x.id)"), want["C"] + want["X"])
    chk("확정 분개 차대 합계", s("SELECT coalesce(sum(l.debit_minor-l.credit_minor),0) FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id "
                          "WHERE l.ledger_id=? AND e.status='POSTED'"), 0)
    chk("불균형 분개", s("SELECT count(*) FROM (SELECT entry_id FROM journal_lines WHERE ledger_id=? GROUP BY entry_id "
                    "HAVING sum(debit_minor)<>sum(credit_minor))"), 0)
    chk("비용 배분 불일치", s("""SELECT count(*) FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE l.ledger_id=? AND a.type='EXPENSE'
        AND l.debit_minor+l.credit_minor<>(SELECT coalesce(sum(amount_minor),0) FROM expense_allocations x WHERE x.journal_line_id=l.id)"""), 0)
    fut_ok = sum(1 for c in res.candidates if c.tier == "A" and c.date > SNAPSHOT and (c.supplement or c.decision))
    chk("기준일 이후 확정(추가분·사용자 결정분만)",
        s("SELECT count(*) FROM journal_entries WHERE ledger_id=? AND status='POSTED' AND transaction_date>?", SNAPSHOT), fut_ok)
    mism = 0
    for f in res.fins.values():
        if not f.account_id:
            continue
        db_bal = s("""SELECT coalesce(sum(l.debit_minor-l.credit_minor),0) FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id
                      WHERE l.ledger_id=? AND e.status='POSTED' AND l.account_id=?""", f.account_id)
        mism += db_bal != res.posted_bal[f.key]
    chk("계정별 확정 잔액 재계산 일치", mism, 0)
    ended = sum(r["status"] == "ENDED" for r in res.rules)
    chk("반복 규칙 수(전체/종료/검토)",
        [s("SELECT count(*) FROM recurring_rules WHERE ledger_id=?"),
         s("SELECT count(*) FROM recurring_rules WHERE ledger_id=? AND status='ENDED'"),
         s("SELECT count(*) FROM recurring_rules WHERE ledger_id=? AND status='REVIEW'")],
        [len(res.rules), ended, len(res.rules) - ended])
    chk("자동 실행 상태(ACTIVE) 반복 규칙", s("SELECT count(*) FROM recurring_rules WHERE ledger_id=? AND status='ACTIVE'"), 0)
    chk("반복 회차 생성", s("SELECT count(*) FROM recurring_occurrences WHERE ledger_id=?"), 0)
    chk("반복 규칙 원본 매핑 연결 누락", s("SELECT count(*) FROM recurring_rules WHERE ledger_id=? AND source_mapping_id IS NULL"), 0)
    # 참고 항목: ONBLUR 내부 계산 규칙은 추정이므로 실패로 보지 않는다.
    chk("ONBLUR 제공 잔액 재현(ONBLUR 규칙 추정)", sum(r["onblur"] == r["onblur_rule"] for r in res.recon), len(res.recon), hard=False)
    return checks


def verify_global(db) -> dict:
    s = lambda q: db.execute(q).fetchone()[0]
    checks = {}

    def chk(name, actual, expected):
        checks[name] = dict(actual=actual, expected=expected, ok=actual == expected, hard=True)

    chk("장부 수", s("SELECT count(*) FROM ledgers"), len(BOOKS))
    chk("장부 간 분개 행 혼용", s("SELECT count(*) FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE a.ledger_id<>l.ledger_id"), 0)
    chk("사용자", s("SELECT group_concat(display_name) FROM users"), OWNER_NAME)
    return checks


# ---------------------------------------------------------------- 보고서
TIER_LABEL = {"A": "A 자동 확정", "B": "B 분개 후보(DRAFT)·검토", "C": "C 원본만 보존·검토", "X": "0원(원본만)"}


def write_review_queue(results: list[BookResult]) -> None:
    path = OUT / "review_queue.csv"
    with path.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["ledger", "tier", "reasons", "export_row_key", "record_kind", "date", "time", "type", "amount", "title",
                    "account", "from", "to", "category", "subcategory", "memo"])
        for res in results:
            for c in sorted(res.candidates, key=lambda c: (c.tier, c.date)):
                if c.tier == "A" or c.decision:   # 확정됐거나 결정으로 종결된 행은 검토함에서 뺀다
                    continue
                r = c.row
                w.writerow([res.book.name, c.tier, " / ".join(c.reasons), r["export_row_key"], c.record_kind, c.date,
                            c.time or "", r.get("transaction_type") or "opening", c.amount, r.get("title", ""),
                            r.get("account") or r.get("opening_account_display", ""), r.get("from", ""), r.get("to", ""),
                            r.get("category", ""), r.get("subcategory", ""), r.get("memo", "")])


def fmt(n: int) -> str:
    return f"{n:,}"


def sched_text(rl: dict) -> str:
    if rl["freq"] == "MONTHLY":
        return f"매월 {rl['sched']['day_of_month']}일"
    if rl["freq"] == "WEEKLY":
        ko = {v: k for k, v in WEEKDAYS.items()}[rl["sched"]["weekday"]]
        return f"매주 {ko}요일"
    return "해석 불가"


def write_report(results: list[BookResult], checks: dict, seed_path: Path, st: Settings) -> None:
    L = []
    L.append("# ONBLUR 시험 이전 보고서 (가족 + 겟돈(누나))\n")
    L.append(f"- 생성기: `{PARSER_VERSION}` / 원본 기준일 {SNAPSHOT}")
    L.append(f"- 시드 SQL: `{seed_path.relative_to(ROOT).as_posix()}` ({seed_path.stat().st_size/1e6:.1f} MB, 장부 {len(results)}개)")
    L.append("- 시험 DB: `migration_data/out/trial.sqlite` (로컬 SQLite 검증; D1 실행은 아직)")
    L.append(f"- 사용자: `{OWNER_NAME}` (ONBLUR 닉네임 `{ONBLUR_NICK}`; Google/Apple 로그인 연결 전 임시)")
    supp_names = ", ".join(p.name for p, _, _ in st.supplements) or "없음"
    L.append(f"- 내보내기 이후 추가분: {supp_names}\n")

    L.append("## 0. 요약\n")
    L.append("| 장부 | 원본 행 | A 확정 | B DRAFT | C 원본만 | 0원 | 반복 규칙(종료/검토) | 카드대금 결제 후보 |\n|---|---:|---:|---:|---:|---:|---|---:|")
    for res in results:
        t = Counter(c.tier for c in res.candidates)
        ended = sum(r["status"] == "ENDED" for r in res.rules)
        L.append(f"| {res.book.name} | {fmt(len(res.candidates))} | {fmt(t['A'])} | {fmt(t['B'])} | {fmt(t['C'])} | {fmt(t['X'])} | "
                 f"{len(res.rules)} ({ended}/{len(res.rules)-ended}) | {len(res.settlements)} |")
    L.append("\n공통 검증: " + ", ".join(f"{k} {'OK' if v['ok'] else '불일치(' + str(v['actual']) + ')'}"
                                    for k, v in checks["_all"].items()) + "\n")

    for n, res in enumerate(results, start=1):
        b = res.book
        tiers = Counter(c.tier for c in res.candidates)
        reason_counts: dict[str, Counter] = defaultdict(Counter)
        for c in res.candidates:
            for rs in c.reasons:
                label = rs.split("(")[0].strip()
                reason_counts[c.tier][label if label.startswith("참고") else label.split(":")[0]] += 1
        L.append(f"## {n}. {b.name} 장부\n")
        L.append(f"매핑 기준: `{b.mapping.relative_to(ROOT).as_posix()}`\n")
        L.append(f"### {n}.1 판정 결과\n")
        L.append("| 등급 | 건수 | 처리 |\n|---|---:|---|")
        for t in ("A", "B", "C", "X"):
            L.append(f"| {TIER_LABEL[t]} | {fmt(tiers[t])} | " +
                     {"A": "POSTED 분개 + 원본 연결", "B": "DRAFT 분개 + 원본 연결, 검토 후 확정", "C": "분개 없음, 검토함",
                      "X": "연결 금지(스키마 규칙), 원본만"}[t] + " |")
        extra = f" + 추가분 {res.n_supp}" if res.n_supp else ""
        L.append(f"| 합계 | {fmt(len(res.candidates))} | 거래 {fmt(b.expect_tx)} + 기초 항목 {b.expect_opening}{extra} |\n")
        L.append("사유별 건수 (한 행에 사유가 여러 개일 수 있음)\n")
        L.append("| 등급 | 사유 | 건수 |\n|---|---|---:|")
        for t in ("B", "C", "X", "A"):
            for k, v in reason_counts[t].most_common():
                L.append(f"| {t} | {k} | {fmt(v)} |")
        decided = [c for c in res.candidates if c.decision]
        if decided or res.date_changes:
            L.append(f"\n사용자 결정 반영 (`migration_data/review_decisions.csv`): "
                     f"행 {len(decided)}건, 계정 기간 조정 {len(res.date_changes)}건\n")
            if res.date_changes:
                L.append("| 그룹 | 계정 | 원본 기간 | 새 장부 기간 | 메모 |\n|---|---|---|---|---|")
                for dc in res.date_changes:
                    L.append(f"| {dc['group']} | {dc['name']} | {dc['start']}~{dc['end'] or ''} | "
                             f"{dc['new_start']}~{dc['new_end'] or ''} | {dc['note']} |")
                L.append("")
            if decided:
                grp: dict[tuple[str, str], list[Candidate]] = defaultdict(list)
                for c in decided:
                    g, act = c.decision.split(" ", 1)
                    grp[(g, act)].append(c)
                L.append("| 그룹 | 결정 | 결과 등급 | 건수 | 금액 합계 |\n|---|---|---|---:|---:|")
                for (g, act), cs in sorted(grp.items()):
                    L.append(f"| {g} | {act} | {'/'.join(sorted({c.tier for c in cs}))} | {len(cs)} | "
                             f"{fmt(sum(c.amount for c in cs))} |")
        L.append(f"\n### {n}.2 검증\n")
        L.append("| 항목 | 결과 | 기대 | 판정 |\n|---|---|---|---|")
        for k, v in checks[b.key].items():
            L.append(f"| {k} | {v['actual']} | {v['expected']} | {'OK' if v['ok'] else ('불일치' if v['hard'] else '참고: 차이 있음')} |")
        L.append(f"\n### {n}.3 ONBLUR 제공 잔액 {len(res.recon)}개 대사\n")
        L.append("부호는 ONBLUR 방식(자산 +, 부채 −). `ONBLUR 규칙 재현`은 기준일 이후 거래와 계정 시작일 이전 거래를 "
                 "빼는 ONBLUR 계산 방식을 추정해 원본 전체로 다시 계산한 값. `확정 분개`는 A등급만 반영한 시험 장부 잔액.\n")
        L.append("| 계정 | ONBLUR 잔액 | ONBLUR 규칙 재현 | 차이 | 원본 전체 합산 | 확정 분개(A) | 확정 분개 차이 |\n|---|---:|---:|---:|---:|---:|---:|")
        for r in res.recon:
            L.append(f"| {r['name']} | {fmt(r['onblur'])} | {fmt(r['onblur_rule'])} | {fmt(r['onblur']-r['onblur_rule'])} | "
                     f"{fmt(r['all_rows'])} | {fmt(r['posted'])} | {fmt(r['onblur']-r['posted'])} |")
        tc = Counter(a["type"] for a in res.accounts)
        L.append(f"\n### {n}.4 계정 구성\n")
        L.append(", ".join(f"{k} {v}" for k, v in sorted(tc.items())) +
                 f" (총 {len(res.accounts)}개, 집계용 {sum(1 for a in res.accounts if not a['is_postable'])}개)")
        missing = [f.name for f in res.fins.values() if not f.account_id]
        if missing:
            L.append(f"\n미생성(회계 유형 미확정): {', '.join(missing)}")

        L.append(f"\n### {n}.5 반복 규칙 (ONBLUR 고정거래 {len(res.rules)}개)\n")
        L.append("종료된 규칙은 `ENDED`(실행 안 함). 진행 중인 규칙은 `REVIEW`로 두고 다음 실행일 후보를 채웠다. "
                 f"활성 전환 기준일(activation_cutoff)은 임시로 {SNAPSHOT}; 전환일이 정해지면 그 날짜로 바꾸고 `ACTIVE`로 켠다. "
                 "과거 fixed 거래에 대응하는 회차는 만들지 않았다.\n")
        L.append("| 상태 | 이름 | 유형 | 금액 | 주기 | 시작 | 종료 | 다음 실행일 후보 | 확인 필요 |\n|---|---|---|---:|---|---|---|---|---|")
        for rl in sorted(res.rules, key=lambda x: (x["status"] != "REVIEW", x["start"])):
            L.append(f"| {rl['status']} | {rl['name']} | {rl['type']} | {fmt(rl['amount'])} | {sched_text(rl)} | {rl['start']} | "
                     f"{rl['end'] or ''} | {rl['next_run'] or ''} | {'; '.join(rl['issues'])} |")

        if res.settlements:
            L.append(f"\n### {n}.6 카드대금 일괄 결제 후보 (DRAFT)\n")
            L.append("ONBLUR에는 카드대금 결제를 적지 않았으므로 카드 부채가 사용액만큼 계속 쌓여 있다. "
                     f"카드별로 기준일({SNAPSHOT})까지의 확정 사용액을 결제계좌에서 한 번에 갚은 것으로 보는 "
                     "`MIGRATION_ADJUSTMENT` 분개 후보를 DRAFT로 만들었다(차변 카드 부채 / 대변 결제계좌). "
                     "전환일의 실제 미결제액만큼 금액을 줄인 뒤 확정하면 카드 부채가 실제 미결제액과 맞는다. "
                     "확정하면 결제계좌(급여) 잔액은 그만큼 더 줄어든다.\n")
            L.append("| 카드 | 결제계좌 | 금액 | 비고 |\n|---|---|---:|---|")
            for s in res.settlements:
                note = s["note"] or ""
                if s["draft_excluded"]:
                    note += (" / " if note else "") + f"검토 중 사용액 {fmt(s['draft_excluded'])}원 제외"
                L.append(f"| {s['card'].name} | {s['bank'].name} | {fmt(s['amount'])} | {note} |")
            L.append(f"| 합계 | | {fmt(sum(s['amount'] for s in res.settlements))} | |")
        L.append("")

    L.append("""## 해석과 남은 확인 사항

- ONBLUR 잔액 계산 규칙(추정): 기준일 이후 거래와 계정 시작일 이전 거래는 잔액에서 빠진다.
  이 규칙으로 재현되지 않는 계정은 대사 표의 `차이` 열을 보고 개별 확인한다.
- 확정 분개(A) 잔액이 ONBLUR와 다른 계정은 B/C 행이 빠졌기 때문이다. `review_queue.csv`의 행을 처리하면 차이가 줄어든다.
- 카드: 카드대금 결제는 기록하지 않았다(사용자 확인). 결제 후보 분개는 DRAFT라 아직 잔액에 반영되지 않았다.
  우리evo(하이브리드)는 결제 방식 미확정이라 사용액 자체가 C등급으로 빠져 있어 후보에서도 제외된다.
- 겟돈(누나): 가족 장부와 별도 장부(SHARED)로 만든다. 매핑표 v0.1은 모두 PROPOSED라 사용자 검토가 필요하다.
  가족 장부의 `겟돈(누나랑)` 월 회비 비용과 겟돈 장부의 `겟돈` 수익은 서로 다른 장부의 기록이라 연결하지 않는다.
- 우동훈(개인) 장부와 그 고정거래 2개는 이전 범위 밖이라 넣지 않았다.
- 성능 참고: 스키마의 `source_transactions_no_replace_alt` 트리거는 OR 조건 때문에 인덱스를 쓰지 못해
  원본 1행 삽입마다 같은 장부의 원본 전체를 훑는다. D1에서는 읽은 행 수 과금에 영향을 준다. 스키마 보완 후보.
""")
    (OUT / "report.md").write_text("\n".join(L) + "\n", encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
