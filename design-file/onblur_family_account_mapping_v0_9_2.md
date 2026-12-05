# ONBLUR 가족 가계부 — 계정과목 매핑표 v0.9.2

- 기준 자료: 2026-11-29 ONBLUR 내보내기, 매핑표 v0.9.1, 이후 사용자 검토 결과
- 상태: 주요 매핑 정책 7단계 확정; 개별 거래 검증 및 실제 DB 반영 전
- 범위: 가족 가계부만. 개인 및 겟돈(누나) 가계부는 제외.
- 155개 원본 매핑: 금융 계정 73개(자산 설정 65 + 카드 8), 분류 82개(대분류 19 + 소분류 63).

## 0. 확정 정책과 읽는 방법

| 검토 항목 | 합의 내용 | 후속 확인 |
|---|---|---|
| 급여 | 실제 은행 계좌(자산). 과거 수입 누락 사례 다수 | 전환일 실제 잔액 및 차이 원인 확인, 승인된 자본 조정 분개 |
| 대출 | 20개 부채 분류 방향(개인 차입금 3개 사용자 확인); 여행경비는 기타 관리용 | 잔액·종료 여부, 여행경비의 실제 회계 성격 |
| 대여금 | 5개 모두 자산 | 가족 계정 음수 잔액 대사, 장부 내부 거래 여부 검토 |
| 저축성 보험 | 10개 모두 누적 납입액과 실제 자산가치 병행 | 실제 평가일·해지환급금 등 확인; 미평가는 NULL |
| 중복 이름 | 전세보증금·26주적금·전세대출 각각 2개 독립 유지 | 원본 거래 126행의 귀속 검증 |
| 우리evo | 하이브리드 유지, 과거 결제 방식 UNKNOWN | 136건 원본 보존, 증거 확보 전 확정 분개 보류 |
| 특수 분류 | 신용카드 8건, 주식투자 8건, 주식차익 4건 복식부기 재분류 | 거래별 증빙 확인; 기존 분류 보존 |

**상태 구분:** `CONFIRMED`는 사용자가 확인한 계정 유형 또는 처리 정책, `PROPOSED`는 기존 일반 매핑 후보, `REVIEW`는 추가 확인 대상, `POLICY_CONFIRMED`는 정책은 확정됐으나 개별 회계 유형·거래 분개가 미확정인 경우다. 어느 상태도 실제 잔액 대사 또는 분개 완료를 의미하지 않는다. `-`는 미확보이며 0원이 아니다. 금액은 원화 원자료 부호를 그대로 표시한다.

원본 키는 이번 내보내기 행 식별자로, 영구 ONBLUR ID가 아니다. 후보 코드는 v0.9.1의 `FIN-`, `CARD-`, `CAT-`, `SUB-`를 유지한다(앞서 제안된 급여 코드 1101 대신 FIN-008 유지; 구현 전 코드 확정). 원본명과 신규 표시명을 별도 보관한다. 신규 계정 유형은 ASSET/LIABILITY/EQUITY/INCOME/EXPENSE이며 `UNRESOLVED`는 검토 단계 값으로 실제 확정 분개에 사용할 수 없다.

## 1. 금융 계정 (73개)

