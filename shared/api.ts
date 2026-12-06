// Worker(API)와 React가 함께 쓰는 응답 타입. 금액은 모두 원(KRW) 정수.
import type { Schedule } from "./schedule";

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

export type AuthProvider = "google" | "kakao" | "apple";

export interface MeResponse {
  user: { id: string; displayName: string; email: string | null };
  /** 로그인 없이 로컬 개발용 사용자로 접속했는지 */
  devAuth: boolean;
  ledgers: LedgerSummary[];
  /** 초대를 받아 관리자 승인을 기다리는 장부 */
  pending: { ledgerId: string; name: string }[];
  /** 연결된 로그인 수단 */
  identities: { provider: AuthProvider; linkedAt: string }[];
}

/** 이 서버에 설정된(쓸 수 있는) 로그인 수단 */
export type AuthProvidersResponse = Record<AuthProvider, boolean>;

/** 로그인 전에 보여 주는 초대 링크 정보 */
export interface InvitePreview {
  ledgerName: string;
  invitedBy: string;
  expiresAt: string;
  status: "valid" | "expired" | "used" | "revoked";
}

export interface MemberRow {
  id: string;
  name: string;
  /** 관리자에게만 보인다 */
  email: string | null;
  role: "ADMIN" | "MEMBER";
  status: "PENDING" | "ACTIVE" | "REJECTED" | "REMOVED";
  providers: string[];
  isMe: boolean;
}

export interface InvitationRow {
  id: string;
  invitedEmail: string | null;
  createdAt: string;
  expiresAt: string;
  consumedBy: string | null;
  status: InvitePreview["status"];
}

export interface MembersResponse {
  members: MemberRow[];
  /** 관리자에게만 채워진다 */
  invitations: InvitationRow[];
}

export interface InviteCreated {
  id: string;
  /** 초대 링크(토큰 원문은 이때 한 번만 보인다) */
  url: string;
  expiresAt: string;
}

export type MemberAction = "approve" | "reject" | "remove" | "make_admin" | "make_member";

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
  /** 마감된 기간의 전표 */
  closed: boolean;
  /** 고정거래가 만든 전표면 그 규칙과 회차 날짜 */
  recurring: { ruleId: string; name: string; date: string } | null;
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
  /** 비용 계정 중 비소비지출(조세·이자·사회보험·가구간 이전 등)로 분류한 계정 */
  nonConsumption: boolean;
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
  /** 마감된 기간(이 날짜의 거래는 만들거나 바꿀 수 없다) */
  closings: { start: string; end: string }[];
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

// ---------------------------------------------------------------- 보고서

export interface ReportAccount {
  id: string;
  name: string;
  parentId: string | null;
  type: "INCOME" | "EXPENSE";
  /** 비소비지출(비용 계정만) */
  nonConsumption: boolean;
}

export interface BalanceSheetRow {
  accountId: string;
  name: string;
  type: "ASSET" | "LIABILITY";
  subtype: string;
  /** 자연 부호: 자산은 보유액, 부채는 갚을 금액 */
  balance: number;
  closed: boolean;
}

export interface ReportResponse {
  from: string;
  to: string;
  /** from..to 의 'YYYY-MM' 목록 */
  months: string[];
  /** 수입·비용 계정(상위 계정 포함) */
  accounts: ReportAccount[];
  /** 확정 전표의 월별·계정별 금액(수입은 수입 증가, 비용은 비용 증가가 양수). 0은 빠진다 */
  flows: { month: string; accountId: string; amount: number }[];
  /** 지출 귀속(확정 전표) */
  attribution: { month: string; attribution: Attribution; memberId: string | null; amount: number }[];
  members: MemberOption[];
  /** 월말 장부 잔액(자산 합계, 부채 합계) */
  netAssets: { month: string; assets: number; liabilities: number }[];
  /** 기준일 현재 잔액이 있는 자산·부채 계정 */
  balanceSheet: BalanceSheetRow[];
  /** 재무상태 기준일(to 월말, 오늘을 넘지 않음) */
  asOf: string;
  /** 평가액이 확인되지 않은 보험(장부 금액으로만 들어감) */
  unvaluedInsurance: number;
  /** 기간 안의 미확정 전표·확인할 원본(집계에서 빠짐) */
  pending: { drafts: number; reviewSources: number };
  /** 비소비지출 계정이 하나라도 지정되어 있는지 */
  classified: boolean;
}

// ---------------------------------------------------------------- 월 마감

export interface ClosingCheck {
  from: string;
  to: string;
  start: string;
  end: string;
  /** 기간이 끝났는지(마감은 지난 기간만) */
  ended: boolean;
  /** 이미 마감된 기간과 겹치는 부분 */
  overlaps: { start: string; end: string }[];
  /** 기간 안의 미확정 전표(있으면 마감할 수 없다) */
  drafts: { month: string; count: number }[];
  draftTotal: number;
  /** 기간 안의 확인할 원본(마감은 되지만 안내한다) */
  reviewSources: number;
  /** 확정 전표 수와 수입·지출 합계 */
  entries: number;
  income: number;
  expense: number;
  ok: boolean;
}

