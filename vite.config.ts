import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 개발 서버에서 Worker(API)와 D1(로컬)을 workerd로 함께 실행한다.
export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare()],
});
