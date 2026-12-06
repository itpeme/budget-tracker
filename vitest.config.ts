import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// 테스트는 workerd 안에서 실행되고, D1은 테스트마다 새로 만든 로컬 DB에 migrations/를 적용해 쓴다.
export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        // .dev.vars(실제 로그인 키·개발용 사용자)가 테스트에 섞이지 않게 빈 값으로 덮는다
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            ...Object.fromEntries(["DEV_AUTH_USER_ID", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "KAKAO_CLIENT_ID", "KAKAO_CLIENT_SECRET",
              "APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY"].map((k) => [k, ""])),
          },
        },
      }),
    ],
    test: {
      include: ["tests/**/*.test.ts"],
      setupFiles: ["./tests/apply-migrations.ts"],
    },
  };
});
