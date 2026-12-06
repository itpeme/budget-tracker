// Worker(API)와 React가 함께 쓰는 응답 타입. 금액은 모두 원(KRW) 정수.

export interface HealthResponse {
  ok: boolean;
  /** D1 연결 여부 */
  db: "ok" | "error";
  /** 사용자 테이블 수(스키마 적용 전이면 0, v1.0 스키마 적용 후 32) */
  tables: number;
}

export interface ApiError {
  /** rejected: 장부 규칙(DB 트리거·제약)이 거절함, conflict: 이미 처리됨 */
  error: "unauthenticated" | "forbidden" | "not_found" | "bad_request" | "rejected" | "conflict";
  /** 사용자에게 보여 줄 한국어 설명 */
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
  /** 내가 만든 전표인지(초안 확정·삭제 권한 판단) */
  createdByMe: boolean;
  /** 이 전표가 취소한 원거래 */
  reversesEntryId: string | null;
  /** 이 전표를 취소한 전표(초안 포함) */
  reversedBy: { id: string; status: EntryStatus } | null;
  allocations: { lineNo: number; attribution: Attribution; memberId: string | null; amount: number }[];
  sources: SourceInfo[];
}

export interface InboxResponse {
  drafts: (EntrySummary & { reasons: string[] })[];
  sources: SourceInfo[];
}

// ---------------------------------------------------------------- 쓰기

export interface AccountOption {
  id: string;
  name: string;
  /** "식비 > 외식" */
  label: string;
  type: AccountType;
  subtype: string;
  parentId: string | null;
  /** 상위(집계) 계정이 아니고 사용 중인 계정 */
  usable: boolean;
  /** 분개에 쓸 수 있는 계정(상위·집계 계정이 아님) */
  postable: boolean;
  /** 사용 중(해지·휴면 아님) */
  active: boolean;
  openedOn: string | null;
  closedOn: string | null;
}

export interface MemberOption {
  id: string;
  name: string;
  role: "ADMIN" | "MEMBER";
  isMe: boolean;
}

export interface AccountsResponse {
  accounts: AccountOption[];
  members: MemberOption[];
}

export type Attribution = "SHARED" | "PERSONAL" | "UNKNOWN";

export interface NewEntryLine {
  accountId: string;
  debit: number;
  credit: number;
}

export interface NewAllocation {
  /** lines 배열의 1부터 시작하는 번호 */
  lineNo: number;
  attribution: Attribution;
  /** PERSONAL일 때 장부 구성원 ID */
  memberId?: string | null;
  amount: number;
}

export interface CreateEntryRequest {
  date: string;
  time?: string | null;
  title: string;
  memo?: string | null;
  lines: NewEntryLine[];
  /** 비용 계정 행마다 합계가 그 행 금액과 같아야 한다 */
  allocations: NewAllocation[];
  /** true면 저장과 동시에 확정(실패하면 아무것도 저장하지 않음) */
  post: boolean;
}

/** 초안 수정: 분개 행·귀속을 통째로 바꾼다. 전표 종류·출처·원본 연결은 그대로 둔다. */
export interface UpdateEntryRequest extends CreateEntryRequest {
  /** 조정·이전 조정 전표의 사유. 생략하면 기존 값을 둔다. */
  correctionReason?: string | null;
}

export interface ReverseEntryRequest {
  date: string;
  reason: string;
}

export interface WriteResult {
  id: string;
  status: EntryStatus;
}
