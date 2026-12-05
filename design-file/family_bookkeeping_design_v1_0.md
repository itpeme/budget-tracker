# 가족 공동 복식부기 가계부 — DB 통합 설계서 v1.0

- 기준: 2026-11-29 ONBLUR 자료, 요구사항 v0.3, SQL v0.6~v0.8, 데이터 분석 v0.9, 매핑표 v0.9.2 및 사용자 검토 결과
- 상태: 통합 논리 설계; 32개 테이블 계획. SQL 구현·통합 검증·실제 이전·배포 전
- 대상: 가족 공동 가계부 우선, 이후 개인용 또는 공동용 가계부 추가 생성

## 1. 프로젝트 요구사항 및 기술 구성

| 영역 | 확정 방향 |
|---|---|
| 배포 | Cloudflare Workers + D1(SQLite), 기존 Workers 유료 월 $5 요금제 우선 사용. 사용량·외부 인증·백업 비용 별도 확인 |
| 프런트 | React, TypeScript, Tailwind CSS, Vite; 모바일 우선 반응형 웹, PWA 홈 화면 추가; iPhone·PC·Android |
| 사용자 | Google/Apple 로그인 모두 지원. 별도 로그인 수단을 안전하게 동일 계정에 연결 |
| 공유 | 가족 가계부 구성원 전원 전체 장부 조회·신규 등록 가능; 기존 거래 정정·취소는 관리자만 |
| 가계부 | 초기 가족 장부만 생성 및 이전. 추가 장부 생성 및 전환 가능. 개인 장부는 비공개가 기본 |
| 회계 | 자산·부채·자본·수익·비용, 계층형 계정, 간편 입력 자동 분개 및 전문 분개 |
| 금융 계정 | 현금·예금·저축·카드·대출·대여금. 기존 전세보증금·투자자산 이력 보존, 보험 2가지 가치 관리 |
| 수집 | 수동 입력, SMS/공식 카카오 알림톡 붙여넣기(여러 건), 은행 주 1회 엑셀, 카드 엑셀/CSV |
| 자동화 | 규칙 기반 분류, 중복 검사, 계좌이체·카드 청구/출금 매칭, 불확실 거래 검토함 |
| 반복 거래 | 사용자가 반복 규칙 직접 등록(1차), 예정과 실제 매칭, 기존 ONBLUR 고정거래 이전 |
| 보고서 | 가족 전체 손익·순자산, 계좌별 잔액, 개인/공동/미분류 지출, 거래 검색, 잔액 대사 |
| 운영 | 관리자 승인·감사 로그·월 마감·정정 분개·백업/복구·데이터 내보내기 |

2차 범위: 예산/목표, 영수증 첨부/OCR, AI 분류 및 반복 거래 추천 고도화, 투자자산 실시간 평가·매매/연금/부동산 상세 기능, 금융 API(이용 자격 검증 필요), iOS 단축어 SMS 전달(실기기 검증 필요). 은행 앱 푸시·카카오 알림톡 자동 읽기는 초기 범위에 포함하지 않는다. 보험 평가 입력은 이번 사용자 결정에 따라 1차 설계에 포함한다. PWA 오프라인 금융 데이터 저장은 보안 검토 전 제외하는 제안이다.

## 2. ONBLUR 가족 장부 원본 기준

이 절의 수치는 v0.9 분석 결과를 승계한다. 공식 Excel 원본 전체를 이번 작업에서 독립적으로 다시 검증한 것은 아니다.

| 항목 | 수량 또는 상태 |
|---|---|
| 실제 거래 | 9,919건: 비용 8,279, 수익 355, 이체 1,285 |
| 기간 | 2017-09-01~2026-11-30; 11-30 미래 날짜 거래 3건 포함 |
| 기초 항목 | 73건(자산 65, 카드 8); 실제 거래와 총 9,992행 |
| 금융 계정 | 현금 7, 적금 22, 대출 21, 저축성 보험 10, 대여금 5, 카드 8 |
| 자산 원본 현재잔액 | 33개 제공, 32개 미확보(0과 구별) |
| 카드 | 신용 7, 하이브리드 1, 결제계좌 미선택 2, 사용기간 0일 표시 4; 기초 8건 0원 |
| 분류 | 대분류 19(수익 5, 비용 14), 비용 소분류 63 |
| 반복 설정 | 78개(진행 30: 비용 27·이체 3, 종료 48); 과거 fixed 거래 2,992건 |
| 원본 사용자·결산 | 관리자 1명; 결산일 설정 1일(의미 확인 필요) |
| 원본 거래 ID | 470건 확보, 9,449건 미확보. export_row_key 9,919개 고유(이번 내보내기 내부) |
| API 연결 상태 | 고유 복합 매칭 9,756, 동일 후보 구분 불가 101, 모호 58, API 미연결 4(공식 원장 이체 존재) |
| 계정·분류 이슈 | 중복 이름 3쌍·126행, Unknown Bank 5건, Unknown1 7건 |
| 금액·메모 이슈 | 일반 0원 11건, 음수 3건, 기초 0원 32건·음수 21건, 시각 누락 8건, 제목 빈 값 104건 |
| 비소비 표시 | 이체 69건(저축 66, 대출상환 3); 빈 값은 false가 아님 |

가족 장부만 이전하고 개인·겟돈(누나)은 원본 보존, 운영 DB에서 제외한다. 기초 설정과 기초 원장 73건은 기존 분석에서 일치했으므로 한쪽만 분개한다. 점검 CSV의 가족 62행을 추가 원장 거래로 넣지 않는다.