export interface PeriodClosing {
  id: string;
  start: string;
  end: string;
  closedAt: string;
  closedBy: string;
  summary: ClosingCheck | null;
}

export interface ClosingsResponse {
  closings: PeriodClosing[];
  /** 첫 전표의 달 */
  firstMonth: string | null;
  /** 다음에 마감할 첫 달(마지막 마감 다음 달, 없으면 첫 전표의 달) */
  nextFrom: string | null;
  /** 마감할 수 있는 마지막 달(지난달) */
  lastClosable: string;
}

export interface CloseRequest {
  from: string;
  to: string;
  /** 되돌릴 수 없으므로 마지막 달('YYYY-MM')을 한 번 더 받는다 */
  confirm: string;
}

export interface ExpenseClassRequest {
  /** 비소비지출로 둘 비용 계정 ID 전체(나머지는 소비지출) */
  nonConsumption: string[];
}

// ---------------------------------------------------------------- 잔액 맞추기
export interface AccountBalance {
  accountId: string;
  name: string;
  parentName: string | null;
  type: "ASSET" | "LIABILITY";
  subtype: string;
  status: "ACTIVE" | "CLOSED" | "INACTIVE";
  openedOn: string | null;
  closedOn: string | null;
  /** 잔액 기준일(해지된 계정은 해지일과 요청 날짜 중 이른 날) */
  asOf: string;
  /** 기준일까지 확정분 잔액. 자산·부채 모두 '가진 만큼·갚을 만큼'을 양수로 */
  balance: number;
  /** 기준일까지 이 계정에 걸린 미확정 전표 줄 수 */
  drafts: number;
  lastReconciled: { date: string; balance: number } | null;
}

export interface BalancesResponse {
  date: string;
  rows: AccountBalance[];
  /** 차액의 상대 계정(자본: 마이그레이션 잔액조정) */
  counterAccount: { id: string; name: string } | null;
}

export interface ReconcileRequest {
  accountId: string;
  date: string;
  /** 실제 잔액(자산은 가진 금액, 부채는 남은 빚, 원) */
  actualBalance: number;
  reason: string;
  evidence?: string | null;
}

export interface ReconcileResult {
  reconciliationId: string;
  /** 차액이 없으면 null */
  entryId: string | null;
  book: number;
  difference: number;
}

// ---------------------------------------------------------------- 고정거래

export type RuleStatus = "ACTIVE" | "PAUSED" | "ENDED" | "REVIEW";

export interface RecurringRule {
  id: string;
  name: string;
  /** REVIEW: 이전 장부에서 옮겨 와 확인을 기다림 */
  status: RuleStatus;
  /** 알 수 없는 형식이면 null(켤 수 없음) */
  schedule: Schedule | null;
  startDate: string;
  endDate: string | null;
  /** 다음에 초안을 만들 날짜 */
  nextRunDate: string | null;
  /** 이 날짜까지의 회차는 만들지 않는다(잔액 맞추기 기준일 등) */
  activationCutoff: string | null;
  amount: number;
  memo: string | null;
  lines: EntryLine[];
  allocations: NewAllocation[];
  source: "ONBLUR" | "MANUAL";
  /** 켜거나 확정하지 못하게 하는 문제(해지된 계정 등) */
  problems: string[];
  /** 이전 도구가 남긴 참고 사항 */
  notes: string[];
  /** 이 규칙이 만들고 아직 확정하지 않은 초안 수 */
  drafts: number;
  /** 마지막으로 만든 회차 날짜 */
  lastDate: string | null;
}

export interface RecurringResponse {
  rules: RecurringRule[];
  /** 옮겨 온 규칙을 켤 때 기본 기록 시작일(마지막 잔액 맞추기 다음 날, 없으면 오늘) */
  defaultStart: string;
  /** 다가오는 회차(오늘부터 31일 뒤까지, 켜진 규칙만) */
  upcoming: { ruleId: string; name: string; date: string; amount: number }[];
}

/** 고정거래 등록·수정(관리자). 분개는 거래 입력과 같은 형식 */
export interface RuleRequest {
  name: string;
  memo?: string | null;
  lines: NewEntryLine[];
  allocations: NewAllocation[];
  schedule: Schedule;
  startDate: string;
  endDate?: string | null;
  /** 새 규칙만: true면 바로 켠다(아니면 일시정지 상태로 만든다) */
  activate?: boolean;
}

export interface RuleStatusRequest {
  status: "ACTIVE" | "PAUSED" | "ENDED";
  /** 켤 때: 이 날짜부터의 회차를 만든다 */
  from?: string;
}

export interface RecurringRunResult {
  /** 이번에 만든 초안 수 */
  created: number;
}