| 원본 키 | 원본 그룹 / 계정명 | 시작일 | 시작잔액(원) | 원본 현재잔액(원) | 신규 코드 후보 | 회계 유형 / 하위 유형 | 원본 이름 참조 수* | 매핑 상태 | 검토 결과 및 잔여 작업 |
|---|---|---|---:|---:|---|---|---:|---|---|
| asset:6 | 현금 / 전세금 | 2017-09-07 | 180000000 | - | FIN-006 | ASSET / HOUSING_DEPOSIT | 0 | REVIEW | 시작일이 만기일 이후로 표시됨. 날짜 확인 필요. 현재잔액 미확보. |
| asset:7 | 현금 / 주식 | 2017-09-07 | 5000000 | 2873335 | FIN-007 | ASSET / INVESTMENT_LEGACY | 70 | PROPOSED | 기존 투자 관련 자산 및 거래 보존. 상세 매매 관리는 2차. |
| asset:8 | 현금 / 급여 | 2017-08-31 | 0 | -353159973 | FIN-008 | ASSET / BANK | 9445 | CONFIRMED | 실제 은행 계좌 확인. 수입 누락 사례 다수. 전환일 실제 잔액 대사 및 승인된 자본 조정 필요. |
| asset:9 | 현금 / 전세보증금 | 2018-02-26 | 200000000 | - | FIN-009 | ASSET / HOUSING_DEPOSIT | 36 | CONFIRMED | 신규 표시명: 전세보증금(2018). 개별 계정 유지 확정. 원본 거래별 귀속은 미확정. 현재잔액 미확보. |
| asset:10 | 현금 / 외화통장 | 2020-10-14 | 0 | - | FIN-010 | ASSET / BANK_LEGACY | 1 | PROPOSED | 기존 계정과 거래 이력 보존. 현재잔액 미확보. |
| asset:11 | 현금 / 우승증권계좌 | 2020-12-24 | 0 | - | FIN-011 | ASSET / INVESTMENT_LEGACY | 1 | PROPOSED | 기존 투자 관련 자산 및 거래 보존. 상세 매매 관리는 2차. 현재잔액 미확보. |
| asset:12 | 현금 / 전세보증금 | 2024-03-02 | 700000000 | 700000000 | FIN-012 | ASSET / HOUSING_DEPOSIT | 36 | CONFIRMED | 신규 표시명: 전세보증금(2024). 개별 계정 유지 확정. 원본 거래별 귀속은 미확정. |
| asset:13 | 적금 / 겟돈(동서) | 2017-09-03 | 3000000 | - | FIN-013 | ASSET / SAVINGS | 25 | REVIEW | 저축성 자산과 계모임 공동 납입의 성격 확인 필요. 현재잔액 미확보. |
| asset:14 | 적금 / 재형적금 | 2017-09-03 | 5310000 | 0 | FIN-014 | ASSET / SAVINGS | 4 | PROPOSED | 기존 계정과 거래 이력 보존. |
| asset:15 | 적금 / 청약저축(서윤정) | 2017-09-04 | 6020000 | 13620000 | FIN-015 | ASSET / SAVINGS | 92 | PROPOSED | 기존 계정과 거래 이력 보존. |
| asset:16 | 적금 / 청약저축(우승민) | 2017-09-04 | 3505000 | - | FIN-016 | ASSET / SAVINGS | 31 | PROPOSED | 기존 계정과 거래 이력 보존. 현재잔액 미확보. |
| asset:17 | 적금 / 농협적금(우승민) | 2017-09-04 | 318000 | - | FIN-017 | ASSET / SAVINGS | 2 | PROPOSED | 기존 계정과 거래 이력 보존. 현재잔액 미확보. |
| asset:18 | 적금 / 청약저축(우동훈) | 2017-09-21 | 20000 | 2160000 | FIN-018 | ASSET / SAVINGS | 107 | PROPOSED | 기존 계정과 거래 이력 보존. |
| asset:19 | 적금 / 웰리치여행적금 | 2018-03-05 | 500000 | - | FIN-019 | ASSET / SAVINGS | 16 | PROPOSED | 기존 계정과 거래 이력 보존. 현재잔액 미확보. |
| asset:20 | 적금 / 신협 | 2018-04-26 | 0 | 8600000 | FIN-020 | ASSET / SAVINGS | 86 | PROPOSED | 기존 계정과 거래 이력 보존. |
| asset:21 | 적금 / 우리여행적금 | 2018-11-23 | 0 | - | FIN-021 | ASSET / SAVINGS | 13 | PROPOSED | 기존 계정과 거래 이력 보존. 현재잔액 미확보. |
| asset:22 | 적금 / 우리여행적금(서윤정) | 2019-03-03 | 0 | - | FIN-022 | ASSET / SAVINGS | 13 | PROPOSED | 기존 계정과 거래 이력 보존. 현재잔액 미확보. |
| asset:23 | 적금 / 하나더적금 | 2020-02-03 | 0 | - | FIN-023 | ASSET / SAVINGS | 12 | PROPOSED | 기존 계정과 거래 이력 보존. 현재잔액 미확보. |
| asset:24 | 적금 / 우승민적금(우리) | 2020-03-02 | 0 | 200000 | FIN-024 | ASSET / SAVINGS | 1 | PROPOSED | 기존 계정과 거래 이력 보존. |
| asset:25 | 적금 / 카뱅적금 | 2020-08-19 | 0 | - | FIN-025 | ASSET / SAVINGS | 27 | PROPOSED | 기존 계정과 거래 이력 보존. 현재잔액 미확보. |
| asset:26 | 적금 / 유미적금 | 2020-10-06 | 0 | - | FIN-026 | ASSET / SAVINGS | 45 | PROPOSED | 기존 계정과 거래 이력 보존. 현재잔액 미확보. |
| asset:27 | 적금 / 26주적금 | 2021-04-24 | 0 | - | FIN-027 | ASSET / SAVINGS | 53 | CONFIRMED | 신규 표시명: 26주적금(2021.04). 개별 계정 유지 확정. 원본 거래별 귀속은 미확정. 현재잔액 미확보. |
| asset:28 | 적금 / 토스적금 | 2021-10-25 | 0 | - | FIN-028 | ASSET / SAVINGS | 7 | PROPOSED | 기존 계정과 거래 이력 보존. 현재잔액 미확보. |
| asset:29 | 적금 / 26주적금 | 2021-12-22 | 0 | - | FIN-029 | ASSET / SAVINGS | 53 | CONFIRMED | 신규 표시명: 26주적금(2021.12). 개별 계정 유지 확정. 원본 거래별 귀속은 미확정. 현재잔액 미확보. |
| asset:30 | 적금 / 26주 적금 | 2022-06-23 | 0 | - | FIN-030 | ASSET / SAVINGS | 2 | PROPOSED | 기존 계정과 거래 이력 보존. 현재잔액 미확보. |
| asset:31 | 적금 / 워킹적금 | 2022-09-08 | 0 | 3000000 | FIN-031 | ASSET / SAVINGS | 16 | PROPOSED | 기존 계정과 거래 이력 보존. |
| asset:32 | 적금 / 웰컴적금 | 2022-09-08 | 0 | 3000000 | FIN-032 | ASSET / SAVINGS | 16 | PROPOSED | 기존 계정과 거래 이력 보존. |
| asset:33 | 적금 / 노란우산 | 2024-02-28 | 0 | 2800000 | FIN-033 | ASSET / SAVINGS | 15 | REVIEW | 상품 성격 및 평가 기준 확인 필요. |
| asset:34 | 적금 / 신한적금 | 2024-02-01 | 0 | 200000 | FIN-034 | ASSET / SAVINGS | 19 | PROPOSED | 기존 계정과 거래 이력 보존. |
| asset:35 | 대출 / 전세자금대출(하나은행) | 2017-09-03 | -150000000 | - | FIN-035 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. 현재잔액 미확보. |
| asset:36 | 대출 / 여행경비 | 2017-09-09 | -2000000 | - | FIN-036 | UNRESOLVED / MANAGEMENT | 1 | POLICY_CONFIRMED | 기타 관리용으로 확인. 실제 회계 유형 미확정; 자동 분개 금지. 현재잔액 미확보. |
| asset:37 | 대출 / 서정은대출 | 2017-12-28 | -5000000 | - | FIN-037 | LIABILITY / PRIVATE_BORROWING | 1 | CONFIRMED | 사용자가 개인 간 차입 부채로 확인. 원본 부호 보존, 상환·잔액 대사 필요. 현재잔액 미확보. |
| asset:38 | 대출 / 전세대출 | 2018-02-26 | -200000000 | - | FIN-038 | LIABILITY / LOAN | 37 | CONFIRMED | 신규 표시명: 전세대출(2018). 개별 계정 유지 확정. 원본 거래별 귀속은 미확정. 현재잔액 미확보. |
| asset:39 | 대출 / 전세대출 | 2020-03-02 | -440000000 | - | FIN-039 | LIABILITY / LOAN | 37 | CONFIRMED | 신규 표시명: 전세대출(2020). 개별 계정 유지 확정. 원본 거래별 귀속은 미확정. 현재잔액 미확보. |
| asset:40 | 대출 / 농협대출(서윤정) | 2020-07-16 | -80000000 | - | FIN-040 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. 현재잔액 미확보. |
| asset:41 | 대출 / 코로나대출 | 2020-08-19 | 0 | -12253000 | FIN-041 | LIABILITY / LOAN | 25 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. |
| asset:42 | 대출 / 학자금_202101 | 2021-02-23 | -3359000 | - | FIN-042 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. 현재잔액 미확보. |
| asset:43 | 대출 / 생활비_202101 | 2021-02-23 | -1500000 | - | FIN-043 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. 현재잔액 미확보. |
| asset:44 | 대출 / 4무대출 | 2021-07-22 | -40000000 | - | FIN-044 | LIABILITY / LOAN | 9 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. 현재잔액 미확보. |
| asset:45 | 대출 / 학자금_202109 | 2021-09-01 | -3359000 | - | FIN-045 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. 현재잔액 미확보. |
| asset:46 | 대출 / 생활비_202109 | 2021-09-01 | -1500000 | - | FIN-046 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. 현재잔액 미확보. |
| asset:47 | 대출 / 전세자금대출 | 2024-02-29 | -350000000 | - | FIN-047 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. 현재잔액 미확보. |
| asset:48 | 대출 / 서석훈 대출 | 2025-03-20 | -100000000 | - | FIN-048 | LIABILITY / PRIVATE_BORROWING | 0 | CONFIRMED | 사용자가 개인 간 차입 부채로 확인. 원본 부호 보존, 상환·잔액 대사 필요. 현재잔액 미확보. |
| asset:49 | 대출 / 신속드림대출( 토스 ) | 2025-04-07 | -20000000 | -20000000 | FIN-049 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. |
| asset:50 | 대출 / 마통 ( 카뱅 ) | 2022-09-02 | -10000000 | -11500000 | FIN-050 | LIABILITY / LOAN | 1 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. |
| asset:51 | 대출 / 누나대출 | 2025-12-13 | 0 | - | FIN-051 | LIABILITY / PRIVATE_BORROWING | 1 | CONFIRMED | 사용자가 개인 간 차입 부채로 확인. 원본 부호 보존, 상환·잔액 대사 필요. 현재잔액 미확보. |
| asset:52 | 대출 / 중소기업자금대출( 기업 ) | 2020-08-19 | -30000000 | -30000000 | FIN-052 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. |
| asset:53 | 대출 / 마통( 토스 ) | 2026-03-13 | -50000000 | -50000000 | FIN-053 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. |
| asset:54 | 대출 / 신용대출( 카뱅 ) | 2026-03-13 | -111600000 | -111600000 | FIN-054 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. |
| asset:55 | 대출 / 학자금대출 | 2026-03-13 | -32241004 | -32241004 | FIN-055 | LIABILITY / LOAN | 0 | PROPOSED | 대출 그룹 부채 분류 방향. 실제 원금 및 종료 여부 확인. |
| asset:56 | 저축성 보험 / 연금보험(우동훈) | 2017-09-03 | 33852000 | 61566372 | FIN-056 | ASSET / INSURANCE | 109 | POLICY_CONFIRMED | 누적 납입액·실제 자산가치 별도 관리 확정. 원본 잔액의 산정 기준 및 평가값 확인; 미평가를 0으로 처리 금지. |
| asset:57 | 저축성 보험 / 종신보험(우동훈) | 2017-09-03 | 18715000 | 23298205 | FIN-057 | ASSET / INSURANCE | 47 | POLICY_CONFIRMED | 누적 납입액·실제 자산가치 별도 관리 확정. 원본 잔액의 산정 기준 및 평가값 확인; 미평가를 0으로 처리 금지. |
| asset:58 | 저축성 보험 / 연금보험(우승민) | 2017-09-04 | 4960000 | 16452200 | FIN-058 | ASSET / INSURANCE | 94 | POLICY_CONFIRMED | 누적 납입액·실제 자산가치 별도 관리 확정. 원본 잔액의 산정 기준 및 평가값 확인; 미평가를 0으로 처리 금지. |
| asset:59 | 저축성 보험 / 변액보험(6791) | 2017-09-07 | 9194082 | - | FIN-059 | ASSET / INSURANCE | 23 | POLICY_CONFIRMED | 누적 납입액·실제 자산가치 별도 관리 확정. 원본 잔액의 산정 기준 및 평가값 확인; 미평가를 0으로 처리 금지. 현재잔액 미확보. |
| asset:60 | 저축성 보험 / 변액보험(9223) | 2017-09-07 | 43459925 | 54059925 | FIN-060 | ASSET / INSURANCE | 78 | POLICY_CONFIRMED | 누적 납입액·실제 자산가치 별도 관리 확정. 원본 잔액의 산정 기준 및 평가값 확인; 미평가를 0으로 처리 금지. |
| asset:61 | 저축성 보험 / 연금보험(서윤정) | 2017-09-09 | 12151200 | 22800432 | FIN-061 | ASSET / INSURANCE | 109 | POLICY_CONFIRMED | 누적 납입액·실제 자산가치 별도 관리 확정. 원본 잔액의 산정 기준 및 평가값 확인; 미평가를 0으로 처리 금지. |
| asset:62 | 저축성 보험 / 미래종신보험(우동훈) | 2017-09-15 | 6000000 | 6000000 | FIN-062 | ASSET / INSURANCE | 0 | POLICY_CONFIRMED | 누적 납입액·실제 자산가치 별도 관리 확정. 원본 잔액의 산정 기준 및 평가값 확인; 미평가를 0으로 처리 금지. |
| asset:63 | 저축성 보험 / 변액(일시납) | 2021-12-01 | 0 | 11000000 | FIN-063 | ASSET / INSURANCE | 1 | POLICY_CONFIRMED | 누적 납입액·실제 자산가치 별도 관리 확정. 원본 잔액의 산정 기준 및 평가값 확인; 미평가를 0으로 처리 금지. |
| asset:64 | 저축성 보험 / 종신보험(서윤정) | 2017-09-03 | 16595500 | 16792708 | FIN-064 | ASSET / INSURANCE | 2 | POLICY_CONFIRMED | 누적 납입액·실제 자산가치 별도 관리 확정. 원본 잔액의 산정 기준 및 평가값 확인; 미평가를 0으로 처리 금지. |
| asset:65 | 저축성 보험 / 종신보험(우승민) | 2017-09-03 | 3522600 | 6333300 | FIN-065 | ASSET / INSURANCE | 82 | POLICY_CONFIRMED | 누적 납입액·실제 자산가치 별도 관리 확정. 원본 잔액의 산정 기준 및 평가값 확인; 미평가를 0으로 처리 금지. |
| asset:66 | 대여금 / 정은이대출 | 2018-04-26 | 0 | 0 | FIN-066 | ASSET / RECEIVABLE | 2 | CONFIRMED | 사용자 확인: 대여금 자산. 실제 채권 잔액 및 내부 거래 여부 대사. |
| asset:67 | 대여금 / 서윤정대출 | 2018-10-01 | -600000 | 6798729 | FIN-067 | ASSET / RECEIVABLE | 12 | CONFIRMED | 사용자 확인: 대여금 자산. 실제 채권 잔액 및 내부 거래 여부 대사. |
| asset:68 | 대여금 / 우승민대출 | 2019-03-22 | -121000 | 249000 | FIN-068 | ASSET / RECEIVABLE | 1 | CONFIRMED | 사용자 확인: 대여금 자산. 실제 채권 잔액 및 내부 거래 여부 대사. |
| asset:69 | 대여금 / 장인어른 | 2021-08-23 | 0 | 5000000 | FIN-069 | ASSET / RECEIVABLE | 1 | CONFIRMED | 사용자 확인: 대여금 자산. 실제 채권 잔액 및 내부 거래 여부 대사. |
| asset:70 | 대여금 / 가족 | 2025-09-12 | 0 | -1000000 | FIN-070 | ASSET / RECEIVABLE | 5 | CONFIRMED | 사용자 확인: 대여금 자산. 실제 채권 잔액 및 내부 거래 여부 대사. 음수 잔액 원인 검토; 부채로 자동 변경하지 않음. |
| card:3 | 하이브리드 / 우리evo | 2017-09-03 | 0 | - | CARD-003 | UNRESOLVED / HYBRID | 136 | POLICY_CONFIRMED | 하이브리드 유지. 과거 방식 UNKNOWN; 136건 원본 보존, 증빙 확인 전 확정 분개 보류. 결제계좌 미확인. |
| card:4 | 신용 / 우리하이패스 | 2017-09-04 | 0 | - | CARD-004 | LIABILITY / CARD_PAYABLE | 2 | PROPOSED | 신용카드 부채 후보. 결제 계좌: 미확인. 실제 미결제액 대사 필요. |
| card:5 | 신용 / 현대카드(네이버) | 2025-03-05 | 0 | - | CARD-005 | LIABILITY / CARD_PAYABLE | 47 | PROPOSED | 신용카드 부채 후보. 결제 계좌: 급여. 실제 미결제액 대사 필요. |
| card:6 | 신용 / 하나(토스) | 2025-03-05 | 0 | - | CARD-006 | LIABILITY / CARD_PAYABLE | 4 | PROPOSED | 신용카드 부채 후보. 결제 계좌: 급여. 실제 미결제액 대사 필요. |
| card:7 | 신용 / 신한카드(노란우산) | 2025-03-05 | 0 | - | CARD-007 | LIABILITY / CARD_PAYABLE | 1 | PROPOSED | 신용카드 부채 후보. 결제 계좌: 급여. 실제 미결제액 대사 필요. |
| card:8 | 신용 / 신한카드(아모레) | 2025-03-05 | 0 | - | CARD-008 | LIABILITY / CARD_PAYABLE | 4 | PROPOSED | 신용카드 부채 후보. 결제 계좌: 급여. 실제 미결제액 대사 필요. |
| card:9 | 신용 / 삼성(스카이패스) | 2025-03-05 | 0 | - | CARD-009 | LIABILITY / CARD_PAYABLE | 206 | PROPOSED | 신용카드 부채 후보. 결제 계좌: 급여. 실제 미결제액 대사 필요. |
| card:10 | 신용 / 삼성(스타벅스) | 2025-11-01 | 0 | - | CARD-010 | LIABILITY / CARD_PAYABLE | 3 | PROPOSED | 신용카드 부채 후보. 결제 계좌: 급여. 실제 미결제액 대사 필요. |

