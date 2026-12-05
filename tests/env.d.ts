import type { D1Migration } from "@cloudflare/vitest-plugin";

declare global {
  namespace Cloudflare {
    interface Env {
      /** vitest.config.ts에서 readD1Migrations()로 읽어 넣는 마이그레이션 */
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
