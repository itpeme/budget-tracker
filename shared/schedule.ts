// 고정거래 일정 계산(Worker·화면 공용, 순수 함수). 날짜는 'YYYY-MM-DD' 문자열.
// 저장 형식은 이전 도구(ONBLUR 고정거래 변환)가 쓴 template_json.schedule 그대로다:
//   { unit: "MONTH", day_of_month: 1..31 }      매월 N일(짧은 달은 말일, month_end_policy LAST_DAY_IF_SHORT)
//   { unit: "WEEK", weekday: "MON".."SUN" }      매주 요일
//   { unit: "YEAR", month: 1..12, day_of_month } 매년 M월 D일(짧은 달은 말일)

export const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
const WEEKDAY_KO: Record<Weekday, string> = { SUN: "일", MON: "월", TUE: "화", WED: "수", THU: "목", FRI: "금", SAT: "토" };

export type Schedule =
  | { unit: "MONTH"; day_of_month: number }
  | { unit: "WEEK"; weekday: Weekday }
  | { unit: "YEAR"; month: number; day_of_month: number };

export const FREQUENCY: Record<Schedule["unit"], string> = { MONTH: "MONTHLY", WEEK: "WEEKLY", YEAR: "YEARLY" };
export const MONTH_END_POLICY: Record<Schedule["unit"], string> = { MONTH: "LAST_DAY_IF_SHORT", WEEK: "NOT_APPLICABLE", YEAR: "LAST_DAY_IF_SHORT" };

const int = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

/** 저장값·요청값 → 일정. 형식이 틀리면 null */
export function parseSchedule(v: unknown): Schedule | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  if (s.unit === "MONTH" && int(s.day_of_month, 1, 31)) return { unit: "MONTH", day_of_month: s.day_of_month as number };
  if (s.unit === "WEEK" && WEEKDAYS.includes(s.weekday as Weekday)) return { unit: "WEEK", weekday: s.weekday as Weekday };
  if (s.unit === "YEAR" && int(s.month, 1, 12) && int(s.day_of_month, 1, 31))
    return { unit: "YEAR", month: s.month as number, day_of_month: s.day_of_month as number };
  return null;
}

const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m: 1..12
const ymd = (y: number, m: number, day: number) => fmt(new Date(Date.UTC(y, m - 1, Math.min(day, lastDay(y, m)))));

export function addDays(date: string, n: number): string {
  const d = toDate(date);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}

/** date 당일을 포함해 그 뒤로 가장 가까운 회차 */
export function nextOnOrAfter(s: Schedule, date: string): string {
  const d = toDate(date);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  if (s.unit === "WEEK") {
    const diff = (WEEKDAYS.indexOf(s.weekday) - d.getUTCDay() + 7) % 7;
    return addDays(date, diff);
  }
  if (s.unit === "MONTH") {
    const here = ymd(y, m, s.day_of_month);
    return here >= date ? here : ymd(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, s.day_of_month);
  }
  const here = ymd(y, s.month, s.day_of_month);
  return here >= date ? here : ymd(y + 1, s.month, s.day_of_month);
}

/** date 다음 날부터 가장 가까운 회차 */
export const nextAfter = (s: Schedule, date: string) => nextOnOrAfter(s, addDays(date, 1));

/** from부터 to까지(양끝 포함)의 회차, 최대 limit개 */
export function occurrencesBetween(s: Schedule, from: string, to: string, limit = 60): string[] {
  const out: string[] = [];
  for (let d = nextOnOrAfter(s, from); d <= to && out.length < limit; d = nextAfter(s, d)) out.push(d);
  return out;
}

/** "매월 21일" · "매월 31일(짧은 달은 말일)" · "매주 월요일" · "매년 3월 5일" */
export function scheduleLabel(s: Schedule): string {
  if (s.unit === "WEEK") return `매주 ${WEEKDAY_KO[s.weekday]}요일`;
  const tail = s.day_of_month >= 29 ? "(짧은 달은 말일)" : "";
  if (s.unit === "MONTH") return `매월 ${s.day_of_month}일${tail}`;
  return `매년 ${s.month}월 ${s.day_of_month}일${s.month === 2 && s.day_of_month === 29 ? "(평년은 28일)" : ""}`;
}