* 이름 기준 참조 횟수이며 중복명 쌍의 반복 숫자는 합산하지 않는다. 급여는 원본 매핑표 기준 이름 참조 9,445곳이며 이전 대화의 관련 거래 9,443건과 집계 단위가 다를 수 있으므로 거래별 검증에서 대조한다. 카드 기초액은 시작누적액으로 실제 부채 잔액과 동일하다고 단정하지 않는다.

## 2. 수익·비용 분류 (82개)

`GROUP`은 집계용, `LEAF`는 분개 가능 후보, `SOURCE_ONLY / CONDITIONAL`은 원본 분류는 보존하되 거래별 신규 대상 계정을 정하는 정책이다. 일반 계정 및 분류는 기존 구조 유지가 기본이며 개별 잔액 및 거래 검증은 별도다.

| 원본 키 | 원본 분류 경로 | 신규 코드 후보 | 기존 성격/후보 유형 | 분개 정책 | 원본 거래 수** | 상태 | 처리 방향 |
|---|---|---|---|---|---:|---|---|
| category:18 | 식비 | CAT-018 | EXPENSE | GROUP | 1739 | PROPOSED | 기존 분류 유지. |
| category:19 | 패션,미용 | CAT-019 | EXPENSE | GROUP | 470 | PROPOSED | 기존 분류 유지. |
| category:20 | 생활용품 | CAT-020 | EXPENSE | GROUP | 431 | PROPOSED | 기존 분류 유지. |
| category:21 | 건강,문화 | CAT-021 | EXPENSE | GROUP | 658 | PROPOSED | 기존 분류 유지. |
| category:22 | 교통,차량 | CAT-022 | EXPENSE | GROUP | 812 | PROPOSED | 기존 분류 유지. |
| category:23 | 교육,육아 | CAT-023 | EXPENSE | GROUP | 853 | PROPOSED | 기존 분류 유지. |
| category:24 | 주거 | CAT-024 | EXPENSE | GROUP | 581 | PROPOSED | 기존 분류 유지. |
| category:25 | 통신 | CAT-025 | EXPENSE | GROUP | 404 | PROPOSED | 기존 분류 유지. |
| category:26 | 자기개발비 | CAT-026 | EXPENSE | GROUP | 468 | PROPOSED | 기존 분류 유지. |
| category:27 | 경조사,회비 | CAT-027 | EXPENSE | GROUP | 990 | PROPOSED | 기존 분류 유지. |
| category:28 | 세금,수수료 | CAT-028 | EXPENSE | GROUP | 79 | PROPOSED | 기존 분류 유지. |
| category:29 | 보장성보험 | CAT-029 | EXPENSE | GROUP | 460 | PROPOSED | 기존 분류 유지. |
| category:30 | 신용카드 | CAT-030 | EXPENSE | SOURCE_ONLY / CONDITIONAL | 8 | POLICY_CONFIRMED | 8건: 연회비 7건 후보는 비용, 카드대금 성격 1건 후보는 부채 상환. 증빙 확인 후 재분류. 기존 분류 보존. |
| category:31 | 기타 | CAT-031 | EXPENSE | GROUP | 319 | PROPOSED | 기존 분류 유지. 대분류 직접 입력 1건은 기존 미분류 하위 계정 생성. |
| category:32 | 급여 | CAT-032 | INCOME | LEAF | 184 | PROPOSED | 기존 분류 유지. |
| category:33 | 상여금 | CAT-033 | INCOME | LEAF | 7 | PROPOSED | 기존 분류 유지. |
| category:34 | 주식차익 | CAT-034 | INCOME | SOURCE_ONLY / CONDITIONAL | 4 | POLICY_CONFIRMED | 4건: 매도대금 전체를 수익으로 처리하지 않음. 원가·실현차익 확인 후 자산 감소 및 손익 분개. 기존 분류 보존. |
| category:35 | 이자수익 | CAT-035 | INCOME | LEAF | 27 | PROPOSED | 기존 분류 유지. |
| category:36 | 기타수입 | CAT-036 | INCOME | LEAF | 133 | PROPOSED | 기존 분류 유지. |
| subcategory:49 | 식비 > 주식 | SUB-049 | EXPENSE | LEAF | 15 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-018. |
| subcategory:50 | 식비 > 외식 | SUB-050 | EXPENSE | LEAF | 235 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-018. |
| subcategory:51 | 식비 > 간식 | SUB-051 | EXPENSE | LEAF | 136 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-018. |
| subcategory:52 | 식비 > 부식 | SUB-052 | EXPENSE | LEAF | 1157 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-018. |
| subcategory:53 | 식비 > 커피,음료 | SUB-053 | EXPENSE | LEAF | 195 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-018. |
| subcategory:54 | 식비 > 기타 | SUB-054 | EXPENSE | LEAF | 1 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-018. |
| subcategory:55 | 패션,미용 > 기타 | SUB-055 | EXPENSE | LEAF | 6 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-019. |
| subcategory:56 | 패션,미용 > 세탁수선비 | SUB-056 | EXPENSE | LEAF | 34 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-019. |
| subcategory:57 | 패션,미용 > 헤어,뷰티 | SUB-057 | EXPENSE | LEAF | 197 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-019. |
| subcategory:58 | 패션,미용 > 패션잡화 | SUB-058 | EXPENSE | LEAF | 22 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-019. |
| subcategory:59 | 패션,미용 > 의류비 | SUB-059 | EXPENSE | LEAF | 211 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-019. |
| subcategory:60 | 생활용품 > 기타 | SUB-060 | EXPENSE | LEAF | 17 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-020. |
| subcategory:61 | 생활용품 > 잡화소모 | SUB-061 | EXPENSE | LEAF | 151 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-020. |
| subcategory:62 | 생활용품 > 주방,욕실 | SUB-062 | EXPENSE | LEAF | 188 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-020. |
| subcategory:63 | 생활용품 > 가구,가전 | SUB-063 | EXPENSE | LEAF | 72 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-020. |
| subcategory:64 | 생활용품 > 가사도우미 | SUB-064 | EXPENSE | LEAF | 3 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-020. |
| subcategory:65 | 건강,문화 > 영화,공연 | SUB-065 | EXPENSE | LEAF | 26 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-021. |
| subcategory:66 | 건강,문화 > 운동,레져 | SUB-066 | EXPENSE | LEAF | 287 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-021. |
| subcategory:67 | 건강,문화 > 문화생활 | SUB-067 | EXPENSE | LEAF | 32 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-021. |
| subcategory:68 | 건강,문화 > 여행 | SUB-068 | EXPENSE | LEAF | 115 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-021. |
| subcategory:69 | 건강,문화 > 병원비 | SUB-069 | EXPENSE | LEAF | 93 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-021. |
| subcategory:70 | 건강,문화 > 약값 | SUB-070 | EXPENSE | LEAF | 81 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-021. |
| subcategory:71 | 건강,문화 > 기타 | SUB-071 | EXPENSE | LEAF | 24 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-021. |
| subcategory:72 | 교통,차량 > 대중교통비 | SUB-072 | EXPENSE | LEAF | 253 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-022. |
| subcategory:73 | 교통,차량 > 주차비 | SUB-073 | EXPENSE | LEAF | 176 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-022. |
| subcategory:74 | 교통,차량 > 차량유지비 | SUB-074 | EXPENSE | LEAF | 130 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-022. |
| subcategory:75 | 교통,차량 > 주유비 | SUB-075 | EXPENSE | LEAF | 223 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-022. |
| subcategory:76 | 교통,차량 > 기타 | SUB-076 | EXPENSE | LEAF | 30 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-022. |
| subcategory:77 | 교육,육아 > 육아용품 | SUB-077 | EXPENSE | LEAF | 24 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-023. |
| subcategory:78 | 교육,육아 > 학원비 | SUB-078 | EXPENSE | LEAF | 426 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-023. |
| subcategory:79 | 교육,육아 > 교재비 | SUB-079 | EXPENSE | LEAF | 110 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-023. |
| subcategory:80 | 교육,육아 > 등록비 | SUB-080 | EXPENSE | LEAF | 20 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-023. |
| subcategory:81 | 교육,육아 > 기타 | SUB-081 | EXPENSE | LEAF | 273 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-023. |
| subcategory:82 | 주거 > 대출이자 | SUB-082 | EXPENSE | LEAF | 331 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-024. |
| subcategory:83 | 주거 > 관리비 | SUB-083 | EXPENSE | LEAF | 104 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-024. |
| subcategory:84 | 주거 > 도시가스 | SUB-084 | EXPENSE | LEAF | 13 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-024. |
| subcategory:85 | 주거 > 공과금 | SUB-085 | EXPENSE | LEAF | 3 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-024. |
| subcategory:86 | 주거 > 월세 | SUB-086 | EXPENSE | LEAF | 30 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-024. |
| subcategory:87 | 주거 > 기타 | SUB-087 | EXPENSE | LEAF | 100 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-024. |
| subcategory:88 | 통신 > TV | SUB-088 | EXPENSE | LEAF | 73 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-025. |
| subcategory:89 | 통신 > 인터넷 | SUB-089 | EXPENSE | LEAF | 104 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-025. |
| subcategory:90 | 통신 > 이동통신 | SUB-090 | EXPENSE | LEAF | 227 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-025. |
| subcategory:91 | 자기개발비 > 도서비 | SUB-091 | EXPENSE | LEAF | 122 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-026. |
| subcategory:92 | 자기개발비 > 교육비 | SUB-092 | EXPENSE | LEAF | 321 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-026. |
| subcategory:93 | 자기개발비 > 운동비 | SUB-093 | EXPENSE | LEAF | 25 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-026. |
| subcategory:94 | 경조사,회비 > 경조사비 | SUB-094 | EXPENSE | LEAF | 224 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-027. |
| subcategory:95 | 경조사,회비 > 모임회비 | SUB-095 | EXPENSE | LEAF | 463 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-027. |
| subcategory:96 | 경조사,회비 > 선물 | SUB-096 | EXPENSE | LEAF | 115 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-027. |
| subcategory:97 | 경조사,회비 > 데이트 | SUB-097 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-027. |
| subcategory:98 | 경조사,회비 > 기타 | SUB-098 | EXPENSE | LEAF | 188 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-027. |
| subcategory:99 | 세금,수수료 > 세금 | SUB-099 | EXPENSE | LEAF | 66 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-028. |
| subcategory:100 | 세금,수수료 > 수수료 | SUB-100 | EXPENSE | LEAF | 4 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-028. |
| subcategory:101 | 세금,수수료 > 대출이자 | SUB-101 | EXPENSE | LEAF | 9 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-028. |
| subcategory:102 | 세금,수수료 > 기타 | SUB-102 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-028. |
| subcategory:103 | 보장성보험 > 종신보험 | SUB-103 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-029. |
| subcategory:104 | 보장성보험 > 실손보험 | SUB-104 | EXPENSE | LEAF | 265 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-029. |
| subcategory:105 | 보장성보험 > 암보험 | SUB-105 | EXPENSE | LEAF | 70 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-029. |
| subcategory:106 | 보장성보험 > 4대보험 | SUB-106 | EXPENSE | LEAF | 38 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-029. |
| subcategory:107 | 보장성보험 > 변액보험 | SUB-107 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-029. |
| subcategory:108 | 보장성보험 > 연금보험 | SUB-108 | EXPENSE | LEAF | 59 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-029. |
| subcategory:109 | 보장성보험 > 자동차보험 | SUB-109 | EXPENSE | LEAF | 28 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-029. |
| subcategory:110 | 기타 > 용돈 | SUB-110 | EXPENSE | LEAF | 310 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-031. |
| subcategory:111 | 기타 > 주식투자 | SUB-111 | EXPENSE | SOURCE_ONLY / CONDITIONAL | 8 | POLICY_CONFIRMED | 8건: 투자금 이체·주식 취득은 자산 이동, 실제 비용은 별도. 개별 거래 성격 확인. 기존 분류 보존. |

