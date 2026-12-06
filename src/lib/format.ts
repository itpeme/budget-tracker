import type { EntrySummary, EntryStatus } from "../../shared/api";

const NUM = new Intl.NumberFormat("ko-KR");

/** 1234567 → "1,234,567원" */
export function won(n: number): string {
  return `${NUM.format(n)}원`;
}

/** 한국 시간 기준 이번 달 'YYYY-MM' */
export function thisMonth(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 7);
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

export function monthLabel(month: string): string {
  const [y, m] = month.split("-");
  return `${y}년 ${Number(m)}월`;
}

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];

/** '2026-11-30' → '11월 30일 (월)', 올해가 아니면 '2017년 9월 3일 (일)' */
export function dayLabel(date: string, withYear = date.slice(0, 4) !== thisMonth().slice(0, 4)): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${withYear ? `${y}년 ` : ""}${m}월 ${d}일 (${WEEKDAY[wd]})`;
}

/** '2026-11-30' → '11.30', 올해가 아니면 '2017.09.03' */
export function shortDate(date: string): string {
  return date.slice(0, 4) === thisMonth().slice(0, 4) ? date.slice(5).replace("-", ".") : date.replaceAll("-", ".");
}

export const STATUS_LABEL: Record<EntryStatus, string> = { POSTED: "확정", DRAFT: "초안", PENDING: "승인 대기" };

export const KIND_LABEL: Record<string, string> = {
  NORMAL: "일반",
  OPENING: "시작 잔액",
  MIGRATION_ADJUSTMENT: "이전 조정",
  ADJUSTMENT: "조정",
  REVERSAL: "취소",
};

export const ORIGIN_LABEL: Record<string, string> = { MANUAL: "직접 입력", IMPORT: "가져오기", SYSTEM: "시스템" };

export const ATTRIBUTION_LABEL: Record<string, string> = { SHARED: "공동", PERSONAL: "개인", UNKNOWN: "미분류" };

export type EntryTone = "expense" | "income" | "transfer";

/** 지출(비용 계정 차변) · 수입(수익 계정 대변) · 이체(그 밖) */
export function entryTone(e: Pick<EntrySummary, "lines">): EntryTone {
  if (e.lines.some((l) => l.type === "EXPENSE" && l.debit > 0)) return "expense";
  if (e.lines.some((l) => l.type === "INCOME" && l.credit > 0)) return "income";
  return "transfer";
}

/** "식비 > 외식 ← 신한카드" (차변 ← 대변) */
export function entryFlow(e: Pick<EntrySummary, "lines">): string {
  const names = (side: "debit" | "credit") =>
    [...new Set(e.lines.filter((l) => l[side] > 0).map((l) => l.account))].join(", ") || "—";
  return `${names("debit")} ← ${names("credit")}`;
}

/** 자산·부채 계정 세부 유형 */
export const SUBTYPE_LABEL: Record<string, string> = {
  BANK: "입출금",
  BANK_LEGACY: "입출금(이전)",
  SAVINGS: "저축·적금",
  INSURANCE: "보험",
  INVESTMENT_LEGACY: "투자",
  HOUSING_DEPOSIT: "보증금",
  RECEIVABLE: "받을 돈",
  CARD_PAYABLE: "카드",
  LOAN: "대출",
  PRIVATE_BORROWING: "개인 차입",
  GENERAL: "기타",
};

/** 한국 시간 기준 오늘 'YYYY-MM-DD' */
export function todayKst(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

/** "1,234,000" · "-5000" · "300원" → 정수. 비었거나 잘못되면 null */
export function parseWon(s: string): number | null {
  const t = s.replace(/[,\s원]/g, "");
  if (!/^-?\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
}
