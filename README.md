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
| `npm test` | 스키마 회귀 검사 124개를 workerd 안의 D1에서 실행 (`migrations/` 적용, 가상 데이터) |
| `npm run build` | 배포용 빌드 (`dist/`) |
| `npm run cf-typegen` | `wrangler.jsonc` 변경 후 Worker 타입 재생성 |
| `npm run db:migrate:local` | 로컬 D1에 `migrations/` 적용 (0001 = 설계 스키마 v1.0) |
| `npm run db:seed:local` | 로컬 D1에 ONBLUR 시드 실행 (빈 스키마에 한 번만, 약 6분) |
| `npm run db:verify:local` | 로컬 D1 내용이 변환기 시험 DB(`trial.sqlite`)와 같은지 대조 |

로컬 D1 데이터는 `.wrangler/state/`에 저장된다(커밋 제외, 실제 금융 데이터 포함).

`GET /api/health`는 D1 연결 여부와 테이블 수를 돌려준다.
`wrangler.jsonc`의 `database_id`는 로컬 개발용 자리표시자이며, 실제 D1을 만든 뒤 교체한다.