## 3. 확정 매핑 정책 및 후속 확인

| 항목 | 통합 처리 기준 |
|---|---|
| 급여 통장 | 실제 은행 계정 ASSET. 급여수익 INCOME과 별도 ID. 과거 수입 누락 다수, 원본 장부 잔액 -353,159,973원 보존. 재구성 장부와 실제 은행 잔액 대사 후 별도 자본 조정 |
| 대출 21개 | 부채 20개 방향; 서정은대출·서석훈 대출·누나대출은 개인 간 차입금 확인. 여행경비는 기타 관리용, 회계 유형 확정 보류 |
| 대여금 5개 | 정은이대출·서윤정대출·우승민대출·장인어른·가족 모두 자산(채권). 가족 음수 잔액은 자동 부채 전환하지 않고 대사 |
| 보험 10개 | 누적 납입액과 실제 자산가치 분리. 평가일과 근거 저장, 미평가 NULL. 순자산에 중복 반영 금지 |
| 중복 이름 | 전세보증금(2018)/(2024), 26주적금(2021.04)/(2021.12), 전세대출(2018)/(2020) 별도 계정 ID 유지 |
| 우리evo | HYBRID, 과거 136건 결제 방식 UNKNOWN. 원본 보존, 증빙 부족 시 확정 분개 보류 |
| 신용카드 분류 8건 | 연회비 후보 7건은 비용, 카드대금 후보 1건은 부채 상환인지 증빙 확인 |
| 주식투자 8건 | 자산 취득·이체와 실제 비용 구별 |
| 주식차익 4건 | 원가·매도대금·실현손익 확인. 매도대금 전액을 수익으로 인식하지 않음 |

155개 원본 매핑의 구체적인 코드·원본 키·명칭·잔액은 `onblur_family_account_mapping_v0_9_2.md` 참조. 후보 코드는 FIN/CARD/CAT/SUB 접두사를 유지한다. 추가 계정(기초자본·마이그레이션 잔액조정·필요한 집계/미분류 하위 계정)은 원본 155개에 포함되지 않는다.

아직 미확정: 전세금 시작일/만기일 불일치, 겟돈(동서), 노란우산의 성격, 중복 이름의 개별 거래 귀속, 보험 원본 잔액 산정 기준, 실제 금융 잔액, 카드 결제계좌·청구 기간, 과거 사용자 귀속, 특수 거래 증빙. 급여의 이름 참조 수(기존 매핑 9,445곳)와 이전 대화의 거래 수(9,443건)는 집계 단위를 재확인한다. 7개 정책 결정은 전체 거래 검증 완료와 다르다.

## 4. 시스템 및 화면 흐름

```mermaid
flowchart TD
 A[Google 또는 Apple 로그인] --> B{활성 장부 권한 확인}
 B -- 초대 수락 --> C[가입 승인 대기]
 C --> D[관리자 승인]
 D --> E[가계부 선택 및 대시보드]
 B -- 승인 완료 --> E
 E --> F[거래 입력 / 문자·알림톡 / 엑셀 업로드]
 F --> G[원본 저장 · 정규화 · 중복 및 자동 분류]
 G --> H{확인 필요?}
 H -- 예 --> I[검토함 / 승인 대기 거래]
 I --> J[분개 검증 및 확정]
 H -- 아니오 --> J
 J --> E
 E --> K[거래 내역·검색·계좌·카드·보험·보고서]
 K --> L[일반 회원 정정 요청 / 관리자 검토]
 L --> M{마감 기간?}
 M -- 예 --> N[열린 기간 조정 분개 안내]
 M -- 아니오 --> O[취소·정정 분개]
 E --> P[관리자: 계정 설정·가족·월 마감·백업]
 E --> Q[새 가계부 생성 / 전환]
```

초기 홈 화면은 4개로 유지: 이번 달 공동 지출, 내 개인 지출, 계좌·카드별 잔액, 최근 거래 5건. 손익·순자산·보험 평가는 별도 상세 보고서로 제공한다. 과거 귀속 UNKNOWN은 공동 또는 개인 지출로 몰아넣지 않고 별도 미분류 표시한다. 대시보드에 미검토·미평가 안내를 노출하되 예정/검토 거래는 확정 집계에 넣지 않는다. 카드 미결제액과 은행 잔액은 최신 대사일을 표시한다. 모바일 숫자 키패드, 거래 추가 빠른 버튼, PC의 검색·표 기반 입력을 지원한다.

## 5. 32개 테이블 전체 목록 및 논리 데이터 사전

공통 규약(구현 제안): 내부 ID는 TEXT UUID 등 불변 식별자, 날짜 YYYY-MM-DD, 시각은 UTC ISO 8601, 장부 회계 일자는 Asia/Seoul 기준. 모든 테이블 `id` PK, 필요 시 `created_at`, `updated_at`. `ledger_id`를 갖는 테이블은 `(ledger_id,id)` UNIQUE로 같은 장부 복합 FK 제공. 아래 `?`는 NULL 허용 후보, 그 외 필드는 해당 기능의 필수 후보. 표에 기재된 업무 필드를 바탕으로 다음 단계에서 SQL 자료형·DEFAULT·CHECK를 확정한다. 금액 필드 `_minor`는 원화 정수(1원), 비율은 정수 basis points 등 정확형을 사용한다. 외화는 원통화/원금액/환산값/환율의 출처와 시점 보존; 1차 장부 기준 통화 KRW.

### 5.1 가족·인증·가계부 (8개)