** 대분류 집계에는 하위 분류가 포함되므로 중복 합산 금지.

## 3. 추가 생성 계정 및 거래 처리 기준 (155개 원본 매핑 외)

- 기초자본, 마이그레이션 잔액조정(자본), 기타 분류 미확인용 하위 계정 후보. 자본 조정은 실제 잔액과 재구성 장부 잔액의 차이를 근거·승인과 함께 기록한다. 과거 누락 수입을 임의 생성하지 않는다.
- 급여 통장(FIN-008)과 급여 수익(CAT-032)은 별개 ID. 전환 이전 손익 및 순자산은 누락으로 실제와 다를 수 있다.
- 여행경비는 관리 태그 또는 임시 검토 대상으로 유지. 관리용이라는 이유만으로 신규 자산·비용을 확정하지 않는다.
- 보험은 누적 납입액, 원본 장부 잔액, 실제 평가값을 구분한다. 평가 시점 및 평가 기준 보존. 평가값이 있는 경우 평가 기준 순자산에 한 번만 반영하고, 미평가는 별도 표시. 납입액과 평가값을 합산하지 않는다.
- 종료 계정은 이력 보존; 거래일 당시 유효한 계정으로 이전, 신규 입력 목록에서는 숨김. 동일 이름·금액만으로 병합하지 않는다.
- 0원 일반 거래 11건: 원본만 보존. 음수 일반 거래 3건: 부호 보존, 환불·정정 여부 검토. 계정 미확인 5건·비용 분류 미확인 7건·시각 누락 8건 별도 관리.
- 기존 지출의 개인·공동 귀속 UNKNOWN 유지. 과거 거래 및 기초항목은 원본과 신규 분개를 연결한다.
- 전세금(시작일/만기일 불일치), 겟돈(동서), 노란우산은 사용자와 아직 개별 검토하지 않았으므로 REVIEW 유지. 일반 후보 125개 역시 전수 잔액·거래 확인 완료를 의미하지 않는다.

