# ONBLUR 겟돈(누나) 가계부 — 계정과목 매핑표 v0.1

- 기준 자료: 2026-11-29 ONBLUR 내보내기 (설정 ZIP·거래 ZIP)
- 작성: 2026-12-04, 사용자가 겟돈(누나) 장부도 이전하기로 결정한 뒤 변환기용으로 작성
- 형식: 가족 매핑표 v0.9.2와 같은 열 구성(변환기가 같은 방식으로 읽음). 코드는 원본 행 번호를 따른다(FIN-0nn, CAT-0nn, SUB-1nn).
- 상태: 모두 `PROPOSED`(기존 일반 매핑 후보). 사용자 검토 전.
- 범위: 금융 계정 4개(자산 설정 4, 카드 없음), 분류 64개(대분류 17 + 소분류 47).

## 1. 금융 계정 (4개)

| 원본 키 | 원본 그룹 / 계정명 | 시작일 | 시작잔액(원) | 원본 현재잔액(원) | 신규 코드 후보 | 회계 유형 / 하위 유형 | 원본 이름 참조 수 | 매핑 상태 | 검토 결과 및 잔여 작업 |
|---|---|---|---:|---:|---|---|---:|---|---|
| asset:71 | 현금 / 겟돈 | 2017-09-08 | 4460000 | -2499299 | FIN-071 | ASSET / BANK | 302 | PROPOSED | 계모임(누나와 공동) 자금 계좌로 보고 은행 자산 후보. 실제 은행 계좌인지 현금 보관인지 확인. 원본 잔액 음수는 수입 누락 가능성이 있어 전환일 실제 잔액 대사 필요. |
| asset:72 | 대여금 / 쩐양대출 | 2020-10-23 | 0 | - | FIN-072 | ASSET / RECEIVABLE | 0 | PROPOSED | 대여금 자산(가족 장부 대여금 정책과 같게 적용). 원본 거래 0건, 2021-10-22 만기. 실제 대여·상환은 쩐양대여금에 기록됨. 현재잔액 미확보. |
| asset:73 | 대여금 / 쩐양대여금 | 2020-05-01 | 0 | 7081840 | FIN-073 | ASSET / RECEIVABLE | 20 | PROPOSED | 대여금 자산(가족 장부 대여금 정책과 같게 적용). 수익 분류에 음수 금액으로 상환·대납을 적은 행은 검토 대상. |
| asset:74 | 대여금 / 누나 | 2023-11-30 | 0 | 0 | FIN-074 | ASSET / RECEIVABLE | 2 | PROPOSED | 대여금 자산(가족 장부 대여금 정책과 같게 적용). 2023-12-01 대여, 2024-07-16 상환, 원본 잔액 0. |

## 2. 수익·비용 분류 (64개)

`GROUP`은 하위 분류가 있는 집계용 계정, `LEAF`는 분개 가능 계정.