| # | 테이블 | 주요 필드 및 연결 | 제약/역할 |
|---:|---|---|---|
| 1 | users | display_name, email?, status | ACTIVE/DISABLED, 이메일 동일만으로 병합 금지 |
| 2 | auth_identities | user_id→users, provider, provider_subject, linked_at | UNIQUE(provider,provider_subject), UNIQUE(user_id,provider); 인증된 본인의 연결 |
| 3 | auth_sessions | user_id, token_hash, expires_at, revoked_at?, last_seen_at? | 토큰 해시 고유, 만료 및 폐기 검증 |
| 4 | families | name, created_by→users, status | 공유 그룹, 장부 접근 권한 자체는 아님 |
| 5 | family_members | family_id→families, user_id→users, role, status | UNIQUE(family_id,user_id); 가족 그룹 구성 |
| 6 | invitations | ledger_id→ledgers, token_hash, invited_email?, created_by, expires_at, consumed_at?, consumed_by?, revoked_at? | 토큰 고유, 7일 만료, 1회 사용, 원자적 PENDING 가입 |
| 7 | ledgers | family_id?, name, kind, currency, timezone, source_closing_day?, reporting_period_policy, created_by, status, migration_cutoff_date? | PERSONAL/SHARED; 생성자 관리자 등록과 원자적 생성 |
| 8 | ledger_members | ledger_id, user_id, role, status, approved_by?, approved_at? | UNIQUE(ledger_id,user_id); ADMIN/MEMBER, PENDING/ACTIVE/REJECTED/REMOVED; 마지막 활성 관리자 보호 |

### 5.2 금융 계정·보험 (7개)

| # | 테이블 | 주요 필드 및 연결 | 제약/역할 |
|---:|---|---|---|
| 9 | accounts | ledger_id, code, name, type, subtype, parent_id?, currency, is_postable, status, opened_on?, closed_on?, original_group? | UNIQUE(ledger_id,code); 같은 이름 허용; 부모 동일 장부·동일 유형, 순환 금지; 거래 가능 계정만 분개 |
| 10 | bank_accounts | ledger_id, account_id→accounts, bank_name?, alias, masked_number?, owner_member_id?, opened_on?, status | 계정별 상세 1:1; 예금 등 자산; 원본 미확인 허용 |
| 11 | credit_cards | ledger_id, account_id?→accounts(부채), issuer?, alias, last_four?, card_type, owner_member_id?, default_user_member_id?, payment_bank_account_id?, billing_day?, payment_day?, statement_cycle?, status | CREDIT/DEBIT/HYBRID; 체크카드는 은행 연결, 하이브리드 부채/은행 둘 다 가능; 과거 UNKNOWN 보존 |
| 12 | loans | ledger_id, account_id, lender_name?, owner_member_id?, loan_type, principal_original_minor?, interest_rate_bps?, start_date?, maturity_date?, repayment_method?, status | 부채 계정 상세 1:1; 최초 원금과 현재 장부 잔액 별개 |
| 13 | installment_schedules | ledger_id, card_id, purchase_entry_id, installment_no, installment_total, due_date?, principal_minor, fee_minor?, payment_entry_id?, status | UNIQUE(ledger_id,purchase_entry_id,installment_no); 최초 구매 중복 비용 금지 |
| 14 | insurance_policies | ledger_id, account_id, policy_name, insurer?, holder_member_id?, start_date?, maturity_date?, monthly_premium_minor?, legacy_paid_baseline_minor?, baseline_date?, baseline_basis?, recurring_rule_id?, status | 보험 자산 계정 상세 1:1; 원본 금액을 확정 누적액으로 자동 간주하지 않음 |
| 15 | insurance_valuations | ledger_id, policy_id→insurance_policies, as_of_date, value_minor, valuation_basis, evidence_ref?, recorded_by, status, supersedes_id? | 평가일/근거/버전 보존, 확인된 최신 평가 1개 사용; 미평가는 행 없음 |

### 5.3 복식부기 장부 (4개)

| # | 테이블 | 주요 필드 및 연결 | 제약/역할 |
|---:|---|---|---|
| 16 | journal_entries | ledger_id, transaction_date, transaction_time?, title?, memo?, entry_kind, status, created_by, actual_user_member_id?, posted_at?, posted_by?, reversed_entry_id?, correction_reason? | DRAFT/PENDING/POSTED; OPENING/NORMAL/REVERSAL/ADJUSTMENT/MIGRATION_ADJUSTMENT; 직접 POSTED 삽입 금지 |
| 17 | journal_lines | ledger_id, entry_id, account_id, line_no, debit_minor, credit_minor, original_currency?, original_amount_minor?, fx_rate_text?, memo? | UNIQUE(ledger_id,entry_id,line_no); 한 방향 양수, 다른 방향 0; 확정 거래 최소 2행·균형 |
| 18 | expense_allocations | ledger_id, journal_line_id, attribution_type, member_id?, amount_minor | PERSONAL이면 member 필수, SHARED/UNKNOWN이면 NULL; 비용 행의 절대액 배분, 환불은 연결 비용 행의 방향으로 집계 |
| 19 | journal_source_links | ledger_id, journal_entry_id, source_transaction_id, link_type | 원본당 최대 1개 대표 회계 사건; UNIQUE(ledger_id,source_transaction_id); 정정 분개는 기존 거래 참조 |

### 5.4 수집·자동화·대사 (8개)

