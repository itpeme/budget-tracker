// design-file/test_family_bookkeeping_v1_0.py 의 도우미를 D1(env.DB) 위에 옮긴 것.
// 파이썬판처럼 한 DB 상태를 순서대로 이어 가며 검사한다(각 SQL 문은 D1에서 문 단위로 원자적).
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

export type V = string | number | null;
const db = () => env.DB;

export async function q(sql: string, ...p: V[]) {
  return db().prepare(sql).bind(...p).run();
}
export async function rows(sql: string, ...p: V[]): Promise<unknown[][]> {
  return db().prepare(sql).bind(...p).raw();
}
export async function scalar(sql: string, ...p: V[]): Promise<unknown> {
  return (await rows(sql, ...p))[0]?.[0] ?? null;
}
export async function ins(table: string, kw: Record<string, V>) {
  const cols = Object.keys(kw);
  return q(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, ...Object.values(kw));
}
export async function update(table: string, id: string, kw: Record<string, V>) {
  return q(`UPDATE ${table} SET ${Object.keys(kw).map((k) => k + "=?").join(",")} WHERE id=?`, ...Object.values(kw), id);
}

export const DAY = 86_400_000;
/** UTC ISO-8601 (밀리초). 스키마의 strftime('%Y-%m-%dT%H:%M:%fZ','now')와 같은 형식 */
export const stamp = (d: Date = new Date()) => d.toISOString();
export const ago = (ms: number) => new Date(Date.now() - ms);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 제약·트리거 위반으로 거절됐는지(파이썬판의 sqlite3.IntegrityError에 해당). */
export function isConstraintError(e: unknown): boolean {
  return /SQLITE_CONSTRAINT/.test(String((e as Error)?.message ?? e));
}

// ---------------------------------------------------------------- 실행기
// setup()은 다음 검사 바로 앞에서(검사 대상 밖에서) 실행된다. 실패하면 그 검사가 실패한다.
let pending: { label: string; fn: () => Promise<unknown> }[] = [];

export function setup(fn: () => Promise<unknown>, label = "setup") {
  pending.push({ label, fn });
}
async function runSetups(list: typeof pending) {
  for (const s of list) {
    try {
      await s.fn();
    } catch (e) {
      throw new Error(`선행 준비(${s.label}) 실패: ${String((e as Error)?.message ?? e)}`);
    }
  }
}
export function ok(label: string, fn: () => Promise<unknown>) {
  const pre = pending;
  pending = [];
  it(label, async () => {
    await runSetups(pre);
    await fn();
  });
}
export function reject(label: string, fn: () => Promise<unknown>) {
  const pre = pending;
  pending = [];
  it(label, async ({ task }) => {
    await runSetups(pre);
    let err: unknown = null;
    try {
      await fn();
    } catch (e) {
      err = e;
    }
    expect(err, "제약 위반으로 거절되어야 함").not.toBeNull();
    expect(isConstraintError(err), `제약 위반이 아닌 오류: ${String((err as Error)?.message ?? err)}`).toBe(true);
    // 거절 사유(트리거 메시지)를 결과에 남긴다(JSON 리포터의 meta.blocked). 파이썬판 결과의 [blocked: ...]와 대조용
    (task.meta as Record<string, unknown>).blocked = String((err as Error).message);
  });
}