| 원본 키 | 원본 분류 경로 | 신규 코드 후보 | 기존 성격/후보 유형 | 분개 정책 | 원본 거래 수 | 상태 | 처리 방향 |
|---|---|---|---|---|---:|---|---|
| category:37 | 식비 | CAT-037 | EXPENSE | GROUP | 20 | PROPOSED | 기존 분류 유지. |
| category:38 | 패션,미용 | CAT-038 | EXPENSE | GROUP | 2 | PROPOSED | 기존 분류 유지. |
| category:39 | 생활용품 | CAT-039 | EXPENSE | GROUP | 26 | PROPOSED | 기존 분류 유지. |
| category:40 | 건강,문화 | CAT-040 | EXPENSE | GROUP | 32 | PROPOSED | 기존 분류 유지. |
| category:41 | 교통,차량 | CAT-041 | EXPENSE | GROUP | 4 | PROPOSED | 기존 분류 유지. |
| category:42 | 교육,육아 | CAT-042 | EXPENSE | GROUP | 0 | PROPOSED | 기존 분류 유지. |
| category:43 | 주거,통신 | CAT-043 | EXPENSE | GROUP | 1 | PROPOSED | 기존 분류 유지. |
| category:44 | 자기개발비 | CAT-044 | EXPENSE | GROUP | 0 | PROPOSED | 기존 분류 유지. |
| category:45 | 경조사,회비 | CAT-045 | EXPENSE | GROUP | 11 | PROPOSED | 기존 분류 유지. |
| category:46 | 세금,수수료 | CAT-046 | EXPENSE | GROUP | 0 | PROPOSED | 기존 분류 유지. |
| category:47 | 보장성보험 | CAT-047 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 대분류에 직접 입력한 거래는 이 계정에 바로 분개. |
| category:48 | 기타 | CAT-048 | EXPENSE | LEAF | 63 | PROPOSED | 기존 분류 유지. 대분류에 직접 입력한 거래는 이 계정에 바로 분개. |
| category:49 | 겟돈 | CAT-049 | INCOME | LEAF | 71 | PROPOSED | 기존 분류 유지. 계모임 회비 납입분. |
| category:50 | 급여 | CAT-050 | INCOME | LEAF | 25 | PROPOSED | 기존 분류 유지. |
| category:51 | 상여금 | CAT-051 | INCOME | LEAF | 0 | PROPOSED | 기존 분류 유지. |
| category:52 | 이자수익 | CAT-052 | INCOME | LEAF | 14 | PROPOSED | 기존 분류 유지. |
| category:53 | 기타수입 | CAT-053 | INCOME | LEAF | 17 | PROPOSED | 기존 분류 유지. |
| subcategory:112 | 식비 > 주식 | SUB-112 | EXPENSE | LEAF | 3 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-037. |
| subcategory:113 | 식비 > 외식 | SUB-113 | EXPENSE | LEAF | 13 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-037. |
| subcategory:114 | 식비 > 간식 | SUB-114 | EXPENSE | LEAF | 3 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-037. |
| subcategory:115 | 식비 > 부식 | SUB-115 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-037. |
| subcategory:116 | 식비 > 커피,음료 | SUB-116 | EXPENSE | LEAF | 1 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-037. |
| subcategory:117 | 식비 > 기타 | SUB-117 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-037. |
| subcategory:118 | 패션,미용 > 기타 | SUB-118 | EXPENSE | LEAF | 1 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-038. |
| subcategory:119 | 패션,미용 > 세탁수선비 | SUB-119 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-038. |
| subcategory:120 | 패션,미용 > 헤어,뷰티 | SUB-120 | EXPENSE | LEAF | 1 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-038. |
| subcategory:121 | 패션,미용 > 패션잡화 | SUB-121 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-038. |
| subcategory:122 | 패션,미용 > 의류비 | SUB-122 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-038. |
| subcategory:123 | 생활용품 > 기타 | SUB-123 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-039. |
| subcategory:124 | 생활용품 > 잡화소모 | SUB-124 | EXPENSE | LEAF | 3 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-039. |
| subcategory:125 | 생활용품 > 주방,욕실 | SUB-125 | EXPENSE | LEAF | 2 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-039. |
| subcategory:126 | 생활용품 > 가구,가전 | SUB-126 | EXPENSE | LEAF | 21 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-039. |
| subcategory:127 | 건강,문화 > 기타 | SUB-127 | EXPENSE | LEAF | 8 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-040. |
| subcategory:128 | 건강,문화 > 병원비 | SUB-128 | EXPENSE | LEAF | 4 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-040. |
| subcategory:129 | 건강,문화 > 여행 | SUB-129 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-040. |
| subcategory:130 | 건강,문화 > 문화생활 | SUB-130 | EXPENSE | LEAF | 1 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-040. |
| subcategory:131 | 건강,문화 > 운동,레져 | SUB-131 | EXPENSE | LEAF | 19 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-040. |
| subcategory:132 | 건강,문화 > 영화,공연 | SUB-132 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-040. |
| subcategory:133 | 교통,차량 > 대중교통비 | SUB-133 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-041. |
| subcategory:134 | 교통,차량 > 차량유지비 | SUB-134 | EXPENSE | LEAF | 3 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-041. |
| subcategory:135 | 교통,차량 > 주유비 | SUB-135 | EXPENSE | LEAF | 1 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-041. |
| subcategory:136 | 교통,차량 > 기타 | SUB-136 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-041. |
| subcategory:137 | 교육,육아 > 육아용품 | SUB-137 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-042. |
| subcategory:138 | 교육,육아 > 학원비 | SUB-138 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-042. |
| subcategory:139 | 교육,육아 > 교재비 | SUB-139 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-042. |
| subcategory:140 | 교육,육아 > 등록비 | SUB-140 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-042. |
| subcategory:141 | 교육,육아 > 기타 | SUB-141 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-042. |
| subcategory:142 | 주거,통신 > 기타 | SUB-142 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-043. |
| subcategory:143 | 주거,통신 > 월세 | SUB-143 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-043. |
| subcategory:144 | 주거,통신 > 인터넷 | SUB-144 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-043. |
| subcategory:145 | 주거,통신 > 이동통신 | SUB-145 | EXPENSE | LEAF | 1 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-043. |
| subcategory:146 | 주거,통신 > 공과금 | SUB-146 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-043. |
| subcategory:147 | 주거,통신 > 관리비 | SUB-147 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-043. |
| subcategory:148 | 자기개발비 > 도서비 | SUB-148 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-044. |
| subcategory:149 | 자기개발비 > 교육비 | SUB-149 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-044. |
| subcategory:150 | 경조사,회비 > 기타 | SUB-150 | EXPENSE | LEAF | 5 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-045. |
| subcategory:151 | 경조사,회비 > 데이트 | SUB-151 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-045. |
| subcategory:152 | 경조사,회비 > 선물 | SUB-152 | EXPENSE | LEAF | 3 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-045. |
| subcategory:153 | 경조사,회비 > 모임회비 | SUB-153 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-045. |
| subcategory:154 | 경조사,회비 > 경조사비 | SUB-154 | EXPENSE | LEAF | 3 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-045. |
| subcategory:155 | 세금,수수료 > 세금 | SUB-155 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-046. |
| subcategory:156 | 세금,수수료 > 수수료 | SUB-156 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-046. |
| subcategory:157 | 세금,수수료 > 대출이자 | SUB-157 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-046. |
| subcategory:158 | 세금,수수료 > 기타 | SUB-158 | EXPENSE | LEAF | 0 | PROPOSED | 기존 분류 유지. 상위 계정 CAT-046. |