| # | 테이블 | 주요 필드 및 연결 | 제약/역할 |
|---:|---|---|---|
| 20 | import_batches | ledger_id, source_type, file_sha256, file_name?, source_snapshot_date?, imported_by, state, counts_json, completed_at? | 동일 장부·파일·자료 유형 재처리 멱등성, 파서 버전 보존 |
| 21 | import_profiles | ledger_id, institution, source_type, version, column_mapping_json, date_format?, sign_rule, active | 금융기관별 형식, 버전·검증 이력 |
| 22 | source_transactions | ledger_id, import_batch_id?, source_type, record_kind, source_book_key?, source_type_code?, source_record_id?, export_row_key?, source_file_sha256?, source_row_number?, raw_payload_json, raw_amount_minor?, currency?, transaction_date?, transaction_time?, direction?, merchant?, source_account_key?, payment_mode?, fingerprint?, review_status, submitted_by? | ONBLUR/BANK_EXCEL/CARD_EXCEL/SMS/KAKAO/MANUAL; 부호·0·누락 보존; 원본 출처 키 고유 제약(조건부) |
| 23 | transaction_matches | ledger_id, source_a_id, source_b_id, match_type, confidence_score?, status, confirmed_by?, confirmed_at?, evidence_json? | 정렬된 쌍 고유; DUPLICATE/TRANSFER/CARD_PAYMENT/RELATED; 연결된 중복 그룹 전체 검증 |
| 24 | classification_rules | ledger_id, priority, source_type?, merchant_pattern?, account_id?, target_account_id, attribution_type?, member_id?, enabled, created_by | 사용자 설정 규칙 우선; 동일 장부 계정만, 모호하면 검토 |
| 25 | recurring_rules | ledger_id, name, source_mapping_id?, template_json, expected_amount_minor?, frequency, start_date, end_date?, month_end_policy, next_run_date?, activation_cutoff?, status | ACTIVE/PAUSED/ENDED/REVIEW; 원본 일정 보존, 자동 재생성 금지 |
| 26 | recurring_occurrences | ledger_id, rule_id, occurrence_key, expected_date, expected_amount_minor?, actual_entry_id?, state | UNIQUE(ledger_id,rule_id,occurrence_key); 예정→매칭→확정 또는 건너뜀 |
| 27 | account_reconciliations | ledger_id, account_id, as_of_date, source_balance_minor?, computed_balance_minor, difference_minor?, balance_basis, state, evidence_ref?, adjustment_entry_id?, approved_by? | NULL≠0; 같은 기준일·같은 잔액 정의로 대조, 조정 승인 |

### 5.5 운영·보안·이전 (5개)

| # | 테이블 | 주요 필드 및 연결 | 제약/역할 |
|---:|---|---|---|
| 28 | audit_logs | ledger_id, actor_user_id?, action, entity_type, entity_id, before_json?, after_json?, reason?, request_id?, event_at | append-only; 토큰·원문 민감정보 제외, 변경 근거 기록 |
| 29 | period_closings | ledger_id, period_start, period_end, status, closed_by?, closed_at?, review_summary_json? | 기간 중복 금지; 마감된 기간 신규·수정·취소 분개 차단 |
| 30 | backup_records | ledger_id, scope, object_key?, checksum?, schema_version, snapshot_at, state, restore_tested_at?, created_by? | 실제 파일과 메타데이터 별도; 다른 장부를 덮어쓰지 않음 |
| 31 | migration_mappings | ledger_id, source_system, source_book_key, entity_kind, source_key, source_snapshot_key?, target_id?, mapping_status, evidence_json, reviewed_by?, reviewed_at? | 원본 식별자/스냅샷/유형 조합 고유; target 유형·장부 검증 |
| 32 | change_requests | ledger_id, journal_entry_id, requested_by, request_kind, proposed_json, reason, status, decided_by?, decided_at?, correction_entry_id? | UPDATE/CANCEL; PENDING/APPROVED/REJECTED; 관리자만 처리, 중복 승인 방지 |

합계: 8 + 7 + 4 + 8 + 5 = 32개. 기존 27개 계획에 ledgers, ledger_members, change_requests, insurance_policies, insurance_valuations 추가. 명칭은 installment_schedules 및 backup_records로 통일한다. 기존 families 및 family_members는 그룹 소속 관리, ledgers 및 ledger_members는 장부 권한 관리로 역할을 분리한다. 실제 로그인 및 금융 계정 등 핵심 SQL은 이 설계에 맞춰 다시 작성한다.

## 6. 관계도와 무결성 원칙

