# 가족 가계부

복식부기 가족 가계부. 설계 기준: [design-file/family_bookkeeping_design_v1_0.md](design-file/family_bookkeeping_design_v1_0.md)

- 프런트: React + TypeScript + Tailwind CSS + Vite (`src/`)
- API: Cloudflare Workers + Hono (`worker/`), 공용 타입 `shared/`
- DB: Cloudflare D1 (`migrations/`, 바인딩 `DB`)
- ONBLUR 이전 도구: `tools/onblur_migration/` (원본·출력 `migration_data/`는 커밋 금지)

## 명령

| 명령 | 내용 |
|---|---|
| `npm run dev` | 개발 서버 (React + Worker + 로컬 D1을 함께 실행) |
| `npm run typecheck` | 타입 검사 (앱 / Worker / 설정 / 테스트) |
| `npm test` | 스키마 회귀 검사 124개 + 읽기 API 검사를 workerd 안의 D1에서 실행 (`migrations/` 적용, 가상 데이터) |
| `npm run build` | 배포용 빌드 (`dist/`) |
| `npm run cf-typegen` | `wrangler.jsonc` 변경 후 Worker 타입 재생성 |
| `npm run db:migrate:local` | 로컬 D1에 `migrations/` 적용 (0001 = 설계 스키마 v1.0) |
| `npm run db:seed:local` | 로컬 D1에 ONBLUR 시드 실행 (빈 스키마에 한 번만, 약 6분) |
| `npm run db:verify:local` | 로컬 D1 내용이 변환기 시험 DB(`trial.sqlite`)와 같은지 대조 |

로컬 D1 데이터는 `.wrangler/state/`에 저장된다(커밋 제외, 실제 금융 데이터 포함).

## 로그인 없이 로컬에서 쓰기

Google/Apple 로그인을 붙이기 전까지는 로컬 개발용 사용자로 접속한다. 프로젝트 폴더에 `.dev.vars`(커밋 제외)를 만들고
시드에 들어 있는 사용자 ID를 넣은 뒤 `npm run dev`를 실행한다.

```
DEV_AUTH_USER_ID=<users.id>
```

이 값은 요청 주소가 `localhost`/`127.0.0.1`일 때만 인정되고, 배포 환경에서는 늘 401이다. 장부 API는 매 요청마다
ACTIVE 구성원인지 확인하며, 아니면 장부가 있는지도 알리지 않고 404를 돌려준다. 지금은 읽기 전용이다.

| API | 내용 |
|---|---|
| `GET /api/health` | D1 연결 여부와 테이블 수 (인증 없음) |
| `GET /api/me` | 사용자와 참여 장부 |
| `GET /api/ledgers/:id/home?month=YYYY-MM` | 홈 카드: 공동·내 개인·다른 구성원·미분류 지출, 계좌별 잔액·대사일, 순자산, 최근 거래 5건, 검토 건수 |
| `GET /api/ledgers/:id/transactions?month=&q=&status=POSTED\|DRAFT\|PENDING\|all&limit=&offset=` | 거래 목록(제목·메모·계정명 검색) |
| `GET /api/ledgers/:id/entries/:entryId` | 전표 상세: 분개, 지출 귀속, 연결된 원본과 이전 판정 사유 |
| `GET /api/ledgers/:id/inbox` | 검토함: 확정 안 된 전표(사유 포함)와 전표로 옮기지 못한 원본 |

화면: 홈 · 거래 · 검토함 · 설정 (보고서는 준비 중). 전표를 누르면 상세 패널이 열린다.
`wrangler.jsonc`의 `database_id`는 로컬 개발용 자리표시자이며, 실제 D1을 만든 뒤 교체한다.