## 4. 검수 및 다음 작업

1. 원본 9,919거래 + 73기초항목 = 9,992레코드 보존. 실제 분개 수는 0원·검토대기 등으로 다를 수 있음.
2. 중복 계정 126행, 우리evo 136행, 특수 분류 20행 등의 중복 가능성을 감안하여 각 원본 ID별로 검토한다. 단순 합산으로 보류 거래 수를 산출하지 않는다.
3. 계정 33개의 제공 잔액과 원본 방식으로 재현한 잔액 대조. 32개 미확보 잔액 및 모든 실제 금융 잔액은 추후 증빙 확인.
4. 모든 확정 분개의 차변·대변 합계 일치, 동일 원본 재실행 중복 없음, 다른 가계부 혼입 0건 확인.
5. DB 통합 설계 v1.0에 따라 SQL과 변환 프로그램을 작성한 후 별도 테스트 장부에서 시험 이전한다.

## 5. 근거 파일

- `onblur_family_account_mapping_v0_9_1.md` (155개 행의 원본 키·명칭·날짜·금액·참조 수·코드 후보 유지)
- `family_bookkeeping_design_v0_9.md` (원본 데이터 검증 결과)
- 원본 ONBLUR 설정 ZIP, 거래 ZIP 및 추가 검토 CSV(2026-11-29); 가족 가계부만.
- 이후 대화에서 확인한 7개 정책. 이번 문서는 기존 매핑표를 갱신한 것이며 원본 엑셀 재검증이나 SQL 실행·실제 이전은 수행하지 않았다.