```mermaid
erDiagram
 USERS ||--o{ AUTH_IDENTITIES : login
 USERS ||--o{ AUTH_SESSIONS : session
 USERS ||--o{ FAMILY_MEMBERS : belongs
 FAMILIES ||--o{ FAMILY_MEMBERS : includes
 FAMILIES o|--o{ LEDGERS : groups
 USERS ||--o{ LEDGER_MEMBERS : authorized
 LEDGERS ||--o{ LEDGER_MEMBERS : grants
 LEDGERS ||--o{ INVITATIONS : invites
 LEDGERS ||--o{ ACCOUNTS : owns
 ACCOUNTS o|--o{ ACCOUNTS : parent
 ACCOUNTS ||--o| BANK_ACCOUNTS : details
 ACCOUNTS o|--o{ CREDIT_CARDS : liability
 BANK_ACCOUNTS o|--o{ CREDIT_CARDS : settles
 ACCOUNTS ||--o| LOANS : details
 ACCOUNTS ||--o| INSURANCE_POLICIES : details
 INSURANCE_POLICIES ||--o{ INSURANCE_VALUATIONS : valued
 LEDGERS ||--o{ JOURNAL_ENTRIES : records
 JOURNAL_ENTRIES ||--|{ JOURNAL_LINES : contains
 ACCOUNTS ||--o{ JOURNAL_LINES : posted
 JOURNAL_LINES ||--o{ EXPENSE_ALLOCATIONS : attributed
 LEDGER_MEMBERS o|--o{ EXPENSE_ALLOCATIONS : member
 CREDIT_CARDS ||--o{ INSTALLMENT_SCHEDULES : schedules
 JOURNAL_ENTRIES ||--o{ INSTALLMENT_SCHEDULES : purchase
 LEDGERS ||--o{ IMPORT_PROFILES : formats
 LEDGERS ||--o{ IMPORT_BATCHES : imports
 IMPORT_BATCHES o|--o{ SOURCE_TRANSACTIONS : contains
 LEDGERS ||--o{ SOURCE_TRANSACTIONS : collects
 SOURCE_TRANSACTIONS ||--o{ TRANSACTION_MATCHES : source_a
 SOURCE_TRANSACTIONS ||--o{ TRANSACTION_MATCHES : source_b
 SOURCE_TRANSACTIONS ||--o| JOURNAL_SOURCE_LINKS : evidence
 JOURNAL_ENTRIES ||--o{ JOURNAL_SOURCE_LINKS : linked
 LEDGERS ||--o{ CLASSIFICATION_RULES : classifies
 LEDGERS ||--o{ RECURRING_RULES : plans
 RECURRING_RULES ||--o{ RECURRING_OCCURRENCES : generates
 JOURNAL_ENTRIES o|--o{ RECURRING_OCCURRENCES : actual
 ACCOUNTS ||--o{ ACCOUNT_RECONCILIATIONS : reconciles
 LEDGERS ||--o{ PERIOD_CLOSINGS : locks
 LEDGERS ||--o{ AUDIT_LOGS : audits
 LEDGERS ||--o{ BACKUP_RECORDS : backs_up
 LEDGERS ||--o{ MIGRATION_MAPPINGS : maps
 JOURNAL_ENTRIES ||--o{ CHANGE_REQUESTS : requests
```

- 모든 장부 소속 자식/부모 참조에 `(ledger_id,id)` 복합 FK 사용. 장부 간 ID 혼용 차단. 전역 사용자 ID 참조라도 행위자의 활성 장부 소속을 Workers에서 검증한다.
- 계정·카드·보험·대출·구성원 삭제는 이력 보존 우선. 기존 확정 기록을 연쇄 삭제하지 않는다. 마감/정정/중복 연결/평가 이력도 변경 로그 필수.
- 계정 계층 순환, 계정 유형 불일치, 집계 계정 분개, 계정 폐쇄 후 신규 거래, 확정 거래의 직접 INSERT·UPDATE·DELETE 및 분개 행 이동 우회 차단. 과거 폐쇄 계정의 이전은 역사 유효기간 기준으로 통제한다.
- D1 SQL 제약과 Workers 검증을 병행. 거래 등록·확정, 초대 수락·승인, 중복 그룹 연결은 D1의 원자적 실행 수단에 맞춰 구현하며 실제 배치 롤백과 동시 요청을 테스트한다. SQLite의 임의 BEGIN/COMMIT 사용 가능하다고 가정하지 않는다.
- 인덱스 후보: journal_entries(ledger_id,transaction_date,status), journal_lines(ledger_id,account_id,entry_id), source_transactions(ledger_id,fingerprint), import_batches(ledger_id,file_sha256), ledger_members(user_id,status), recurring_occurrences(ledger_id,expected_date,state), 보험 평가(policy_id,as_of_date), audit_logs(ledger_id,event_at). 필요한 복합 FK 및 유일성 인덱스 우선.

## 7. 회계 처리 상세

| 거래 | 차변 | 대변 | 비고 |
|---|---|---|---|
| 급여 | 은행 예금 | 급여수익 | 실제 수입만 |
| 카드 비용 | 비용 | 카드 미지급금 | 구매 시 1회 |
| 체크카드 | 비용 | 은행 예금 | 즉시 출금 |
| 카드대금 | 카드 미지급금 | 은행 예금 | 비용 아님 |
| 은행 이체·적금 납입 | 도착 자산 | 출발 자산 | 이체 수수료만 비용 |
| 대출 실행 | 은행 예금 | 대출 부채 | 수익 아님 |
| 원금 및 이자 상환 | 대출 부채 + 이자비용 | 은행 예금 | 이자만 비용 |
| 대여·회수 | 대여금 / 예금 | 예금 / 대여금 | 원금은 손익 제외 |
| 주식 매입 | 투자자산 | 예금 | 실제 비용 별도 |
| 주식 매도 | 예금 (+실현손실) | 투자자산 원가 (+실현이익) | 원가 근거 필요 |
| 카드 취소·환불 | 카드 부채 또는 예금 | 기존 비용 등 | 실제 환불 방식과 원거래 확인, 배분도 역방향 |
| 기초자산 | 자산 | 기초자본 | 음수 잔액은 부호 및 원인 확인 |
| 기초부채 | 기초자본 | 부채 | ONBLUR 음수 부채 잔액은 정상 부채 금액으로 변환 |
| 이전 잔액 조정(자산 증가 예) | 자산 | 마이그레이션 잔액조정(자본) | 실제 대사 및 승인 필수, 감소 시 반대 |

