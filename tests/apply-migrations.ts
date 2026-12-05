// 각 테스트 파일 시작 전에 migrations/ 를 테스트용 D1에 적용한다(실제 배포와 같은 마이그레이션 파일).
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
