// Worker(API)와 React가 함께 쓰는 응답 타입. 금액은 모두 원(KRW) 정수.

export interface HealthResponse {
  ok: boolean;
  /** D1 연결 여부 */
  db: "ok" | "error";
  /** 사용자 테이블 수(스키마 적용 전이면 0, v1.0 스키마 적용 후 32) */
  tables: number;
}

export interface ApiError {
  error: "unauthenticated" | "not_found" | "bad_request";
  message?: string;
}

export interface LedgerSummary {
  id: string;
  name: string;
  kind: "SHARED" | "PERSONAL";
  role: "ADMIN" | "MEMBER";
  memberId: string;
}

export interface MeResponse {
  user: { id: string; displayName: string };
  /** 로그인 없이 로컬 개발용 사용자로 접속했는지 */
  devAuth: boolean;
  ledgers: LedgerSummary[];
}

export type EntryStatus = "DRAFT" | "PENDING" | "POSTED";
export type AccountType = "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE";

export interface EntryLine {
  lineNo: number;
  accountId: string;
  /** "식비 > 외식"처럼 상위 계정 포함 */
  account: string;
  type: AccountType;
  debit: number;
  credit: number;
}

export interface EntrySummary {
  id: string;
  date: string;
  time: string | null;
  title: string | null;
  status: EntryStatus;
  kind: string;
  origin: string;
  /** 차변 합계(= 대변 합계) */
  amount: number;
  lines: EntryLine[];
}

export interface HomeResponse {
  month: string;
  expense: {
    /** 공동 지출(SHARED) */
    shared: number;
    /** 내 개인 지출(PERSONAL, 내 구성원) */
    mine: number;
    /** 다른 구성원 개인 지출 */
    othersPersonal: number;
    /** 귀속 미분류(UNKNOWN) — 공동·개인으로 몰아넣지 않는다 */
    unknown: number;
  };
  balances: BalanceRow[];
  netAssets: { book: number; unvaluedInsurance: number };
  recent: EntrySummary[];
  review: { draftEntries: number; reviewSources: number };
}

export interface BalanceRow {
  accountId: string;
  name: string;
  type: "ASSET" | "LIABILITY";
  subtype: string;
  /** 자연 부호: 자산은 보유액, 부채는 갚을 금액(양수) */
  balance: number;
  closed: boolean;
  /** 실제 잔액과 맞춰 본 최근 날짜(대사 MATCHED/APPROVED/ADJUSTED) */
  reconciledOn: string | null;
}

export interface TransactionsResponse {
  items: EntrySummary[];
  total: number;
  offset: number;
  limit: number;
}

export interface SourceInfo {
  id: string;
  sourceType: string;
  recordKind: string;
  date: string | null;
  amount: number | null;
  reviewStatus: string;
  /** 원본 행(ONBLUR 내보내기 등) */
  raw: Record<string, unknown>;
  /** 이전 판정 사유 */
  reasons: string[];
  tier: string | null;
}

export interface EntryDetail extends EntrySummary {
  memo: string | null;
  correctionReason: string | null;
  allocations: { lineNo: number; attribution: string; amount: number }[];
  sources: SourceInfo[];
}

export interface InboxResponse {
  drafts: (EntrySummary & { reasons: string[] })[];
  sources: SourceInfo[];
}