모든 확정 분개 차변·대변 동일, 최소 2행, 양수 정수 단방향. 원본 0원은 금액 분개 없이 보존. 원본 음수는 의미 확인 후 역방향 또는 정정 분개. 과거 분개를 임의 생성해 누락 수입을 메우지 않는다. 월 마감 전 수정은 관리자 취소+재등록(원거래 링크), 월 마감 이후에는 열린 기간 조정 분개만 사용한다. 동일 전액 역분개 중복 방지와 부분 취소 누적 한도 검증은 SQL/Workers에서 구현할 과제다. 회계상 보고서는 확정 분개를 기준으로 계산하고, 취소 원거래와 역분개를 함께 포함하여 순액 계산한다.

### 7.1 보험 자산가치와 납입액

- 보험 계약·납입 기준점은 insurance_policies, 시점별 실제 해지환급금/적립금은 insurance_valuations에 보존한다. 누적 납입액은 확인된 기준점과 이후 납입 이력으로 계산(기준일 이전 거래 중복 합산 금지). 원본 잔액이 실제 납입 누계인지 확인 전에는 미확정 표시한다.
- 실제 납입은 저축성 부분과 보장성 비용이 확인될 때 분리하여 분개. 과거 원본 보험 이체는 증빙 확인 전 원본 성격을 보존한다. 납입액 전액이 실제 자산가치라고 가정하지 않는다.
- 순자산의 장부 기준과 평가 기준을 구분하는 구현안: 장부 순자산은 분개 잔액으로 계산한다. 평가 기준 순자산은 보험 계정 장부금액을 확인된 최신 평가값으로 대체(같은 기준일 또는 그 이전 평가값); 두 값을 더하지 않는다. 평가 미확인 계정은 평가액 미확인 및 장부 참고 금액을 별도 표시하고 평가 순자산을 완전한 총액으로 단정하지 않는다.
- 평가 입력 자체로 수입·지출이나 분개를 자동 생성하지 않는다. 향후 회계상 평가분개 필요 시 별도 승인 정책. 납입액 대비 평가 차이는 단순 차이이며 연환산 수익률이나 보장 혜택을 반영한 실질 투자수익률이 아니다.

### 7.2 개인·공동 지출

비용 분개 행별 배분 합계는 비용 절대 금액과 일치해야 한다. PERSONAL은 실제 가족 구성원, SHARED는 공동, UNKNOWN은 과거 귀속 미확인. 카드 명의자·기본 사용자·실제 사용자는 분리. 한 거래의 공동 80,000원 및 개인 20,000원 등 분할 지원. 환불은 가능한 기존 배분을 반전한다. 가족 전체 소비는 각 비용을 한 번만 계산한다.

## 8. 로그인 및 권한·보안

| 기능 | 관리자 | 일반 활성 구성원 | 승인 대기/외부인 |
|---|---|---|---|
| 전체 공동 장부 조회 | 가능 | 가능 | 불가 |
| 신규 거래 입력/수집 | 가능 | 가능 | 불가 |
| 확정 거래 수정·취소 | 정정·역분개만 | 요청만 | 불가 |
| 불확실 거래 검토/기존 거래에 영향 | 승인/확정 | 후보 검토·요청 | 불가 |
| 계정·카드·보험·분류·반복 설정 | 관리 | 조회 | 불가 |
| 초대·승인·권한 변경 | 가능 | 불가 | 불가 |
| 마감·잔액 조정·복구·전체 데이터 내보내기 | 가능 | 불가(제안) | 불가 |
| 신규 가계부 생성 | 본인 장부 생성 | 본인 장부 생성 | 기존 장부 접근 없이 별도 정책 적용 |

Google/Apple OIDC 인증 검증, issuer/audience/state/nonce 및 PKCE(해당 흐름 지원 시), 서명/만료 검증. 이메일 일치 자동 병합 금지; 기존 로그인 후 추가 인증 연결. 실제 Apple 개발자 등록·도메인·리디렉션 설정 및 비용 조건 확인 필요. 인증 세션은 난수 토큰 해시와 Secure/HttpOnly 쿠키, 적절한 SameSite 및 CSRF 대책, 회전·만료·로그아웃 적용. 원문 토큰 로그 금지.

관리자가 7일 유효 일회용 초대 링크를 발급하고, 로그인한 초대 수락자가 PENDING으로 등록되며 관리자 승인 후 ACTIVE로 변경한다. 초대 만료·재사용·폐기 여부를 서버/DB에서 검사. 개인 장부에 다른 가족이 자동으로 접근할 수 없고, 서버는 매 요청에서 장부 ID와 ACTIVE 멤버십 및 역할을 검증. 마지막 관리자를 삭제·탈퇴·강등할 수 없도록 한다. 금융 데이터 응답은 공유 캐시 제외, 개인정보 최소 저장, 전송 HTTPS, 비밀 키는 Workers Secrets, 제한된 운영 접근 및 로그 마스킹. 실제 인증 구현 전 위협 모델과 테스트 필요.

## 9. 수집·중복·반복 자동화

