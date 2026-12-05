"""로컬 D1(wrangler --local)에 넣은 ONBLUR 시드가 변환기 시험 DB(trial.sqlite)와 같은지 대조한다.

대조 내용: 32개 테이블의 행 수, 그리고 *_at(실행 시각) 열을 뺀 전체 행 내용의 해시.
로컬 D1 파일은 .wrangler/state/v3/d1/ 아래에 있으며 읽기 전용으로 연다.

실행: python -X utf8 tools/onblur_migration/verify_local_d1.py
"""
from __future__ import annotations

import hashlib
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TRIAL = ROOT / "migration_data" / "out" / "trial.sqlite"
D1_DIR = ROOT / ".wrangler" / "state" / "v3" / "d1"


def find_local_d1() -> Path:
    cands = [p for p in D1_DIR.rglob("*.sqlite") if p.name != "metadata.sqlite"]
    hits = []
    for p in cands:
        con = sqlite3.connect(f"file:{p.as_posix()}?mode=ro", uri=True)
        try:
            if con.execute("SELECT 1 FROM sqlite_master WHERE name='journal_entries'").fetchone():
                hits.append(p)
        finally:
            con.close()
    if len(hits) != 1:
        raise SystemExit(f"가계부 스키마가 있는 로컬 D1 파일이 하나가 아님: {hits}")
    return hits[0]


def tables(con: sqlite3.Connection) -> list[str]:
    return [r[0] for r in con.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' "
        "AND name NOT LIKE '_cf_%' AND name<>'d1_migrations' ORDER BY name")]


def digest(con: sqlite3.Connection, table: str) -> tuple[int, str]:
    cols = [r[1] for r in con.execute(f"PRAGMA table_info({table})") if not r[1].endswith("_at")]
    rows = sorted(repr(r) for r in con.execute(f"SELECT {','.join(cols)} FROM {table}"))
    h = hashlib.sha256("\n".join(rows).encode()).hexdigest()[:16]
    return len(rows), h


def main() -> int:
    d1_path = find_local_d1()
    d1 = sqlite3.connect(f"file:{d1_path.as_posix()}?mode=ro", uri=True)
    tr = sqlite3.connect(f"file:{TRIAL.as_posix()}?mode=ro", uri=True)
    t_d1, t_tr = tables(d1), tables(tr)
    ok = t_d1 == t_tr
    print(f"로컬 D1: {d1_path.relative_to(ROOT)}")
    print(f"테이블 수: D1 {len(t_d1)} / trial {len(t_tr)}" + ("" if ok else "  ← 불일치"))
    total = 0
    for t in t_tr:
        a, b = digest(d1, t), digest(tr, t)
        total += a[0]
        same = a == b
        ok &= same
        if not same or a[0]:
            print(f"  {'OK ' if same else 'XX '} {t:28s} D1 {a[0]:>7,}  trial {b[0]:>7,}" + ("" if same else f"  해시 {a[1]} ≠ {b[1]}"))
    print(f"전체 행 {total:,} — {'일치' if ok else '불일치'}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