1. 원본 수집(직접 입력, SMS/알림톡 붙여넣기, 금융기관 파일) 후 원본 텍스트/행과 출처를 저장한다. 카드사·식별자·승인/취소·거래일·금액·가맹점·할부·사용자를 추출. 미확인 값은 UNKNOWN 또는 NULL.
2. 동일 파일 해시/행 번호 및 신뢰할 수 있는 금융기관 ID로 동일 재수집을 차단한다. 날짜·금액·가맹점·카드/계좌·시각 복합 지문은 후보일 뿐 유일키가 아니다. 합법적인 동일 금액 거래를 삭제하지 않는다.
3. 중복 관계(DUPLICATE)는 재귀 연결 그룹 전체를 같은 회계 사건에 연결한다. 이체 양쪽 및 카드 납부 양쪽은 경제적 연관 관계이지 동일 원본은 아니다. 카드 구매와 후일 대금 상환은 서로 다른 분개. 매칭 연결 변경도 일관성 검증 및 관리자 권한 적용.
4. 자동 분류는 명시 규칙과 사용자 선택을 우선. 확신이 높고 검증을 모두 만족한 신규 거래만 설정에 따라 자동 확정. 모호·충돌·미확인 거래는 검토함. 이미 확정된 거래 변경은 관리자 승인.
5. 반복 거래 예정과 실제 회계 거래 분리. 예정액과 실제 금액 차이를 반영하고 연결 후 재생성 금지. 종료 48개는 실행 금지, 진행 30개는 다음 실행일 및 전환일 확인 후 활성화. 과거 fixed 거래 2,992건에 대응하는 회차를 임의로 생성하지 않는다.
6. 은행 주 1회 파일 업로드 후 신규·매칭·검토·오류 건수, 계좌별 잔액 대사 결과 표시. 동일 이체를 두 계좌 자료에서 읽어도 회계 사건은 1건만 확정.

## 10. 마이그레이션 절차 및 잔액 조정

```mermaid
flowchart LR
 A[원본 ZIP CSV 읽기 전용 보관] --> B[가족 장부만 스테이징]
 B --> C[155개 매핑과 기초 계정]
 C --> D[9,992행 정규화]
 D --> E[거래별 분개 후보 / 검토함]
 E --> F[시험 장부 균형 및 원본 잔액 대사]
 F --> G[실제 잔액 확인 및 관리자 조정 승인]
 G --> H[전환일 확정 · 반복 규칙 활성화]
```

- 원본 서비스 ID는 원본 가계부·유형 코드·ID 조합의 유일성 확인 후 사용. 없으면 파일 SHA256+행 번호+스냅샷 식별자. 스냅샷 내 export_row_key 보존. API 후보가 같다고 공식 원장 행을 병합하지 않는다. 원본 빈 값/NULL/미확인·부호·일시 정밀도 보존.
- 가족만 스테이징. 계정별 시작일에 기초 항목 한 번 반영(가장 이른 날짜 2017-08-31). 원본 카드 0원 기초는 분개하지 않고 기록만 보존. 현재잔액은 대조용이고 추가 입금이 아니다.
- 11월 30일 미래 3건은 예정/보류 상태로 원본 보존. 11월 29일 기준 실적에 넣지 않는다. 실제 전환일은 사용자 확인 후 결정한다.
- 여행경비 및 우리evo 등 분개 대상이 불명확하면 검토 대기. 임시 관리용 계정의 회계 성격을 관리자 승인 없이 결정하지 않는다. 중복 계정 귀속 126행, 계정 누락 5건, 비용 분류 누락 7건, 특수 분류 20건 등은 중복 가능성이 있으므로 원본별 검토 상태 유지.
- 잔액 대사 2단계: (1) 기존 ONBLUR 정의에 맞춘 원본 재현 잔액 vs 제공 잔액 33개, (2) 올바른 복식부기 재구성 장부 vs 전환일 실제 금융기관/보험 증빙. 부채 부호, 원본 잔액과 신규 분류 차이를 설명하고, 미확보 32개는 0으로 채우지 않는다.
- 급여 통장은 실제 예금 계좌이며 수입 누락이 원인일 가능성이 높지만 전체 차이의 원인이 확정된 것은 아니다. 전환일 실제 잔액 - 재구성 장부 잔액으로 조정 후보 계산, 사유·증빙·승인 저장. 승인 전 실제 순자산과 과거 손익에 누락 안내. 일반 급여수익으로 처리하지 않음.
- 재시도 시 원본 식별자·매핑·분개 연결을 확인하여 기존 장부 데이터 재사용. 검증이 끝나기 전 운영 장부에 확정 반영하지 않는다. 과거 데이터 수정은 원본 수정이 아니라 신규 매핑/정정 이력으로 관리.

## 11. 백업·복구·운영 설계

D1의 복구 기능/보존 범위를 실제 요금제에서 확인하고, 별도 암호화된 내보내기 백업을 접근 제한 저장소(예: R2)에 보관하는 방향. 제안 기본값: 일 1회 자동 백업, 마감/마이그레이션 전 별도 스냅샷, 일별 30일 보존 및 월별 보관 정책은 사용자 확인 후 결정. 원본 파일·DB 스키마 버전·매핑·감사 이력·백업 해시를 함께 관리한다. 전체 DB 복구 시 다른 장부 데이터 손실 가능성을 검토하고, 장부 단위 복원은 별도 테스트 DB에서 검증 후 승인한다. 전체 데이터 CSV/JSON 내보내기 및 보안 마스킹 지원. 비밀번호/토큰/세션은 일반 내보내기에서 제외. 실제 복구 리허설 및 권한 테스트 없이는 운영 준비 완료로 보지 않는다.

## 12. 구현 및 테스트 계획

### 12.1 기존 SQL(v0.6~v0.8) 보완

기존 파일 3개는 12개 테이블의 초안이며 보존한다. 이번 v1.0에서는 실제 SQL을 수정하거나 실행하지 않았다. 다음 통합 SQL 작성 시 새 32개 스키마로 일관되게 변경한다.

| 문제/보완 | 구현 검증 |
|---|---|
| family_id 중심 | ledger_id 기반 복합 FK 및 장부 권한으로 변경 |
| POSTED 직접 INSERT 가능 | DRAFT/PENDING에서 검증된 원자적 확정만 허용 |
| draft 행을 POSTED 거래로 옮기는 우회 | UPDATE OLD/NEW 양쪽 검사, 확정 행 불변 |
| reversed_entry_id 전역 FK | 동일 장부 복합 FK, 취소·부분 취소 제한 |
| 음수 원본 금지 | raw_amount_minor signed 및 NULL 허용, 확정 분개 양수 |
| 중복 연결 쌍 단위 | 전이적 중복 그룹 전체, 연결 INSERT/UPDATE/DELETE 검증 |
| 관리자 권한·초대 만료 미완 | Workers 모든 API 역할 검증, 만료/소비 원자성 및 마지막 관리자 보호 |
| 추가 테이블 필요 | 보험 2개, 다중 장부 2개, 수정 요청 등 전체 목록 구현 |
| 월 마감·감사·백업 미구현 | 마감 차단, 권한 검증, 이력/복원 테스트 |

### 12.2 검수 시나리오 (전부 미실행)

| 영역 | 합격 기준 |
|---|---|
| 스키마 | SQLite 32개 테이블 생성, FK/제약/트리거 검증 후 실제 Cloudflare D1 개발 환경 재검증 |
| 균형 | 정상 복합 분개 성공, 차대 불일치/0원 행/음수/직접 POSTED/행 이동/집계 계정/타 장부 참조 거절 |
| 정정·마감 | 원거래 보존, 이중 역분개 방지, 부분 취소 한도, 마감 기간 직접 변경 차단 |
| 권한 | 미가입·PENDING·REMOVED·다른 장부 사용자는 접근 불가; 일반 등록 가능, 정정 권한 거절 |
| 인증 | Google/Apple 이메일 같아도 자동 병합 금지, 세션 만료, 초대 7일·1회, 동시 사용 1회만 성공 |
| 수집 | 동일 파일 재업로드 추가 거래 0, 문자+엑셀 중복 그룹 1회, 동일 가맹점/금액의 별도 실제 거래 유지 |
| 회계 자동화 | 계좌 이체/카드대금/대출 원금은 소비 제외, 할부 원거래 1회, 환불 순액 및 배분 일치 |
| 보험 | 납입 누계/평가값 독립, 평가일 기준 조회, 미평가 표시, 순자산 중복 반영 없음 |
| 이전 원본 | 가족 9,992행, 타 장부 0행, 73기초 중복 없음, 원본 거래 8,279/355/1,285 유형별 대조 |
| 이전 분개 | 0원·검토대기 별도 집계, 모든 확정 분개 균형, 원본 분류와 재분류 차이 설명, 미래 거래 제외 |
| 잔액 | 제공 33개 원본 잔액 대조, 미확보 32개 별도, 실제 잔액 조정의 근거·승인 보존 |
| 반복·복구 | 종료 규칙 미실행, 과거 중복 생성 0, 동시 실행 멱등, 백업 해시 검증 및 테스트 DB 복원 |
| UI | iPhone/PC 로그인·빠른 입력·검토함·마감 안내·가계부 전환·대시보드 4항목 확인 |

### 12.3 단계별 산출물

- [x] 요구사항·기술 스택 및 초기 UI 흐름 합의
- [x] 기존 12개 SQL 초안 작성(일부 SQLite 테스트 이력)
- [x] ONBLUR 가족 자료 분석 v0.9
- [x] 7가지 주요 매핑 정책 합의, 155개 매핑표 v0.9.2 갱신
- [x] 32개 테이블 통합 논리 설계 v1.0 작성
- [ ] 32개 테이블 통합 SQL 및 인덱스·트리거 구현, SQLite 및 D1 개발 환경 검증
- [ ] 원본 변환 도구 및 매핑 검토 UI/관리 스크립트, 9,992행 시험 이전
- [ ] 실제 잔액 대사/보험 평가/보류 거래 검토 및 승인
- [ ] Workers API, 인증·권한, React PWA 구현 및 통합 테스트
- [ ] 백업·복원 리허설, 전환 승인, 운영 배포

## 13. 기준 문서·원본 자료

- `family_bookkeeping_design_v0.3.md`, `family_bookkeeping_design_v0_9.md`, `onblur_family_account_mapping_v0_9_1.md`, 최신 `onblur_family_account_mapping_v0_9_2.md`
- `family_bookkeeping_core_v0_6.sql`, `family_bookkeeping_auth_v0_7.sql`, `family_bookkeeping_dedup_v0_8.sql` (기존 초안; 신규 v1.0 스키마에 그대로 적용하지 않음)
- `onblur_settings_available_2026-11-29(1).zip`, `onblur_transactions_complete_2026-11-29(1).zip`, `onblur_app_data_review_2026-11-29(1).csv` (원본 보존)
- 이후 대화에서 합의한 급여·대출·대여금·보험·중복 계정·우리evo·특수 수익비용 정책.

이번 통합 문서는 기존 분석과 매핑을 갱신한 논리 설계다. 신규 코드 접두사 유지, 보험 평가 보고서 구현 방식, 오프라인 제외, 백업 보존 예시, 일부 관리자 전용 기능은 구현 제안으로 명시했으며 필요 시 확정한다. 실제 SQL 변경, 데이터 이전 또는 Cloudflare 배포는 이번 범위에 포함하지 않는다.
